// Loopback server for validating daemon WS liveness and read-progress credit.
import { createRequire } from 'node:module'
import { openSync, writeSync, closeSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import net from 'node:net'

const require = createRequire(import.meta.url)
const { WebSocketServer } = require(process.env.WSLH_WS_MODULE)
const PORT = Number(process.env.WSLH_PORT)
const MODE = process.env.WSLH_MODE || 'normal'
const TICK_MS = Number(process.env.WSLH_TICK_MS || 0)
// WSLH_PTY=flood|trickle|none picks the PTY producer; WSLH_FLOOD=1 is the
// original flood switch and still means flood.
const PTY_MODE = process.env.WSLH_PTY || (process.env.WSLH_FLOOD === '1' ? 'flood' : 'none')
if (!['flood', 'trickle', 'trickle1', 'none'].includes(PTY_MODE)) { console.error(`invalid WSLH_PTY: ${PTY_MODE}`); process.exit(2) }
const FLOOD = PTY_MODE !== 'none'
// R11 additions (default off): WSLH_PTY_START_MS delays the PTY producer's input
// after the load starts (the sh panel is still spawned up front); WSLH_LOG_PTY=1
// logs every PTY output message the server receives (pty_rx).
const PTY_START_MS = Number(process.env.WSLH_PTY_START_MS || 0)
const LOG_PTY = process.env.WSLH_LOG_PTY === '1'
// MEDIA rows: WSLH_MEDIA_COUNT media_preview requests for WSLH_MEDIA_PATH
// (relative to WSLH_MEDIA_CWD), the first WSLH_MEDIA_START_MS after the load
// starts, then every WSLH_MEDIA_SPACING_MS so successive requests land at
// different phases of the daemon's keepalive cycle.
// SIM rows: WSLH_SIM=1 spawns a sim_ios panel and subscribes to its frames.
// Frames come from the harness's xcrun/idb shims (sim-shims/), never a device.
const SIM = process.env.WSLH_SIM === '1'
// WSLH_STOP=stopread|swallow stops a (possibly rate-limited) reader
// WSLH_STOP_AFTER_MS after the load starts. MODE=stopread|swallow keep their
// original meaning: unlimited reads, stop 5 s after the load starts.
const STOP = process.env.WSLH_STOP || (MODE === 'stopread' || MODE === 'swallow' ? MODE : '')
const STOP_AFTER_MS = Number(process.env.WSLH_STOP_AFTER_MS || 5_000)
if (STOP && STOP !== 'stopread' && STOP !== 'swallow') { console.error(`invalid WSLH_STOP: ${STOP}`); process.exit(2) }
const MEDIA_COUNT = Number(process.env.WSLH_MEDIA_COUNT || 0)
const MEDIA_CWD = process.env.WSLH_MEDIA_CWD || ''
const MEDIA_PATH = process.env.WSLH_MEDIA_PATH || ''
const MEDIA_START_MS = Number(process.env.WSLH_MEDIA_START_MS || 20_000)
const MEDIA_SPACING_MS = Number(process.env.WSLH_MEDIA_SPACING_MS || 16_500)
if (MEDIA_COUNT > 0 && (!MEDIA_CWD || !MEDIA_PATH)) { console.error('WSLH_MEDIA_COUNT needs WSLH_MEDIA_CWD and WSLH_MEDIA_PATH'); process.exit(2) }
const READ_BPS = Number(process.env.WSLH_READ_BPS || 0)
// WSLH_READ_BPS_STEP=<atMs>:<bps>[,<atMs>:<bps>...] changes the read rate
// mid-run; atMs counts from the moment the limiter switches on.
const READ_BPS_STEPS = (process.env.WSLH_READ_BPS_STEP || '').split(',').filter(Boolean).map(spec => {
  const m = spec.match(/^(\d+):(\d+)$/)
  if (!m || Number(m[2]) <= 0) { console.error(`invalid WSLH_READ_BPS_STEP entry: ${spec}`); process.exit(2) }
  return { atMs: Number(m[1]), bps: Number(m[2]) }
})
const GRACE_MODE = process.env.WSLH_GRACE || 'real'
const ACK_REQUESTED = process.env.WSLH_ACK === '1'
const ACK_MESSAGE_THRESHOLD = 4
const LOG_PATH = process.env.WSLH_SERVER_LOG
const logFd = openSync(LOG_PATH, 'w'); let logBytes = 0
function log(ev, extra = {}) { const line = JSON.stringify({ ts: Date.now(), ev, ...extra }) + '\n'; if (logBytes + line.length <= 20 * 1024 * 1024) { logBytes += line.length; writeSync(logFd, line) } }
const FLOOD_CMD = "exec sh -c ': wslh-flood; while :; do head -c 65536 /dev/urandom | base64; done'\r"
// Trickle keeps the PTY producing small messages so the credit estimator has
// samples, without saturating the link (the MEDIA rows' "trickle PTY").
const TRICKLE_CMD = "exec sh -c ': wslh-flood; while :; do date; head -c 600 /dev/urandom | base64; sleep 0.5; done'\r"
// trickle1: one ~800 B burst per second (the R11 PTYTRICKLE_SIM row).
const TRICKLE1_CMD = "exec sh -c ': wslh-flood; while :; do date; head -c 600 /dev/urandom | base64; sleep 1; done'\r"
let connSeq = 0
// Uplink pacing proxy. The daemon connects to PORT; bytes it sends are
// forwarded to the WS server (an internal port) in bounded slices, and each
// slice is released only after its transmission time at the current rate has
// elapsed. So a message completes, and is ACKed, no earlier than a link of
// that rate could deliver it (the old limiter consumed a chunk first and
// charged its pause to the next one). The downlink is not paced.
const SLICE_MS = 20
const PROXY_HIGH_WATER = 64 * 1024
const pacers = new Map() // upstream local port -> pacer, for the WS handler
function makePacer(client, upstream) {
  const pacer = { limited: false, bps: READ_BPS, stopped: false, queue: [], queued: 0, timer: null, nextAt: 0, blocked: false }
  const release = (buf) => {
    if (!upstream.write(buf)) { pacer.blocked = true; client.pause(); upstream.once('drain', () => { pacer.blocked = false; pump() }) }
  }
  const take = (n) => {
    const out = []; let need = n
    while (need > 0 && pacer.queue.length) {
      const head = pacer.queue[0]
      if (head.length <= need) { out.push(head); pacer.queue.shift(); need -= head.length }
      else { out.push(head.subarray(0, need)); pacer.queue[0] = head.subarray(need); need = 0 }
    }
    const buf = Buffer.concat(out); pacer.queued -= buf.length; return buf
  }
  const pump = () => {
    if (pacer.stopped || pacer.blocked || pacer.timer) return
    if (pacer.queued < PROXY_HIGH_WATER / 2) client.resume()
    if (!pacer.queued) return
    if (!pacer.limited) { release(take(pacer.queued)); pump(); return }
    const slice = take(Math.max(64, Math.min(16_384, Math.floor(pacer.bps * SLICE_MS / 1000))))
    const now = Date.now()
    pacer.nextAt = Math.max(pacer.nextAt, now) + slice.length / pacer.bps * 1000
    pacer.timer = setTimeout(() => { pacer.timer = null; if (!pacer.stopped) release(slice); pump() }, pacer.nextAt - now)
  }
  client.on('data', chunk => { pacer.queue.push(chunk); pacer.queued += chunk.length; if (pacer.queued >= PROXY_HIGH_WATER) client.pause(); pump() })
  pacer.stop = () => { pacer.stopped = true; client.pause() }
  pacer.pump = pump
  return pacer
}
const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/ws/daemon' })
wss.on('listening', () => {
  const internalPort = wss.address().port
  const proxy = net.createServer(client => {
    const upstream = net.connect(internalPort, '127.0.0.1')
    upstream.on('connect', () => {
      const pacer = makePacer(client, upstream)
      pacers.set(upstream.localPort, pacer)
      upstream.on('data', d => { if (!client.write(d)) { upstream.pause(); client.once('drain', () => upstream.resume()) } })
      upstream.on('close', () => { pacers.delete(upstream.localPort); client.destroy() })
    })
    client.on('close', () => upstream.destroy())
    client.on('error', () => {}); upstream.on('error', () => {})
  })
  proxy.listen(PORT, '127.0.0.1', () => log('listening', { port: PORT, internalPort, mode: MODE, ackRequested: ACK_REQUESTED, pacing: 'pre-consumption' }))
})
wss.on('connection', (ws, req) => {
  const conn = ++connSeq, sock = ws._socket
  const pacer = pacers.get(req.socket.remotePort)
  if (MODE === 'blackhole') { sock.pause(); sock.on('close', () => log('close', { conn, how: 'socket_close' })); return }
  let readBps = READ_BPS, rxBytes = 0, rxMsgs = 0, simFrames = 0, simBytes = 0, simMaxPayload = 0, ptyBytes = 0, lastPtyAt = 0, ptyMaxGapMs = 0, loadAt = 0, readStopped = false, consumed = 0, consumedBytes = 0, ackSent = 0, ackEnabled = false, floodStarted = false, lastPongAt = 0, daemonRegistered = false, limited = false, swallowing = false
  const timers = []; const every = (ms, fn) => { const id = setInterval(fn, ms); timers.push(id); return id }
  log('conn', { conn, remotePort: req.socket.remotePort })
  // Bytes arrive here already paced by the proxy; count them as read.
  sock.on('data', chunk => { rxBytes += chunk.length })
  ws.on('pong', () => { const rttMs = Date.now() - (ws.__pingAt || Date.now()); lastPongAt = Date.now(); log('server_pong', { conn, rttMs }) })
  ws.on('ping', data => log('ping_rx', { conn, n: data.toString() }))
  every(30_000, () => {
    if (swallowing || ws.readyState !== ws.OPEN || !daemonRegistered) return
    if (GRACE_MODE === 'real' && Date.now() - lastPongAt > 45_000) {
      log('server_4001', { conn, sincePongMs: Date.now() - lastPongAt, grace: 'real' })
      ws.close(4001, 'pong_grace_expired'); return
    }
    ws.__pingAt = Date.now(); ws.ping(); log('server_ping', { conn })
  })
  if (GRACE_MODE === 'strict') every(1_000, () => {
    if (!swallowing && daemonRegistered && ws.readyState === ws.OPEN && Date.now() - lastPongAt > 45_000) {
      log('server_4001', { conn, sincePongMs: Date.now() - lastPongAt, grace: 'strict' })
      ws.close(4001, 'pong_grace_expired')
    }
  })
  every(1_000, () => log('stat', { conn, rxBytes, rxMsgs, consumed, consumedBytes, ackSent, paused: sock.isPaused(), simFrames, simBytes, simMaxPayload, ptyBytes, ptyMaxGapMs }))
  if (TICK_MS > 0) every(TICK_MS, () => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'harness_tick' })) })
  const armLimiter = () => {
    limited = true
    if (pacer) { pacer.bps = readBps; pacer.limited = true; pacer.pump() }
    log('ratelimit_on', { conn, readBps, paced: !!pacer })
    for (const step of READ_BPS_STEPS) {
      timers.push(setTimeout(() => { readBps = step.bps; if (pacer) pacer.bps = step.bps; log('ratestep_on', { conn, atMs: step.atMs, readBps }) }, step.atMs))
    }
  }
  const mediaSentAt = new Map()
  const scheduleMedia = (agentId) => {
    for (let i = 0; i < MEDIA_COUNT; i++) {
      timers.push(setTimeout(() => {
        if (ws.readyState !== ws.OPEN) return
        const requestId = randomUUID()
        mediaSentAt.set(requestId, Date.now())
        ws.send(JSON.stringify({ type: 'media_preview', daemonId: 'wslh', agentId, requestId, cwd: MEDIA_CWD, path: MEDIA_PATH }))
        log('media_sent', { conn, requestId, index: i })
      }, MEDIA_START_MS + i * MEDIA_SPACING_MS))
    }
  }
  const sendAck = () => { if (!swallowing && ackEnabled && consumed > ackSent && ws.readyState === ws.OPEN) { ackSent = consumed; ws.send(JSON.stringify({ type: 'rx_progress', seq: ackSent })); log('rx_progress', { conn, seq: ackSent }) } }
  every(250, sendAck)
  ws.on('message', (raw, isBinary) => {
    rxMsgs++; consumed++; consumedBytes += raw.length
    if (isBinary) {
      // Simulator frame: [u8 idLen][agentId][u16 w][u16 h][JPEG]
      const payload = raw.length - (1 + raw[0] + 4)
      simFrames++; simBytes += raw.length; simMaxPayload = Math.max(simMaxPayload, payload)
      log('sim_frame', { conn, bytes: raw.length, payload, jpeg: raw[1 + raw[0] + 4] === 0xff && raw[2 + raw[0] + 4] === 0xd8 })
    }
    // The swallow scenario deliberately withholds acknowledgements after this
    // point to emulate a peer that consumes frames but stops reporting progress.
    // It still counts every frame, matching the real server's receive rule.
    if (swallowing) return
    let message = {}; if (!isBinary) { try { message = JSON.parse(raw.toString()) } catch {} }
    if (message.type === 'output') {
      const now = Date.now()
      ptyBytes += raw.length
      if (LOG_PTY) log('pty_rx', { conn, bytes: raw.length })
      if (loadAt && now - loadAt >= 20_000 && lastPtyAt) ptyMaxGapMs = Math.max(ptyMaxGapMs, now - lastPtyAt)
      lastPtyAt = now
    }
    if (message.type === 'agent_spawned') log('agent_spawned', { conn, agentId: message.agentId, agentKey: message.agentKey })
    if (message.type === 'sim_health') log('sim_health', { conn, agentId: message.agentId, failed: (message.checks || []).filter(c => c.status === 'fail').map(c => c.id) })
    if (message.type === 'media_preview_result') {
      const sentAt = mediaSentAt.get(message.requestId)
      log('media_result', { conn, requestId: message.requestId, error: message.error ?? null, dataLen: typeof message.data === 'string' ? message.data.length : 0, wireBytes: raw.length, width: message.width ?? null, height: message.height ?? null, latencyMs: sentAt ? Date.now() - sentAt : null })
    }
    if (message.type === 'ready' && ACK_REQUESTED && message.capabilities?.creditAckV1 === true) { ackEnabled = true; log('credit_ack_negotiated', { conn }) }
    if (ackEnabled && consumed - ackSent >= ACK_MESSAGE_THRESHOLD) sendAck()
    if (message.type !== 'ready' || (!FLOOD && !SIM) || floodStarted) return
    floodStarted = true
    setTimeout(() => {
      if (ws.readyState !== ws.OPEN) return
      const agentId = randomUUID()
      if (FLOOD) { ws.send(JSON.stringify({ type: 'spawn', agentId, spawnAttemptId: randomUUID(), agentKey: 'sh', cols: 120, rows: 40, cwd: tmpdir() })); log('spawn_sent', { conn, agentId }) }
      if (SIM) {
        const simAgentId = randomUUID(), spawnAttemptId = randomUUID()
        ws.send(JSON.stringify({ type: 'sim_subscribe', agentId: simAgentId, daemonId: 'wslh', spawnAttemptId }))
        ws.send(JSON.stringify({ type: 'spawn', agentId: simAgentId, spawnAttemptId, agentKey: 'sim_ios', cols: 120, rows: 40, cwd: tmpdir() })); log('sim_spawn_sent', { conn, agentId: simAgentId })
      }
      setTimeout(() => {
        if (ws.readyState !== ws.OPEN) return
        const sendFloodInput = () => { if (ws.readyState !== ws.OPEN) return; ws.send(JSON.stringify({ type: 'input', agentId, data: Buffer.from(PTY_MODE === 'trickle' ? TRICKLE_CMD : PTY_MODE === 'trickle1' ? TRICKLE1_CMD : FLOOD_CMD).toString('base64') })); log('flood_input_sent', { conn, pty: PTY_MODE }) }
        if (FLOOD) { if (PTY_START_MS > 0) timers.push(setTimeout(sendFloodInput, PTY_START_MS)); else sendFloodInput() }
        loadAt = Date.now(); log('load_on', { conn, pty: PTY_MODE, sim: SIM })
        if (MEDIA_COUNT > 0) scheduleMedia(agentId)
        if (MODE === 'ratelimit') armLimiter()
        if (STOP === 'stopread') timers.push(setTimeout(() => { readStopped = true; sock.pause(); pacer?.stop(); log('stopread_on', { conn }) }, STOP_AFTER_MS))
        if (STOP === 'swallow') timers.push(setTimeout(() => { swallowing = true; ws._autoPong = false; log('swallow_on', { conn, consumed, ackSent }) }, STOP_AFTER_MS))
      }, 200)
    }, 300)
  })
  ws.on('close', (code, reason) => { for (const id of timers) { clearInterval(id); clearTimeout(id) } log('close', { conn, code, reason: reason.toString() || undefined, rxBytes, consumed }) })
  ws.on('error', err => log('ws_error', { conn, error: String(err) }))
  daemonRegistered = true; lastPongAt = Date.now(); log('daemon_registered', { conn })
  ws.send(JSON.stringify({ type: 'daemon_registered', capabilities: { rulesContextAckV1: true, ...(ACK_REQUESTED ? { creditAckV1: true } : {}) } }))
})
function shutdown() { log('shutdown'); try { closeSync(logFd) } catch {}; process.exit(0) }
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown)
