// R11 informational analyzer (#720 work-conserving SIM admission). Not a gate:
// judge.mjs is untouched. Prints one INFO line and writes evidence.json.
// usage: node r11-analyze.mjs <burst|trickle> <dir>
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'

const [mode, dir] = process.argv.slice(2)
if (!['burst', 'trickle'].includes(mode) || !dir) { console.error('usage: r11-analyze.mjs <burst|trickle> <dir>'); process.exit(2) }

function jsonLines(file, key) {
  if (!existsSync(file)) return []
  const out = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const i = line.indexOf('{')
    if (i < 0) continue
    try { const o = JSON.parse(line.slice(i)); if (o && typeof o === 'object' && key in o) out.push(o) } catch { /* non-JSON line */ }
  }
  return out
}
const d = jsonLines(path.join(dir, 'daemon.log'), 'event')
const s = jsonLines(path.join(dir, 'server.log'), 'ev')
const marks = existsSync(path.join(dir, 'marks.json')) ? JSON.parse(readFileSync(path.join(dir, 'marks.json'), 'utf8')) : {}
const dev = (name) => d.filter(e => e.event === name)
const sev = (name) => s.filter(e => e.ev === name)
const pct = (arr, p) => arr.length ? arr[Math.min(arr.length - 1, Math.floor(p * arr.length))] : null
const sorted = (arr) => [...arr].sort((a, b) => a - b)

const rate = Number(marks.readBps || 0)
const loadAt = sev('load_on')[0]?.ts ?? Infinity
const stats = sev('stat')
const lastStat = stats.at(-1)
const kills = dev('ws.heartbeat.timeout').filter(e => e.ts >= loadAt).length
const stalls = dev('ws.credit.ack_stalled').filter(e => e.ts >= loadAt).length
const server4001 = sev('server_4001').length
const frames = sev('sim_frame').filter(f => f.ts >= loadAt)
const ptyRx = sev('pty_rx').filter(p => p.ts >= loadAt)
const rateEvents = dev('ws.credit.rate').map(e => ({ tOffsetMs: e.ts - loadAt, from: e.fromBytesPerSecond, to: e.rateBytesPerSecond, windowBytes: e.windowBytes }))
const evidence = { mode, marks, rate, kills, stalls, server4001, rateEvents }
let line

if (mode === 'burst') {
  const onset = sev('flood_input_sent')[0]?.ts
  if (onset === undefined) { console.log(`R11_BURST FAIL no flood_input_sent (PTY producer never started) rate=${rate}`); process.exit(1) }
  const firstPty = ptyRx.find(p => p.ts >= onset)
  const delayMs = firstPty ? firstPty.ts - onset : null
  const preFrames = frames.filter(f => f.ts >= onset - 20_000 && f.ts < onset)
  const F = preFrames.length ? sorted(preFrames.map(f => f.bytes))[Math.floor(preFrames.length / 2)] : null
  const rHatEv = [...dev('ws.credit.rate')].filter(e => e.ts <= onset).at(-1)
  const rHat = rHatEv ? rHatEv.rateBytesPerSecond : null
  const rUsed = rHat ?? rate
  const paceMs = F ? Math.round(F / (0.5 * rUsed) * 1000) : null
  const drainMs = F && rate ? Math.round(F / rate * 1000) : null
  const inWin = (ms) => frames.filter(f => f.ts > onset && f.ts <= onset + ms).length
  const framesInPaceWindow = paceMs === null ? null : inWin(paceMs)
  const flood = ptyRx.filter(p => p.ts >= onset && p.ts <= onset + 10_000)
  const floodBytes10s = flood.reduce((a, p) => a + p.bytes, 0)
  const simFramesPre = frames.filter(f => f.ts >= loadAt + 20_000 && f.ts < onset)
  let preGap = 0, prev = loadAt + 20_000
  for (const f of simFramesPre) { preGap = Math.max(preGap, f.ts - prev); prev = f.ts }
  Object.assign(evidence, { onsetOffsetMs: onset - loadAt, firstPtyDelayMs: delayMs, frameBytesPre: F, rHatAtOnset: rHat, paceWindowMs: paceMs, frameDrainMs: drainMs, simFramesInPaceWindow: framesInPaceWindow, simFramesIn2s: inWin(2000), simFramesIn5s: inWin(5000), floodBytes10s, simFramesPre: simFramesPre.length, simPreMaxGapMs: preGap, ptyMsgsAfterOnset: ptyRx.filter(p => p.ts >= onset).length })
  line = `R11_BURST INFO rate=${rate}B/s firstPtyDelay=${delayMs}ms F=${F}B rHatAtOnset=${rHat ?? 'none'} F/L=${drainMs}ms paceWindow=F/(0.5R)=${paceMs}ms simFramesInPaceWindow=${framesInPaceWindow} in2s=${inWin(2000)} in5s=${inWin(5000)} floodBytes10s=${floodBytes10s} simPreFrames=${simFramesPre.length} simPreMaxGap=${preGap}ms 4001=${server4001} selfKills=hb:${kills},credit:${stalls}`
  evidence.pass = server4001 === 0 && kills === 0 && stalls === 0 && delayMs !== null
} else {
  const warm = loadAt + 20_000, end = lastStat?.ts ?? Infinity
  const rx = ptyRx.filter(p => p.ts >= warm && p.ts <= end)
  const gaps = []
  for (let i = 1; i < rx.length; i++) gaps.push(rx[i].ts - rx[i - 1].ts)
  const g = sorted(gaps)
  const fw = frames.filter(f => f.ts >= warm && f.ts <= end)
  let maxGap = 0, prev = warm
  for (const f of fw) { maxGap = Math.max(maxGap, f.ts - prev); prev = f.ts }
  if (lastStat) maxGap = Math.max(maxGap, lastStat.ts - prev)
  const span = lastStat ? (lastStat.ts - warm) / 1000 : 0
  Object.assign(evidence, { ptyMsgs: rx.length, ptyInterArrivalP50Ms: pct(g, 0.5), ptyInterArrivalP99Ms: pct(g, 0.99), ptyInterArrivalMaxMs: g.at(-1) ?? null, simFrames: fw.length, simFps: span > 0 ? fw.length / span : 0, simMaxGapMs: maxGap, spanS: span })
  line = `R11_TRICKLE INFO rate=${rate}B/s ptyMsgs=${rx.length} ptyInterArrival p50/p99/max=${pct(g, 0.5)}/${pct(g, 0.99)}/${g.at(-1) ?? 'n/a'}ms simFrames=${fw.length} simFps=${(span > 0 ? fw.length / span : 0).toFixed(2)} simMaxGap=${maxGap}ms 4001=${server4001} selfKills=hb:${kills},credit:${stalls}`
  evidence.pass = server4001 === 0 && kills === 0 && stalls === 0 && rx.length > 0
}
const rateSummary = rateEvents.length ? ` creditRateEvents=${rateEvents.length} last=${rateEvents.at(-1).to}B/s max=${Math.max(...rateEvents.map(e => e.to))}B/s` : ' creditRateEvents=0'
writeFileSync(path.join(dir, 'evidence.json'), JSON.stringify(evidence, null, 2))
console.log(line + rateSummary)
process.exit(0)
