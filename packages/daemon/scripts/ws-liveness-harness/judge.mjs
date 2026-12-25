// Judges one scenario run from its logs. Prints one verdict line and writes
// evidence.json next to the logs.
// usage: node judge.mjs <scenario: H1A|H1B|H2|H3|H4> <expect: current|fixed> <dir>
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'

const [scenario, expect, dir] = process.argv.slice(2)
const baselineDir = process.argv[5]
const deadlineMs = Number(process.env.BRIDGE_PONG_DEADLINE_MS || 15000)
const keepaliveMs = Number(process.env.BRIDGE_KEEPALIVE_MS || 15000)

function jsonLines(file, key) {
  if (!existsSync(file)) return []
  const out = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const i = line.indexOf('{')
    if (i < 0) continue
    try {
      const o = JSON.parse(line.slice(i))
      if (o && typeof o === 'object' && key in o) out.push(o)
    } catch { /* non-JSON daemon line */ }
  }
  return out
}

const d = jsonLines(path.join(dir, 'daemon.log'), 'event')
const s = jsonLines(path.join(dir, 'server.log'), 'ev')
const marks = existsSync(path.join(dir, 'marks.json')) ? JSON.parse(readFileSync(path.join(dir, 'marks.json'), 'utf8')) : {}
const ev = (name) => d.filter(e => e.event === name)
const sev = (name) => s.filter(e => e.ev === name)

const connected = ev('ws.connected')
const timeouts = ev('ws.heartbeat.timeout')
const closes = ev('ws.closed')
const wakes = ev('system.wake_detected')
const pongs = ev('ws.heartbeat.pong')
const paused = ev('pty.flow.paused')
// F2 contract fields (docs/briefs/daemon-ws-liveness-implement.md §5): absent on current code.
const deferrals = ev('ws.heartbeat.deferred')
const capOk = (t) => typeof t.outstandingMs === 'number' && t.outstandingMs <= 31000
const evidence = { scenario, expect, deadlineMs, keepaliveMs, marks }
let observed = 'UNKNOWN'
let pass = false
let detail = ''

function sendQSamples() {
  const f = path.join(dir, 'netstat.log')
  if (!existsSync(f)) return []
  const port = marks.serverPort
  const out = []
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^(\d+) (.*)$/)
    if (!m) continue
    const cols = m[2].trim().split(/\s+/)
    // tcp4 Recv-Q Send-Q Local Foreign state ...  — the daemon end has Foreign = server port.
    if (cols.length < 5 || !cols[4].endsWith(`.${port}`)) continue
    out.push({ ts: Number(m[1]), recvQ: Number(cols[1]), sendQ: Number(cols[2]), local: cols[3] })
  }
  return out
}

// Simulator evidence between two timestamps. The 64 KiB frame cap is the WS
// wire message (binary header + JPEG), the unit the credit stall rule counts.
const SIM_WIRE_CAP = 65_536
function simEvidence(from, to) {
  const spawned = sev('agent_spawned').some(x => x.agentKey === 'sim_ios')
  const fr = sev('sim_frame').filter(x => x.ts >= from && x.ts <= to)
  let maxGapMs = 0, prev = from
  for (const f of fr) { maxGapMs = Math.max(maxGapMs, f.ts - prev); prev = f.ts }
  if (Number.isFinite(to)) maxGapMs = Math.max(maxGapMs, to - prev)
  return { spawned, frames: fr.length, maxGapMs, maxWire: fr.reduce((m, x) => Math.max(m, x.bytes), 0), maxPayload: fr.reduce((m, x) => Math.max(m, x.payload), 0), nonJpeg: fr.filter(x => !x.jpeg).length }
}
const COMBINED_MAX_FRAME_GAP_MS = 10_000

// Capture + sips ladder cost per frame from the SIM shims' timing log (ruling
// R7 R-D): screenshot start to the last sips end before the next screenshot.
// Report-only: it explains a capture-bound cadence, it gates nothing.
function captureTiming() {
  const f = path.join(dir, 'capture-timing.log')
  if (!existsSync(f)) return null
  const cycles = []; let start = null, end = null
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    const [ts, kind] = line.trim().split(/\s+/); const t = Number(ts)
    if (!Number.isFinite(t)) continue
    if (kind === 'shot_start') { if (start !== null && end !== null) cycles.push(end - start); start = t; end = null }
    else if (kind === 'sips_end' && start !== null) end = t
  }
  if (start !== null && end !== null) cycles.push(end - start)
  const v = cycles.sort((a, b) => a - b), q = (p) => v.length ? v[Math.min(v.length - 1, Math.floor((v.length - 1) * p))] : null
  return { captures: v.length, p50Ms: q(.5), p90Ms: q(.9), maxMs: v.length ? v.at(-1) : null, captureBoundFps: q(.5) ? 1000 / q(.5) : null }
}

// Orchestrator ruling R7 R-A: unthrottled ON vs OFF is judged over a ledger
// of interleaved pairs (one JSON line per pair, written by run.sh), not per
// pair: on loopback the OFF arm alone swings more than the effect. PASS when
// each daemon has >= 5 pairs, every new ON row passed its own checks, the new
// daemon's MEDIAN ON/OFF ratio >= 85%, and its ON mean >= 90% of today's ON
// mean from the same session. usage: judge.mjs UNTHROTTLED_SET fixed <ledger>
if (scenario === 'UNTHROTTLED_SET') {
  const pairs = existsSync(dir) ? readFileSync(dir, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
  const of = (daemon) => pairs.filter(p => p.daemon === daemon)
  const median = (xs) => { const v = [...xs].sort((a, b) => a - b); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null }
  const mean = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null
  const summary = (daemon) => {
    const ps = of(daemon), ratios = ps.map(p => p.offBps > 0 ? p.onBps / p.offBps : 0)
    return { pairs: ps.length, ratios, medianRatio: median(ratios), onMean: mean(ps.map(p => p.onBps)), allOnRowsPass: ps.every(p => p.onPass === true) }
  }
  const nw = summary('new'), today = summary('today')
  const meanRatio = nw.onMean !== null && today.onMean ? nw.onMean / today.onMean : null
  const countOk = nw.pairs >= 5 && today.pairs >= 5
  const pctl = (x) => x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`
  pass = countOk && nw.allOnRowsPass && nw.medianRatio !== null && nw.medianRatio >= .85 && meanRatio !== null && meanRatio >= .9
  observed = pass ? 'GREEN' : 'RED'
  detail = `pairs new=${nw.pairs} today=${today.pairs} (gate >=5 each) newMedianOnOff=${pctl(nw.medianRatio)} (gate >=85%) newOnMean/todayOnMean=${pctl(meanRatio)} (gate >=90%) newOnRowsPass=${nw.allOnRowsPass} todayMedianOnOff=${pctl(today.medianRatio)} newRatios=[${nw.ratios.map(pctl).join(',')}] todayRatios=[${today.ratios.map(pctl).join(',')}]`
  writeFileSync(`${dir}.verdict.json`, JSON.stringify({ scenario, new: nw, today, meanRatio, pass, detail }, null, 2))
  console.log(`${scenario} ${pass ? 'PASS' : 'FAIL'} expect=${expect} observed=${observed} :: ${detail}`)
  process.exit(pass ? 0 : 1)
}

if (scenario === 'CREDIT' || scenario === 'CREDIT_STOP') {
  // load_on marks the load start for SIM-only rows that send no PTY input.
  const floodAt = Math.min(sevFirstTs('flood_input_sent'), sevFirstTs('load_on'))
  const serverPongs = sev('server_pong').filter(x => x.ts >= floodAt + 20_000).map(x => x.rttMs)
  const sorted = [...serverPongs].sort((a, b) => a - b)
  const p50 = sorted.length ? sorted[Math.floor((sorted.length - 1) * .5)] : null
  const p95 = sorted.length ? sorted[Math.floor((sorted.length - 1) * .95)] : null
  const max = sorted.length ? sorted.at(-1) : null
  const stats = sev('stat').filter(x => x.ts >= floodAt + 20_000)
  const first = stats[0], last = stats.at(-1)
  const goodput = first && last ? (last.consumedBytes - first.consumedBytes) / ((last.ts - first.ts) / 1000) : 0
  const achievedReadBps = first && last ? (last.rxBytes - first.rxBytes) / ((last.ts - first.ts) / 1000) : 0
  const timeout = timeouts.find(x => x.ts >= floodAt)
  const creditStalls = ev('ws.credit.ack_stalled')
  const stalled = creditStalls[0]
  evidence.credit = { p50, p95, max, goodputBps: goodput, achievedReadBps, server4001: sev('server_4001').length, timeout: timeout?.ts ?? null, stalled: stalled?.ts ?? null, creditSelfKills: creditStalls.length }
  if (scenario === 'CREDIT_STOP') {
    const stopAt = Math.min(sevFirstTs('stopread_on'), sevFirstTs('swallow_on'))
    // Only a kill after the stop is detection; one before it is a failure of its own.
    const preStopKills = timeouts.filter(x => x.ts >= floodAt && x.ts < stopAt).length + creditStalls.filter(x => x.ts < stopAt).length + sev('server_4001').filter(x => x.ts < stopAt).length
    const stallAfter = creditStalls.find(x => x.ts >= stopAt), timeoutAfter = timeouts.find(x => x.ts >= stopAt)
    const detectedAt = Math.min(stallAfter?.ts ?? Infinity, timeoutAfter?.ts ?? Infinity)
    const detectionMs = Number.isFinite(detectedAt) && Number.isFinite(stopAt) ? detectedAt - stopAt : null
    const by = !Number.isFinite(detectedAt) ? 'none' : stallAfter?.ts === detectedAt ? 'credit_stall' : 'heartbeat_timeout'
    evidence.credit.detectionMs = detectionMs
    evidence.credit.detectedBy = by
    evidence.credit.preStopKills = preStopKills
    evidence.credit.simFramesBeforeStop = sev('sim_frame').filter(x => x.ts < stopAt).length
    // The row only tests detection for its named producer if that producer ran before the stop.
    const simSpawned = sev('agent_spawned').some(x => x.agentKey === 'sim_ios')
    const simProducerOk = Number(marks.sim || 0) !== 1 || (simSpawned && evidence.credit.simFramesBeforeStop > 0)
    const ptyBeforeStop = sev('stat').filter(x => x.ts < stopAt).reduce((m, x) => Math.max(m, x.ptyBytes ?? 0), 0)
    const ptyProducerOk = (marks.pty ?? 'flood') === 'none' || ptyBeforeStop > 0
    evidence.credit.producerOk = { sim: simProducerOk, pty: ptyProducerOk, simSpawned, ptyBytesBeforeStop: ptyBeforeStop }
    pass = Number.isFinite(stopAt) && simProducerOk && ptyProducerOk && preStopKills === 0 && detectionMs !== null && detectionMs <= 20_000
    observed = pass ? 'GREEN' : 'RED'
    detail = `${simProducerOk && ptyProducerOk ? '' : `NO_PRODUCER_EVIDENCE(simSpawned=${simSpawned} simFramesBeforeStop=${evidence.credit.simFramesBeforeStop} ptyBytesBeforeStop=${ptyBeforeStop}) `}detection=${detectionMs ?? 'none'}ms by=${by} (gate <=20000, model 9200-10400), preStopKills=${preStopKills}, simFramesBeforeStop=${evidence.credit.simFramesBeforeStop}, stop=${Number.isFinite(stopAt) ? 'yes' : 'never'}`
  } else {
    const rate = Number(marks.readBps || 0), window = Number(marks.windowBytes || 0)
    const bound = marks.flag === 'on' && rate > 0 ? 8_000 : null
    let baselineGoodput = null
    if (rate === 0 && baselineDir && existsSync(path.join(baselineDir, 'server.log'))) {
      const baseServer = jsonLines(path.join(baselineDir, 'server.log'), 'ev')
      const baseFlood = baseServer.find(x => x.ev === 'flood_input_sent')?.ts ?? Infinity
      const bs = baseServer.filter(x => x.ev === 'stat' && x.ts >= baseFlood + 20_000)
      if (bs.length > 1) baselineGoodput = (bs.at(-1).consumedBytes - bs[0].consumedBytes) / ((bs.at(-1).ts - bs[0].ts) / 1000)
    }
    // A throttled OFF run can reconnect and briefly drain unthrottled, so it
    // is not a valid throughput baseline. Its own measured read rate is.
    // Loopback/unthrottled rows retain the ON-vs-OFF parity comparison.
    // Unthrottled ON vs OFF is gated over the interleaved set (UNTHROTTLED_SET,
    // ruling R7 R-A); a single pair reports its ratio but needs only its baseline.
    const goodputOk = rate > 0
      ? goodput >= achievedReadBps * .9
      : baselineGoodput === null ? marks.flag !== 'on' : baselineGoodput > 0
    const rateOk = rate === 0 || (achievedReadBps >= rate * .9 && achievedReadBps <= rate * 1.1)
    const primaryCreditStalls = creditStalls.filter(stall => !sev('server_4001').some(close => close.ts <= stall.ts))
    evidence.credit.primaryCreditStalls = primaryCreditStalls.length
    // Opus section 4 gate table on top of the 8 s RTT bound: p95 <= 7 s, max <= 10 s.
    const tableOk = bound === null || (p95 !== null && p95 <= 7_000 && max <= 10_000)
    evidence.credit.tableOk = tableOk
    // Prerequisites: a real load, a measurement span, traffic, and for an
    // unthrottled ON row a nonzero OFF baseline (no vacuous parity pass).
    const spanS = first && last ? (last.ts - first.ts) / 1000 : 0
    const baselineOk = !(rate === 0 && marks.flag === 'on') || (baselineGoodput !== null && baselineGoodput > 0)
    const evidenceOk = Number.isFinite(floodAt) && spanS >= 30 && goodput > 0 && baselineOk
    evidence.credit.evidenceOk = evidenceOk
    pass = evidenceOk && timeouts.length === 0 && primaryCreditStalls.length === 0 && sev('server_4001').length === 0 && (bound === null || (p95 !== null && p95 <= bound)) && tableOk && goodputOk && rateOk
    observed = pass ? 'GREEN' : 'RED'
    detail = `${evidenceOk ? '' : `NO_EVIDENCE(load=${Number.isFinite(floodAt)},span=${Math.round(spanS)}s,goodput=${Math.round(goodput)},baseline=${baselineGoodput === null ? 'none' : Math.round(baselineGoodput)}) `}p50/p95/max=${p50}/${p95}/${max}ms, bound=${bound}${bound === null ? '' : ' table=p95<=7000,max<=10000'}, selfKills=hb:${timeouts.length},credit:${creditStalls.length}, 4001=${sev('server_4001').length}, goodput=${Math.round(goodput)}B/s gate=${rate > 0 ? '>=90% achievedRead' : baselineGoodput ? `ON/OFF=${(goodput / baselineGoodput * 100).toFixed(1)}% (gated in UNTHROTTLED_SET)` : 'OFF baseline required'} baseline=${baselineGoodput === null ? 'n/a' : Math.round(baselineGoodput)}B/s achievedRead=${Math.round(achievedReadBps)}B/s target=${rate || 'unthrottled'}`
  }
} else if (scenario === 'COLLAPSE') {
  // Rate collapse: the gate is survival plus a drain-bounded sim gap (ruling
  // R7 R-B). Pong delay is reported, not gated (Opus section 4).
  const loadAt = sevFirstTs('ratelimit_on')
  const stepAt = sevFirstTs('ratestep_on')
  const stepBps = sev('ratestep_on')[0]?.readBps ?? null
  const kills = timeouts.filter(x => x.ts >= loadAt)
  const all4001 = sev('server_4001')
  const creditStalls = ev('ws.credit.ack_stalled')
  const primaryStalls = creditStalls.filter(stall => !all4001.some(close => close.ts <= stall.ts))
  const pongsAfter = sev('server_pong').filter(x => x.ts >= stepAt)
  const maxPongAfterStep = pongsAfter.reduce((m, x) => Math.max(m, x.rttMs), 0)
  const stats = sev('stat').filter(x => x.ts >= stepAt + 10_000)
  const achievedAfterStep = stats.length > 1 ? (stats.at(-1).rxBytes - stats[0].rxBytes) / ((stats.at(-1).ts - stats[0].ts) / 1000) : 0
  // Orchestrator ruling R7 R-B: survival is primary — no self-kill, no 4001 at
  // any depth, the read rate within 10% of R_new, and the estimator converged.
  const stepOk = Number.isFinite(stepAt) && stepBps !== null && achievedAfterStep >= stepBps * .9 && achievedAfterStep <= stepBps * 1.1
  // Converged: the window moved after the step and the last logged R_hat is
  // within 50% of R_new (moves are logged only at >= 25%, so R_hat is coarse).
  // When R_new * 5 s >= W_max the target stays at the cap and no move is due.
  const wMax = Number(marks.windowBytes || 131_072)
  const windowMoves = ev('ws.credit.window').filter(x => x.ts >= stepAt)
  const lastRate = windowMoves.at(-1)?.rateBytesPerSecond ?? null
  const moveDue = stepBps !== null && stepBps * 5 < wMax
  const converged = !moveDue || (lastRate !== null && lastRate >= stepBps * .5 && lastRate <= stepBps * 1.5)
  // Bytes already in the socket cannot drain faster than R_new, so the worst
  // post-step silence is (W_max + SIM_FRAME_MAX) / R_new; the gate adds 2 s.
  const gapGateMs = stepBps ? Math.round((wMax + SIM_WIRE_CAP) / stepBps * 1000) + 2_000 : 0
  const gate4001 = marks.gate4001 !== 0
  const lastStatTs = stats.at(-1)?.ts ?? Infinity
  const simAfter = simEvidence(stepAt, lastStatTs)
  const simOk = Number(marks.sim || 0) !== 1 || (simAfter.spawned && simAfter.frames > 0 && simAfter.maxGapMs <= gapGateMs && simAfter.maxWire <= SIM_WIRE_CAP && simAfter.nonJpeg === 0)
  const ptyAfter = stats.length > 1 ? stats.at(-1).ptyBytes - stats[0].ptyBytes : 0
  const ptyOk = (marks.pty ?? 'flood') === 'none' || ptyAfter > 0
  evidence.collapse = { sim: simAfter, simOk, gapGateMs, wMax, converged, moveDue, lastWindowRate: lastRate, windowMovesAfterStep: windowMoves.length, ptyBytesAfterStep: ptyAfter, ptyOk, stepAt: Number.isFinite(stepAt) ? stepAt : null, stepBps, achievedAfterStep, maxPongAfterStep, kills: kills.length, creditStalls: creditStalls.length, primaryStalls: primaryStalls.length, server4001: all4001.length, gate4001 }
  pass = stepOk && converged && simOk && ptyOk && kills.length === 0 && primaryStalls.length === 0 && all4001.length === 0
  observed = pass ? 'GREEN' : 'RED'
  detail = `${simOk && ptyOk ? '' : `NO_PRODUCER_EVIDENCE(sim spawned=${simAfter.spawned} frames=${simAfter.frames} maxGap=${simAfter.maxGapMs}ms maxWire=${simAfter.maxWire}B, ptyBytesAfterStep=${ptyAfter}) `}simFramesAfterStep=${simAfter.frames} maxFrameGapAfterStep=${simAfter.maxGapMs}ms (gate <=${gapGateMs} = (${wMax}+${SIM_WIRE_CAP})/R_new+2s) maxWire=${simAfter.maxWire}B step ${marks.readBps}->${stepBps}B/s at +${Number.isFinite(stepAt) ? stepAt - loadAt : 'never'}ms achievedAfterStep=${Math.round(achievedAfterStep)}B/s (gate +-10%) converged=${converged}${moveDue ? `(lastRhat=${lastRate ?? 'none'}, moves=${windowMoves.length})` : '(W at cap, no move due)'} maxPongAfterStep=${maxPongAfterStep}ms selfKills=hb:${kills.length},credit:${creditStalls.length}(primary ${primaryStalls.length}) 4001=${all4001.length} (gated) grace=${marks.grace}`
} else if (scenario === 'SIM' || scenario === 'PTYSIM') {
  // SIM-only: frames stay <= 64 KiB and keep flowing (>= 1 per 5 s at 8 KiB/s,
  // >= 1 per 2 s above). PTY+SIM: the simulator never holds the PTY paused
  // > 5 s (7 s at <= 8 KiB/s, ruling R-C) and the PTY keeps >= 50% of R at >= 16 KiB/s (Opus section 4).
  const loadAt = sevFirstTs('load_on'), warm = loadAt + 20_000
  const rate = Number(marks.readBps || 0)
  const kills = timeouts.filter(x => x.ts >= loadAt)
  const all4001 = sev('server_4001')
  const creditStalls = ev('ws.credit.ack_stalled')
  const primaryStalls = creditStalls.filter(stall => !all4001.some(close => close.ts <= stall.ts))
  const stats = sev('stat').filter(x => x.ts >= warm)
  const first = stats[0], last = stats.at(-1)
  const spanS = first && last ? (last.ts - first.ts) / 1000 : 0
  const framesAll = sev('sim_frame').filter(x => x.ts >= loadAt)
  const framesWarm = framesAll.filter(x => x.ts >= warm && (!last || x.ts <= last.ts))
  const fps = spanS > 0 ? framesWarm.length / spanS : 0
  const maxPayload = framesAll.reduce((m, x) => Math.max(m, x.payload), 0)
  const nonJpeg = framesAll.filter(x => !x.jpeg).length
  let maxFrameGapMs = 0, prev = warm
  for (const f of framesWarm) { maxFrameGapMs = Math.max(maxFrameGapMs, f.ts - prev); prev = f.ts }
  if (last) maxFrameGapMs = Math.max(maxFrameGapMs, last.ts - prev)
  const ptyGoodput = spanS > 0 ? (last.ptyBytes - first.ptyBytes) / spanS : 0
  // Credit pause intervals per PTY agent; a pause still open at the end runs to the last stat.
  const openAt = new Map(); let maxPauseMs = 0
  for (const e of d.filter(x => x.event === 'pty.credit.paused' || x.event === 'pty.credit.resumed').sort((a, b) => a.ts - b.ts)) {
    if (e.event === 'pty.credit.paused') { if (!openAt.has(e.agentId)) openAt.set(e.agentId, e.ts) }
    else if (openAt.has(e.agentId)) { maxPauseMs = Math.max(maxPauseMs, e.ts - openAt.get(e.agentId)); openAt.delete(e.agentId) }
  }
  for (const t of openAt.values()) maxPauseMs = Math.max(maxPauseMs, (last?.ts ?? t) - t)
  const pongs = sev('server_pong').filter(x => x.ts >= warm).map(x => x.rttMs).sort((a, b) => a - b)
  const pongMax = pongs.length ? pongs.at(-1) : null
  const fpsGate = rate > 0 && rate <= 8192 ? 0.2 : 0.5
  const simAll = simEvidence(loadAt, last?.ts ?? Infinity)
  const maxWire = framesAll.reduce((m, x) => Math.max(m, x.bytes), 0)
  // "At least one frame per 5 s (2 s)" bounds the largest gap, not only the average.
  const simGapGate = 1000 / fpsGate
  // Orchestrator ruling R7 R-C: at the supported minimum (<= 8 KiB/s) resume
  // at W/2 with the simulator on about a third of the link is structurally
  // ~5.6 s of back-pressure, so the PTY credit pause gate is 7 s there; 5 s above.
  const pauseGateMs = rate > 0 && rate <= 8192 ? 7_000 : 5_000
  const capture = captureTiming()
  evidence.sim = { capture, rate, framesWarm: framesWarm.length, fps, fpsGate, maxFrameGapMs, maxPayload, nonJpeg, ptyGoodput, maxPtyCreditPauseMs: maxPauseMs, ptyFlowPausedLines: ev('pty.flow.paused').length, serverPtyMaxGapMs: last?.ptyMaxGapMs ?? null, pongMax, kills: kills.length, creditStalls: creditStalls.length, primaryStalls: primaryStalls.length, server4001: all4001.length }
  const noKill = kills.length === 0 && primaryStalls.length === 0 && all4001.length === 0
  const spanOk = spanS >= 30
  if (scenario === 'SIM') pass = spanOk && simAll.spawned && noKill && framesWarm.length > 0 && maxWire <= SIM_WIRE_CAP && nonJpeg === 0 && fps >= fpsGate && maxFrameGapMs <= simGapGate
  else pass = spanOk && simAll.spawned && noKill && framesWarm.length > 0 && maxFrameGapMs <= COMBINED_MAX_FRAME_GAP_MS && maxWire <= SIM_WIRE_CAP && nonJpeg === 0 && ptyGoodput > 0 && maxPauseMs <= pauseGateMs && (rate < 16384 || ptyGoodput >= rate * 0.5)
  observed = pass ? 'GREEN' : 'RED'
  detail = `simSpawned=${simAll.spawned} span=${Math.round(spanS)}s maxWire=${maxWire}B (gate <=${SIM_WIRE_CAP}) maxFrameGap gate <=${scenario === 'SIM' ? simGapGate : COMBINED_MAX_FRAME_GAP_MS}ms rate=${rate || 'unthrottled'}B/s frames=${framesWarm.length} fps=${fps.toFixed(2)}${scenario === 'SIM' ? ` (gate >=${fpsGate})` : ''} maxFrameGap=${maxFrameGapMs}ms maxPayload=${maxPayload}B${scenario === 'SIM' ? ' (gate <=65536)' : ''} nonJpeg=${nonJpeg} ptyGoodput=${Math.round(ptyGoodput)}B/s${scenario === 'PTYSIM' ? ` (gate ${rate >= 16384 ? `>=${rate * 0.5}` : 'n/a'})` : ''} maxPtyCreditPause=${maxPauseMs}ms${scenario === 'PTYSIM' ? ` (gate <=${pauseGateMs})` : ''} serverPtyMaxGap=${last?.ptyMaxGapMs ?? 'n/a'}ms pongMax=${pongMax}ms selfKills=hb:${kills.length},credit:${creditStalls.length}(primary ${primaryStalls.length}) 4001=${all4001.length}${capture ? ` capture+ladder p50/p90/max=${capture.p50Ms}/${capture.p90Ms}/${capture.maxMs}ms n=${capture.captures} (bound ${capture.captureBoundFps === null ? 'n/a' : capture.captureBoundFps.toFixed(2)} fps, not gated)` : ''}`
} else if (scenario === 'MEDIA') {
  // MEDIA405: every request answered with an image (not busy, not failed),
  // base64 within the credit-mode cap, and the connection never killed.
  const loadAt = sevFirstTs('ratelimit_on')
  const sent = sev('media_sent'), results = sev('media_result')
  const delivered = results.filter(r => r.error === null && r.dataLen > 0)
  const busy = results.filter(r => r.error === 'busy')
  const failed = results.filter(r => r.error !== null && r.error !== 'busy')
  const cap = Number(marks.mediaCap || 0)
  const overCap = delivered.filter(r => cap > 0 && r.dataLen > cap)
  const kills = timeouts.filter(x => x.ts >= loadAt)
  const all4001 = sev('server_4001')
  const creditStalls = ev('ws.credit.ack_stalled')
  const primaryStalls = creditStalls.filter(stall => !all4001.some(close => close.ts <= stall.ts))
  const reconnects = sev('conn').length - 1
  const maxData = delivered.reduce((m, r) => Math.max(m, r.dataLen), 0)
  const maxLatency = results.reduce((m, r) => Math.max(m, r.latencyMs ?? 0), 0)
  evidence.media = { requested: Number(marks.mediaCount || 0), sent: sent.length, results: results.length, delivered: delivered.length, busy: busy.length, failed: failed.map(r => r.error), overCap: overCap.length, cap, maxData, maxLatency, rung1Base64: marks.mediaRung1B64, kills: kills.length, creditStalls: creditStalls.length, primaryStalls: primaryStalls.length, server4001: all4001.length, reconnects }
  // The row only tests the large-media path if the fixture's first default
  // rung really is ~405 KB of base64 (409,160 B measured, +-10%).
  const rung1Ok = Math.abs(Number(marks.mediaRung1B64 || 0) - 409_160) <= 40_916
  evidence.media.rung1Ok = rung1Ok
  pass = rung1Ok && Number(marks.mediaCount) > 0 && sent.length === Number(marks.mediaCount) && delivered.length === sent.length && overCap.length === 0 && kills.length === 0 && primaryStalls.length === 0 && all4001.length === 0
  observed = pass ? 'GREEN' : 'RED'
  detail = `media requests=${sent.length}/${marks.mediaCount} delivered=${delivered.length} busy=${busy.length} failed=${failed.length}${failed.length ? `(${[...new Set(failed.map(r => r.error))].join(',')})` : ''} maxBase64=${maxData}B cap=${cap}B rung1=${marks.mediaRung1B64}B (gate 409160+-10%${rung1Ok ? '' : ' FAILED'}) maxLatency=${maxLatency}ms selfKills=hb:${kills.length},credit:${creditStalls.length}(primary ${primaryStalls.length}) 4001=${all4001.length} reconnects=${reconnects}`
} else if (scenario === 'H1A' || scenario === 'H1X') {
  const floodAt = sevFirstTs('flood_input_sent')
  const t = timeouts.find(e => e.ts >= floodAt)
  const samples = sendQSamples()
  evidence.floodInputSentAt = floodAt
  evidence.pingRx = sev('ping_rx').map(e => ({ ts: e.ts, conn: e.conn, n: e.n }))
  evidence.pongsLogged = pongs.map(e => ({ ts: e.ts, rttMs: e.rttMs }))
  evidence.ptyPausedMaxBufferedAmount = paused.reduce((m, e) => Math.max(m, e.bufferedAmount ?? 0), 0)
  evidence.ptyPausedCount = paused.length
  evidence.daemonSendQMax = samples.reduce((m, x) => Math.max(m, x.sendQ), 0)
  evidence.serverRecvQMax = recvQServerMax()
  if (t) {
    const close = closes.find(e => e.ts >= t.ts && e.ts - t.ts < 3000)
    const conn1 = s.filter(e => e.conn === 1)
    const stats = conn1.filter(e => e.ev === 'stat' && e.ts <= t.ts && e.ts >= t.ts - deadlineMs)
    const rxGrew = stats.length >= 2 && stats[stats.length - 1].rxBytes > stats[0].rxBytes
    const pingsWindow = sev('ping_rx').filter(e => e.ts <= t.ts && e.ts >= t.ts - 2 * deadlineMs)
    const serverClose = sev('close').find(e => e.conn === 1)
    evidence.timeout = { ts: t.ts, sinceFloodMs: t.ts - floodAt }
    evidence.closeAfterTimeout = close ? { ts: close.ts, code: close.code } : null
    evidence.serverRxBytesInDeadlineWindow = stats.length ? { first: stats[0].rxBytes, last: stats[stats.length - 1].rxBytes } : null
    evidence.serverPingsAnsweredInPrior2Deadlines = pingsWindow.map(e => e.ts)
    evidence.serverClose = serverClose ?? null
    evidence.sendQAroundTimeout = samples.filter(x => x.ts >= t.ts - deadlineMs && x.ts <= t.ts + 1000)
    const red = !!close && close.code === 1006 && rxGrew
    observed = red ? 'RED' : 'TIMEOUT_WITHOUT_RED_PROOF'
    detail = `timeout +${t.ts - floodAt}ms after flood, close=${close?.code ?? 'none'}, serverRxGrewInWindow=${rxGrew}, pingsAnswered(2xDeadline)=${pingsWindow.length}, ptyPausedMaxBuf=${evidence.ptyPausedMaxBufferedAmount}, daemonSendQMax=${evidence.daemonSendQMax}`
  } else {
    observed = 'GREEN'
    detail = `no ws.heartbeat.timeout in ${marks.runMs}ms of throttled flood, ptyPaused=${paused.length}, ptyPausedMaxBuf=${evidence.ptyPausedMaxBufferedAmount}, daemonSendQMax=${evidence.daemonSendQMax}, pongs>1s=${pongs.filter(p => p.rttMs > 1000).length}`
  }
  pass = expect === 'current' ? observed === 'RED' : observed === 'GREEN'
  evidence.serverReadBytesPerSec = rxRate()
  if (scenario === 'H1X' && expect === 'fixed') {
    // V1b gate: no self-kill on ANY connection while the server was still reading,
    // at least one deferral, and any timeout that does fire respects the 30 s cap.
    const after = timeouts.filter(e => e.ts >= floodAt)
    const whileReceiving = after.filter(serverRxGrewBefore)
    const uncapped = after.filter(e => !capOk(e))
    evidence.timeoutsAfterFlood = after.map(e => ({ ts: e.ts, outstandingMs: e.outstandingMs ?? null, pingSentAt: e.pingSentAt ?? null, serverRxGrew: serverRxGrewBefore(e) }))
    evidence.deferredCount = deferrals.length
    pass = whileReceiving.length === 0 && deferrals.length >= 1 && uncapped.length === 0
    observed = pass ? 'GREEN' : 'RED'
    detail = `fixed gate @${marks.readBps ?? '?'}B/s: timeouts=${after.length} whileServerReceiving=${whileReceiving.length} deferred=${deferrals.length} uncappedOrMissingOutstandingMs=${uncapped.length}, pongs>1s=${pongs.filter(p => p.rttMs > 1000).length}`
  }
} else if (scenario === 'H1B') {
  const stopAt = sevFirstTs('stopread_on')
  const t = timeouts.find(e => e.ts >= stopAt)
  const bound = expect === 'current' ? keepaliveMs + deadlineMs + 1000 : keepaliveMs + 30000 + 1000
  evidence.stopreadAt = stopAt
  evidence.timeout = t ? { ts: t.ts, sinceStopMs: t.ts - stopAt, outstandingMs: t.outstandingMs ?? null, pingSentAt: t.pingSentAt ?? null } : null
  observed = t ? `TIMEOUT_${t.ts - stopAt}ms` : 'NO_TIMEOUT'
  pass = !!t && t.ts - stopAt <= bound && (expect === 'current' || capOk(t))
  detail = `server stopped reading entirely (still sending ticks); timeout ${t ? `+${t.ts - stopAt}ms` : 'never'} after stop, bound ${bound}ms${expect === 'fixed' ? `, outstandingMs=${t?.outstandingMs ?? 'missing'} (cap 31000)` : ''}`
} else if (scenario === 'H2') {
  const { stopAt, contAt } = marks
  const after = (arr) => arr.filter(e => e.ts >= contAt)
  const wake = after(wakes)[0]
  const tAfter = d.filter(e => e.event === 'ws.heartbeat.timeout' && e.ts >= stopAt)
  const reconn = after(connected)[0]
  const closeAfter = after(closes)[0]
  evidence.wake = wake ?? null
  evidence.timeoutsSinceStop = tAfter.map(e => ({ ts: e.ts, sinceContMs: e.ts - contAt }))
  evidence.firstCloseAfterCont = closeAfter ? { code: closeAfter.code, sinceContMs: closeAfter.ts - contAt, uptimeMs: closeAfter.uptimeMs } : null
  evidence.firstConnectAfterCont = reconn ? { sinceContMs: reconn.ts - contAt } : null
  evidence.pongsAfterCont = after(pongs).map(e => ({ sinceContMs: e.ts - contAt, rttMs: e.rttMs }))
  evidence.serverPingRxAfterCont = sev('ping_rx').filter(e => e.ts >= contAt).map(e => ({ conn: e.conn, sinceContMs: e.ts - contAt }))
  const wakeOk = !!wake && wake.ts - contAt <= 3000
  const reconnOk = !!reconn && reconn.ts - contAt <= 3000
  observed = wakeOk ? 'WAKE_DETECTED' : 'RED_NO_WAKE_DETECTION'
  detail = `wake_detected=${wake ? `+${wake.ts - contAt}ms` : 'none'}, heartbeat.timeout since STOP=${tAfter.length}${tAfter.length ? ` (first +${tAfter[0].ts - contAt}ms after CONT)` : ''}, first close after CONT=${closeAfter ? `${closeAfter.code} +${closeAfter.ts - contAt}ms` : 'none'}, reconnect=${reconn ? `+${reconn.ts - contAt}ms` : 'none in window'}`
  pass = expect === 'current' ? !wake : (wakeOk && reconnOk && tAfter.length === 0)
} else if (scenario === 'H3') {
  const c = connected[0]
  const t = c ? timeouts.find(e => e.ts >= c.ts) : undefined
  evidence.connectedAt = c?.ts ?? null
  evidence.timeoutSinceOpenMs = c && t ? t.ts - c.ts : null
  evidence.wakes = wakes.length
  // The black hole has no inbound evidence, so it must never defer.
  const deferredBefore = c && t ? deferrals.filter(e => e.ts >= c.ts && e.ts <= t.ts).length : deferrals.length
  evidence.deferredBeforeTimeout = deferredBefore
  observed = t ? `TIMEOUT_${t.ts - c.ts}ms` : 'NO_TIMEOUT'
  pass = !!t && t.ts - c.ts <= deadlineMs + 1000 && (expect === 'current' || (wakes.length === 0 && deferredBefore === 0))
  detail = `black hole: ws.connected -> ws.heartbeat.timeout ${t ? `${t.ts - c.ts}ms` : 'never'} (bound ${deadlineMs + 1000}ms), wake lines=${wakes.length}, deferred before timeout=${deferredBefore}`
} else if (scenario === 'H4') {
  evidence.connected = connected.length
  evidence.timeouts = timeouts.length
  evidence.closes = closes.map(e => ({ ts: e.ts, code: e.code }))
  evidence.serverPings = sev('ping_rx').length
  evidence.wakes = wakes.length
  observed = timeouts.length === 0 && closes.length === 0 && connected.length === 1 ? 'GREEN' : 'NOT_GREEN'
  pass = observed === 'GREEN' && wakes.length === 0
  detail = `${marks.runMs}ms idle: connects=${connected.length}, timeouts=${timeouts.length}, closes=${closes.length}, serverPingsRx=${evidence.serverPings}, wake lines=${wakes.length}`
}

// Did the server's rxBytes grow on some connection during the deadline window
// before this timeout? (Only one connection is open at a time.)
function serverRxGrewBefore(t) {
  const byConn = new Map()
  for (const e of sev('stat')) {
    if (e.ts > t.ts || e.ts < t.ts - deadlineMs) continue
    const r = byConn.get(e.conn) ?? { first: e.rxBytes, last: e.rxBytes }
    r.last = e.rxBytes
    byConn.set(e.conn, r)
  }
  return [...byConn.values()].some(r => r.last > r.first)
}
function rxRate() {
  const from = Math.min(sevFirstTs('throttle_on'), sevFirstTs('ratelimit_on'))
  const st = sev('stat').filter(e => e.conn === 1 && e.ts >= from)
  if (st.length < 2) return null
  return Math.round((st[st.length - 1].rxBytes - st[0].rxBytes) / ((st[st.length - 1].ts - st[0].ts) / 1000))
}
function sevFirstTs(name) {
  const e = sev(name)[0]
  return e ? e.ts : Infinity
}
function recvQServerMax() {
  const f = path.join(dir, 'netstat.log')
  if (!existsSync(f)) return 0
  let m = 0
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    // "<ts> tcp4 Recv-Q Send-Q Local Foreign ..." — server end has Local = server port.
    const cols = line.trim().split(/\s+/).slice(1)
    if (cols.length > 4 && cols[3].endsWith(`.${marks.serverPort}`)) m = Math.max(m, Number(cols[1]) || 0)
  }
  return m
}

evidence.observed = observed
evidence.pass = pass
evidence.detail = detail
writeFileSync(path.join(dir, 'evidence.json'), JSON.stringify(evidence, null, 2))
// H1X characterises the queue mechanism in current mode (INFO, never gates);
// in fixed mode it is the gate that separates F2 from current code (V1b).
const infoOnly = scenario === 'H1X' && expect === 'current'
const verdictWord = infoOnly ? 'INFO' : (pass ? 'PASS' : 'FAIL')
console.log(`${scenario} ${verdictWord} expect=${expect} observed=${observed} :: ${detail}`)
process.exit(infoOnly || pass ? 0 : 1)
