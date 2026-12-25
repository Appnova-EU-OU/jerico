// Offline self-test for judge.mjs: synthetic logs only, no daemon, server or
// port. Negative fixtures (from review R1 SOL6/SOL61) must be RED; positive
// controls must stay GREEN. usage: node judge-selftest.mjs  (exit 1 on mismatch)
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const JUDGE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'judge.mjs')
const root = mkdtempSync(path.join(tmpdir(), 'wslh-judge-selftest-'))
const lines = (events) => events.map(e => JSON.stringify(e)).join('\n') + '\n'
let n = 0
function judge(scenario, { marks = {}, server = [], daemon = [], baseline = null, files = {} }) {
  const dir = path.join(root, `case${++n}`)
  spawnSync('mkdir', ['-p', dir])
  for (const [name, body] of Object.entries(files)) writeFileSync(path.join(dir, name), body)
  writeFileSync(path.join(dir, 'marks.json'), JSON.stringify({ serverPort: 47811, ...marks }))
  writeFileSync(path.join(dir, 'server.log'), lines(server))
  writeFileSync(path.join(dir, 'daemon.log'), lines(daemon))
  const args = [JUDGE, scenario, 'fixed', dir]
  if (baseline) {
    const bdir = path.join(root, `case${n}-baseline`)
    spawnSync('mkdir', ['-p', bdir])
    writeFileSync(path.join(bdir, 'server.log'), lines(baseline))
    args.push(bdir)
  }
  const r = spawnSync(process.execPath, args, { encoding: 'utf8' })
  return { pass: r.status === 0, out: r.stdout.trim() }
}

// ── builders ────────────────────────────────────────────────────────────────
const T0 = 1_000
const stats = (from, to, step, f) => { const out = []; for (let t = from; t <= to; t += step) out.push({ ts: t, ev: 'stat', conn: 1, ...f(t) }); return out }
const frames = (from, to, every, wire = 30_000) => { const out = []; for (let t = from; t <= to; t += every) out.push({ ts: t, ev: 'sim_frame', conn: 1, bytes: wire, payload: wire - 41, jpeg: true }); return out }
const pongs = (from, to, rtt) => { const out = []; for (let t = from; t <= to; t += 30_000) out.push({ ts: t, ev: 'server_pong', conn: 1, rttMs: rtt }); return out }
const simSpawned = [{ ts: T0 + 400, ev: 'agent_spawned', conn: 1, agentKey: 'sim_ios' }]
const load = [{ ts: T0, ev: 'flood_input_sent', conn: 1 }, { ts: T0, ev: 'load_on', conn: 1 }, { ts: T0, ev: 'ratelimit_on', conn: 1 }]
const END = T0 + 120_000

function simRow(rate, { frameEvents, spawned = true }) {
  return {
    marks: { readBps: rate, flag: 'on', sim: 1, pty: 'none' },
    server: [...load, ...(spawned ? simSpawned : []), ...stats(T0, END, 1_000, t => ({ rxBytes: (t - T0) * rate / 1000, consumedBytes: (t - T0) * rate / 1000, ptyBytes: 0, ptyMaxGapMs: 0 })), ...frameEvents, ...pongs(T0 + 30_000, END, 300)],
  }
}
function ptySimRow(rate, { frameEvents, spawned = true, ptyRate = rate * 0.6, pauseMs = 0 }) {
  const daemon = pauseMs > 0 ? [{ ts: T0 + 50_000, event: 'pty.credit.paused', agentId: 'a1' }, { ts: T0 + 50_000 + pauseMs, event: 'pty.credit.resumed', agentId: 'a1' }] : []
  return {
    daemon,
    marks: { readBps: rate, flag: 'on', sim: 1, pty: 'flood' },
    server: [...load, ...(spawned ? simSpawned : []), ...stats(T0, END, 1_000, t => ({ rxBytes: (t - T0) * rate / 1000, consumedBytes: (t - T0) * rate / 1000, ptyBytes: (t - T0) * ptyRate / 1000, ptyMaxGapMs: 400 })), ...frameEvents, ...pongs(T0 + 30_000, END, 300)],
  }
}
function collapseRow({ withFrames, ptyAfterStep = true }) {
  const step = T0 + 60_000
  return {
    marks: { readBps: 262144, gate4001: 1, sim: 1, pty: 'flood', grace: 'real' },
    server: [...load, ...simSpawned, { ts: step, ev: 'ratestep_on', conn: 1, readBps: 32768, atMs: 60000 },
      ...stats(step + 10_000, END, 1_000, t => ({ rxBytes: (t - step) * 32768 / 1000, consumedBytes: 0, ptyBytes: ptyAfterStep ? (t - step) * 16000 / 1000 : 0 })),
      ...(withFrames ? frames(T0 + 2_000, END, 2_000) : []), ...pongs(T0 + 30_000, END, 2_000)],
  }
}
// R7 ruling R-B: collapse to `to` B/s at +60 s; one sim gap of gapMs after the step.
function collapseDrainRow({ to, gapMs, achieved = to, windowRate = to, windowEvent = true, with4001 = false }) {
  const step = T0 + 60_000
  const fr = [...frames(T0 + 2_000, step + 5_000, 2_000, 57_231), ...frames(step + 5_000 + gapMs, END, 2_000, 10_495)]
  const daemon = windowEvent ? [{ ts: step + 1_700, event: 'ws.credit.window', fromBytes: 131072, windowBytes: windowRate * 5, rateBytesPerSecond: windowRate }] : []
  return {
    daemon,
    marks: { readBps: 262144, windowBytes: 131072, gate4001: 0, sim: 1, pty: 'flood', grace: 'real' },
    server: [...load, ...simSpawned, { ts: step, ev: 'ratestep_on', conn: 1, readBps: to, atMs: 60000 },
      ...stats(step + 10_000, END, 1_000, t => ({ rxBytes: (t - step) * achieved / 1000, consumedBytes: 0, ptyBytes: (t - step) * to * 0.4 / 1000 })),
      ...fr, ...pongs(T0 + 30_000, END, 2_000), ...(with4001 ? [{ ts: step + 30_000, ev: 'server_4001', conn: 1 }] : [])],
  }
}
function unthrottledOn({ empty, baseline }) {
  if (empty) return { marks: { readBps: 0, flag: 'on' }, server: [], baseline: baseline ?? null }
  return {
    marks: { readBps: 0, flag: 'on' },
    server: [...load, ...stats(T0, END, 1_000, t => ({ rxBytes: (t - T0) * 5e6 / 1000, consumedBytes: (t - T0) * 5e6 / 1000 })), ...pongs(T0 + 30_000, END, 20)],
    baseline,
  }
}
const offBaseline = [{ ts: T0, ev: 'flood_input_sent', conn: 1 }, ...stats(T0, END, 1_000, t => ({ rxBytes: (t - T0) * 5e6 / 1000, consumedBytes: (t - T0) * 5e6 / 1000 }))]
function mediaRow(rung1) {
  const sent = [], res = []
  for (let i = 0; i < 10; i++) { const ts = T0 + 20_000 + i * 16_500; sent.push({ ts, ev: 'media_sent', conn: 1, requestId: `r${i}`, index: i }); res.push({ ts: ts + 3_000, ev: 'media_result', conn: 1, requestId: `r${i}`, error: null, dataLen: 60_000, wireBytes: 60_400, latencyMs: 3_000 }) }
  return { marks: { readBps: 16384, mediaCount: 10, mediaCap: 65536, mediaRung1B64: rung1 }, server: [...load, { ts: T0, ev: 'conn', conn: 1 }, ...sent, ...res] }
}

function detectRow({ sim, pty, framesBefore, ptyBefore, spawned = sim }) {
  const stop = T0 + 30_000
  const server = [...load, ...(spawned ? simSpawned : []), { ts: stop, ev: 'stopread_on', conn: 1 },
    ...stats(T0, stop + 20_000, 1_000, t => ({ rxBytes: 0, consumedBytes: 0, ptyBytes: ptyBefore && t < stop ? (t - T0) * 10 : (ptyBefore ? 30_000 * 10 : 0) })),
    ...(framesBefore ? frames(T0 + 2_000, stop - 1_000, 2_000) : [])]
  const daemon = [{ ts: stop + 10_000, event: 'ws.heartbeat.timeout' }]
  return { marks: { sim: sim ? 1 : 0, pty: pty ? 'flood' : 'none' }, server, daemon }
}

// R7 ruling R-A: the unthrottled gate judges a ledger of interleaved pairs.
function judgeSet(pairs) {
  const f = path.join(root, `set${++n}.jsonl`)
  writeFileSync(f, pairs.map(p => JSON.stringify(p)).join('\n') + '\n')
  const r = spawnSync(process.execPath, [JUDGE, 'UNTHROTTLED_SET', 'fixed', f], { encoding: 'utf8' })
  return { pass: r.status === 0, out: r.stdout.trim() }
}
const pairsOf = (daemon, ratios, onBps = 4e6, onPass = true) => ratios.map((r, i) => ({ daemon, pair: i + 1, offBps: Math.round(onBps / r), onBps, onPass }))
const todayFive = pairsOf('today', [1.117, 0.679, 0.936, 0.95, 1.0])

// ── cases ───────────────────────────────────────────────────────────────────
const cases = [
  // SOL61 F3: PTYSIM with zero frames, zero PTY bytes, no pongs
  ['RED', 'PTYSIM zero frames, zero PTY (SOL61)', 'PTYSIM', { marks: { readBps: 8192 }, server: [{ ts: T0, ev: 'load_on', conn: 1 }, { ts: 21_000, ev: 'stat', conn: 1, ptyBytes: 0 }, { ts: 301_000, ev: 'stat', conn: 1, ptyBytes: 0 }] }],
  // SOL6 F3: PTYSIM 16 KiB/s, PTY goodput 20 KiB/s, zero sim frames
  ['RED', 'PTYSIM PTY-only traffic, zero frames (SOL6)', 'PTYSIM', ptySimRow(16384, { frameEvents: [], ptyRate: 20480 })],
  ['RED', 'PTYSIM frames but sim never spawned', 'PTYSIM', ptySimRow(16384, { frameEvents: frames(T0 + 2_000, END, 1_500), spawned: false })],
  ['RED', 'PTYSIM frames stop after 40 s (gap > 10 s)', 'PTYSIM', ptySimRow(16384, { frameEvents: frames(T0 + 2_000, T0 + 40_000, 1_500) })],
  ['GREEN', 'PTYSIM control', 'PTYSIM', ptySimRow(16384, { frameEvents: frames(T0 + 2_000, END, 1_500) })],
  // R7 ruling R-C: PTY credit pause gate is 7 s at <= 8 KiB/s, 5 s above
  ['GREEN', 'PTYSIM 8 KiB/s pause 5614 ms (R6 trace) under the 7 s gate', 'PTYSIM', ptySimRow(8192, { frameEvents: frames(T0 + 2_000, END, 7_000, 10_495), pauseMs: 5_614 })],
  ['RED', 'PTYSIM 8 KiB/s pause 7001 ms over the 7 s gate', 'PTYSIM', ptySimRow(8192, { frameEvents: frames(T0 + 2_000, END, 7_000, 10_495), pauseMs: 7_001 })],
  ['RED', 'PTYSIM 16 KiB/s pause 5614 ms keeps the 5 s gate', 'PTYSIM', ptySimRow(16384, { frameEvents: frames(T0 + 2_000, END, 1_500), pauseMs: 5_614 })],
  ['GREEN', 'PTYSIM 16 KiB/s pause 5000 ms (boundary)', 'PTYSIM', ptySimRow(16384, { frameEvents: frames(T0 + 2_000, END, 1_500), pauseMs: 5_000 })],
  // SOL61 F3: collapse with step and read rate but no producer evidence
  ['RED', 'COLLAPSE no frames (SOL61)', 'COLLAPSE', collapseRow({ withFrames: false })],
  ['RED', 'COLLAPSE no PTY after step', 'COLLAPSE', collapseRow({ withFrames: true, ptyAfterStep: false })],
  ['GREEN', 'COLLAPSE control', 'COLLAPSE', collapseRow({ withFrames: true })],
  // R7 ruling R-B: gap gate (W_max + SIM_FRAME_MAX)/R_new + 2 s; survival primary
  ['GREEN', 'COLLAPSE ->16 gap 11317 ms (R6 trace) under the 14 s drain bound', 'COLLAPSE', collapseDrainRow({ to: 16384, gapMs: 11_317 })],
  ['RED', 'COLLAPSE ->16 gap 14100 ms over the 14 s drain bound', 'COLLAPSE', collapseDrainRow({ to: 16384, gapMs: 14_100 })],
  ['GREEN', 'COLLAPSE ->8 gap 21173 ms (R6 trace) under the 26 s drain bound', 'COLLAPSE', collapseDrainRow({ to: 8192, gapMs: 21_173 })],
  ['RED', 'COLLAPSE ->8 gap 26100 ms over the 26 s drain bound', 'COLLAPSE', collapseDrainRow({ to: 8192, gapMs: 26_100 })],
  ['RED', 'COLLAPSE ->8 with a server 4001 (now gated at every depth)', 'COLLAPSE', collapseDrainRow({ to: 8192, gapMs: 5_000, with4001: true })],
  ['RED', 'COLLAPSE ->16 achieved 14000 B/s (outside 10%)', 'COLLAPSE', collapseDrainRow({ to: 16384, gapMs: 5_000, achieved: 14_000 })],
  ['RED', 'COLLAPSE ->16 estimator not converged (R_hat 40000)', 'COLLAPSE', collapseDrainRow({ to: 16384, gapMs: 5_000, windowRate: 40_000 })],
  ['RED', 'COLLAPSE ->16 no window move after the step', 'COLLAPSE', collapseDrainRow({ to: 16384, gapMs: 5_000, windowEvent: false })],
  // SOL61 F3: unthrottled ON with empty logs and no baseline
  ['RED', 'CREDIT unthrottled empty logs, no baseline (SOL61)', 'CREDIT', unthrottledOn({ empty: true })],
  ['RED', 'CREDIT unthrottled traffic but no baseline', 'CREDIT', unthrottledOn({ empty: false })],
  ['GREEN', 'CREDIT unthrottled control with OFF baseline', 'CREDIT', unthrottledOn({ empty: false, baseline: offBaseline })],
  // R7 ruling R-A: a single pair below 90% of its OFF no longer fails on its own
  ['GREEN', 'CREDIT unthrottled ON at 63.5% of its OFF (judged in the set)', 'CREDIT', unthrottledOn({ empty: false, baseline: [{ ts: T0, ev: 'flood_input_sent', conn: 1 }, ...stats(T0, END, 1_000, t => ({ rxBytes: (t - T0) * 7.874e6 / 1000, consumedBytes: (t - T0) * 7.874e6 / 1000 }))] })],
  // SOL6 F4: MEDIA with a small fixture passes vacuously
  ['RED', 'MEDIA rung1 50 KB, not ~405 KB (SOL6)', 'MEDIA', mediaRow(50_000)],
  ['GREEN', 'MEDIA control rung1 409160', 'MEDIA', mediaRow(409_160)],
  // R6 F10 (SOL6 R2-2): detection rows must show their producer before the stop
  ['RED', 'CREDIT_STOP SIM producer, zero sim frames (SOL6)', 'CREDIT_STOP', detectRow({ sim: true, pty: false, framesBefore: false, ptyBefore: false })],
  ['RED', 'CREDIT_STOP SIM frames but sim never spawned', 'CREDIT_STOP', detectRow({ sim: true, pty: false, framesBefore: true, ptyBefore: false, spawned: false })],
  ['RED', 'CREDIT_STOP PTY producer, zero PTY bytes before stop', 'CREDIT_STOP', detectRow({ sim: false, pty: true, framesBefore: false, ptyBefore: false })],
  ['RED', 'CREDIT_STOP both, PTY ok but zero sim frames', 'CREDIT_STOP', detectRow({ sim: true, pty: true, framesBefore: false, ptyBefore: true })],
  ['GREEN', 'CREDIT_STOP SIM control', 'CREDIT_STOP', detectRow({ sim: true, pty: false, framesBefore: true, ptyBefore: false })],
  ['GREEN', 'CREDIT_STOP PTY control', 'CREDIT_STOP', detectRow({ sim: false, pty: true, framesBefore: false, ptyBefore: true })],
  ['GREEN', 'CREDIT_STOP both control', 'CREDIT_STOP', detectRow({ sim: true, pty: true, framesBefore: true, ptyBefore: true })],
  // SOL61 residual: a MEDIA row that requested nothing cannot pass
  ['RED', 'MEDIA zero requests (mediaCount 0)', 'MEDIA', { ...mediaRow(409_160), marks: { ...mediaRow(409_160).marks, mediaCount: 0 }, server: [...load, { ts: T0, ev: 'conn', conn: 1 }] }],
  // SIM wire-size boundary: header + JPEG <= 65536 B
  ['GREEN', 'SIM wire 65536 B (boundary)', 'SIM', simRow(16384, { frameEvents: frames(T0 + 2_000, END, 1_500, 65_536) })],
  ['RED', 'SIM wire 65537 B (over boundary)', 'SIM', simRow(16384, { frameEvents: frames(T0 + 2_000, END, 1_500, 65_537) })],
  ['RED', 'SIM burst then 30 s gap (avg fps ok, max gap not)', 'SIM', simRow(16384, { frameEvents: [...frames(T0 + 20_000, T0 + 80_000, 500), ...frames(T0 + 110_000, END, 500)] })],
  ['RED', 'SIM never spawned', 'SIM', simRow(16384, { frameEvents: frames(T0 + 2_000, END, 1_500), spawned: false })],
  ['GREEN', 'SIM control 16 KiB/s', 'SIM', simRow(16384, { frameEvents: frames(T0 + 2_000, END, 1_500) })],
  ['GREEN', 'SIM control 8 KiB/s, one frame per 4.5 s', 'SIM', simRow(8192, { frameEvents: frames(T0 + 2_000, END, 4_500, 16_000) })],
]

const setCases = [
  ['GREEN', 'SET new median 0.90 (R6 pairs + 2), ON mean = today', [...pairsOf('new', [0.635, 0.982, 0.857, 0.95, 0.9]), ...todayFive]],
  ['GREEN', 'SET new median exactly 0.85', [...pairsOf('new', [0.6, 0.8, 0.85, 0.9, 1.0]), ...todayFive]],
  ['RED', 'SET new median 0.84', [...pairsOf('new', [0.6, 0.8, 0.84, 0.9, 1.0]), ...todayFive]],
  ['RED', 'SET new ON mean 85% of today ON mean', [...pairsOf('new', [0.95, 0.95, 0.95, 0.95, 0.95], 3.4e6), ...todayFive]],
  ['RED', 'SET only 3 new pairs (the R6 run)', [...pairsOf('new', [0.635, 0.982, 0.857]), ...todayFive]],
  ['RED', 'SET only 3 today pairs', [...pairsOf('new', [0.9, 0.9, 0.9, 0.9, 0.9]), ...pairsOf('today', [1, 1, 1])]],
  ['RED', 'SET a new ON row failed its own checks (kill or no baseline)', [...pairsOf('new', [0.9, 0.9, 0.9, 0.9]), { daemon: 'new', pair: 5, offBps: 4e6, onBps: 4e6, onPass: false }, ...todayFive]],
  ['RED', 'SET empty ledger', []],
]

// R7 R-D: the SIM detail reports the capture + ladder cost from the shims' log
// (three captures: 1100, 1200, 1500 ms -> p50 1200, max 1500; never gated).
const timingLog = [[0, 'shot_start'], [80, 'shot_end 0'], [90, 'sips_start'], [600, 'sips_end 0'], [610, 'sips_start'], [1100, 'sips_end 0'],
  [2000, 'shot_start'], [2090, 'shot_end 0'], [2100, 'sips_start'], [3200, 'sips_end 0'],
  [4000, 'shot_start'], [4100, 'shot_end 0'], [4110, 'sips_start'], [5500, 'sips_end 0']].map(([t, k]) => `${T0 + t} ${k}`).join('\n') + '\n'
const detailChecks = [
  ['SIM detail carries capture+ladder p50/p90/max', 'SIM', { ...simRow(16384, { frameEvents: frames(T0 + 2_000, END, 1_500) }), files: { 'capture-timing.log': timingLog } }, 'capture+ladder p50/p90/max=1200/1200/1500ms n=3', true],
  ['SIM capture timing does not gate a red row', 'SIM', { ...simRow(16384, { frameEvents: [] }), files: { 'capture-timing.log': timingLog } }, 'capture+ladder p50/p90/max=1200/1200/1500ms n=3', false],
]
let bad = 0
for (const [name, scenario, fx, needle, wantPass] of detailChecks) {
  const { pass, out } = judge(scenario, fx)
  const ok = out.includes(needle) && pass === wantPass
  if (!ok) bad++
  console.log(`${ok ? 'ok  ' : 'MISMATCH'} detail ${name}\n      ${out}`)
}
for (const [want, name, ledger] of setCases) {
  const { pass, out } = judgeSet(ledger)
  const got = pass ? 'GREEN' : 'RED'
  if (got !== want) bad++
  console.log(`${got === want ? 'ok  ' : 'MISMATCH'} want=${want} got=${got} :: ${name}\n      ${out}`)
}
for (const [want, name, scenario, fx] of cases) {
  const { pass, out } = judge(scenario, fx)
  const got = pass ? 'GREEN' : 'RED'
  const ok = got === want
  if (!ok) bad++
  console.log(`${ok ? 'ok  ' : 'MISMATCH'} want=${want} got=${got} :: ${name}\n      ${out}`)
}
rmSync(root, { recursive: true, force: true })
console.log(bad ? `judge-selftest FAIL: ${bad} mismatch(es) of ${cases.length + setCases.length + detailChecks.length}` : `judge-selftest PASS: ${cases.length + setCases.length + detailChecks.length} cases`)
process.exit(bad ? 1 : 0)
