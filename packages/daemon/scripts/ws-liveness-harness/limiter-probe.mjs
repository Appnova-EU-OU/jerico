// Deterministic check that the fake server's read limiter paces bytes BEFORE
// the WS receiver consumes them: no message may be ACKed earlier than its
// cumulative bytes could have crossed a link of the imposed rate, and none
// much later. The probe plays the daemon; no daemon, no real port beyond a
// throwaway loopback one.
// usage: WSLH_WS_MODULE=<ws dir> node limiter-probe.mjs   (exit 1 on violation)
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const WebSocket = require(process.env.WSLH_WS_MODULE)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.WSLH_PROBE_PORT || 47899)
const RATE = 16_384
const MSG = 16_384
const COUNT = 8
const dir = mkdtempSync(path.join(tmpdir(), 'wslh-limiter-probe-'))
const serverLog = path.join(dir, 'server.log')
const server = spawn(process.execPath, [path.join(HERE, 'fake-server.mjs')], {
  env: { ...process.env, WSLH_PORT: String(PORT), WSLH_MODE: 'ratelimit', WSLH_READ_BPS: String(RATE), WSLH_ACK: '1', WSLH_PTY: 'flood', WSLH_TICK_MS: '0', WSLH_SERVER_LOG: serverLog },
  stdio: 'ignore',
})
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const logHas = (ev) => { try { return readFileSync(serverLog, 'utf8').includes(`"ev":"${ev}"`) } catch { return false } }
let failed = false
const finish = (code) => { try { server.kill('SIGTERM') } catch {}; rmSync(dir, { recursive: true, force: true }); process.exit(code) }
setTimeout(() => { console.log('limiter-probe FAIL: timeout'); finish(1) }, 60_000)

for (let i = 0; i < 40 && !logHas('listening'); i++) await sleep(100)
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/daemon`)
let seq = 0
const acks = []
ws.on('message', raw => { try { const m = JSON.parse(raw.toString()); if (m.type === 'rx_progress') acks.push({ at: performance.now(), seq: m.seq }) } catch {} })
await new Promise(r => ws.once('open', r))
ws.send(JSON.stringify({ type: 'ready', capabilities: { creditAckV1: true } })); seq++
for (let i = 0; i < 50 && !logHas('ratelimit_on'); i++) await sleep(100)
if (!logHas('ratelimit_on')) { console.log('limiter-probe FAIL: limiter never armed'); finish(1) }
await sleep(300)
const ackedBefore = Math.max(0, ...acks.map(a => a.seq))
const firstSeq = seq + 1
const t0 = performance.now()
const payload = 'x'.repeat(MSG - 40)
for (let i = 0; i < COUNT; i++) { ws.send(JSON.stringify({ type: 'probe', i, p: payload })); seq++ }
const lastSeq = seq
for (let i = 0; i < 300 && Math.max(0, ...acks.map(a => a.seq)) < lastSeq; i++) await sleep(100)

const wire = MSG + 4 // frame header bytes are small; tolerance below absorbs them
for (const a of acks.filter(x => x.seq >= firstSeq)) {
  const k = Math.min(a.seq, lastSeq) - firstSeq + 1
  const earliest = k * wire / RATE * 1000
  const elapsed = a.at - t0
  const ok = elapsed >= earliest * 0.9 - 50 && elapsed <= earliest + 1_500
  if (!ok) failed = true
  console.log(`${ok ? 'ok  ' : 'BAD '} ack seq=${a.seq} (message ${k}/${COUNT}, ${k * MSG} B) at +${Math.round(elapsed)} ms; physical earliest ${Math.round(earliest)} ms`)
}
if (Math.max(0, ...acks.map(a => a.seq)) < lastSeq) { failed = true; console.log(`BAD  last ACK ${Math.max(0, ...acks.map(a => a.seq))} < ${lastSeq}`) }
console.log(failed ? `limiter-probe FAIL (ackedBefore=${ackedBefore})` : `limiter-probe PASS: ${COUNT} x ${MSG} B at ${RATE} B/s follow the imposed rate`)
ws.close()
finish(failed ? 1 : 0)
