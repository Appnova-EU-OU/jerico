import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createSupervisorReconciler,
  RECONCILE_MAX_ATTEMPTS,
  RECONCILE_WINDOW_MS,
  RECONCILE_LIVE_PID_GRACE_MS,
  RECONCILE_MIN_SPACING_MS,
  RECONCILE_BACKOFF_CAP_MS,
  type ReconcilerDeps,
  type SupervisorFileState,
} from '../src/main/utils/supervisor-reconcile.ts'

const LOST: SupervisorFileState = { pid: 7, desired: 'running', childPid: null, lastDecision: null }

function rig(over: Partial<ReconcilerDeps> = {}, platform: NodeJS.Platform = 'win32') {
  let now = 1_000_000
  const logs: string[] = []
  const runs: number[] = []
  let release: (() => void) | null = null
  const deps: ReconcilerDeps = {
    platform,
    now: () => now,
    readState: () => LOST,
    isPidAlive: () => false,
    stopMarkerExists: () => false,
    authFailedFlag: () => false,
    endpointRejectedFlag: () => false,
    isBusy: () => false,
    run: () => { runs.push(now); return new Promise((resolve) => { release = () => resolve({ code: 0, stdout: 'reconcile.ok — respawned\n', stderr: '' }) }) },
    log: (event, detail) => { logs.push(`${event}: ${detail}`) },
    ...over,
  }
  const reconciler = createSupervisorReconciler(deps)
  return {
    reconciler, logs, runs,
    advance: (ms: number) => { now += ms },
    finish: async () => { release?.(); release = null; await new Promise((r) => setImmediate(r)) },
  }
}

test('never acts outside win32 and never even reads the state file there', () => {
  let read = 0
  const r = rig({ readState: () => { read++; return LOST } }, 'darwin')
  r.reconciler.onResult('red')
  r.reconciler.onResult('red')
  assert.equal(r.runs.length, 0)
  assert.equal(read, 0)
})

test('only a red daemon is reconciled, and any other reading resets the red clock', () => {
  const r = rig({ isPidAlive: () => true })
  r.reconciler.onResult('green')
  r.reconciler.onResult('yellow')
  assert.equal(r.runs.length, 0)
  r.reconciler.onResult('red')
  r.advance(RECONCILE_LIVE_PID_GRACE_MS - 1)
  r.reconciler.onResult('yellow') // the daemon answered: the grace starts over
  r.advance(10)
  r.reconciler.onResult('red')
  assert.equal(r.runs.length, 0)
})

test('a dead supervisor pid is reconciled right away, once, and not again while one is in flight', async () => {
  const r = rig()
  r.reconciler.onResult('red')
  r.reconciler.onResult('red')
  assert.equal(r.runs.length, 1)
  await r.finish()
  assert.match(r.logs.join('\n'), /supervisor\.reconcile: .*respawned/)
})

test('a live supervisor pid gets a grace period (restart backoff) before the exact probe is asked for', () => {
  const r = rig({ isPidAlive: () => true })
  r.reconciler.onResult('red')
  r.advance(RECONCILE_LIVE_PID_GRACE_MS - 1)
  r.reconciler.onResult('red')
  assert.equal(r.runs.length, 0)
  r.advance(1)
  r.reconciler.onResult('red')
  assert.equal(r.runs.length, 1)
})

test('nothing to reconcile: no state, a requested stop, a persisted verdict, a flag, a stop marker, or a busy tray', () => {
  const none = [
    { readState: () => null },
    { readState: () => ({ ...LOST, desired: 'stopping' }) },
    { readState: () => ({ ...LOST, lastDecision: { kind: 'stop' } }) },
    { readState: () => ({ ...LOST, lastDecision: { kind: 'give_up' } }) },
    { stopMarkerExists: () => true },
    { authFailedFlag: () => true },
    { endpointRejectedFlag: () => true },
    { isBusy: () => true },
  ] satisfies Partial<ReconcilerDeps>[]
  for (const over of none) {
    const r = rig(over)
    r.reconciler.onResult('red')
    assert.equal(r.runs.length, 0, JSON.stringify(over, (_, v) => (typeof v === 'function' ? 'fn' : v)))
  }
  // A restart verdict is still a lost supervisor.
  const restart = rig({ readState: () => ({ ...LOST, lastDecision: { kind: 'restart' } }) })
  restart.reconciler.onResult('red')
  assert.equal(restart.runs.length, 1)
})

test('at most three attempts per rolling ten minutes, then one exhausted event and silence', async () => {
  const r = rig()
  for (let i = 0; i < RECONCILE_MAX_ATTEMPTS; i++) {
    r.reconciler.onResult('red')
    await r.finish()
    r.advance(RECONCILE_MIN_SPACING_MS)
  }
  assert.equal(r.runs.length, RECONCILE_MAX_ATTEMPTS)
  r.reconciler.onResult('red'); r.reconciler.onResult('red'); r.reconciler.onResult('red')
  assert.equal(r.runs.length, RECONCILE_MAX_ATTEMPTS)
  assert.equal(r.logs.filter((l) => l.startsWith('supervisor.reconcile.exhausted')).length, 1)
  // The window rolls: the oldest attempts age out and the reconciler may act again.
  r.advance(RECONCILE_WINDOW_MS)
  r.reconciler.onResult('red')
  assert.equal(r.runs.length, RECONCILE_MAX_ATTEMPTS + 1)
})

test('a failed reconcile is logged as a warning and still counts against the cap', async () => {
  const r = rig({ run: () => Promise.resolve({ code: 75, stdout: 'reconcile.failed — io_error\n', stderr: '' }) })
  r.reconciler.onResult('red')
  await r.finish()
  assert.match(r.logs.join('\n'), /supervisor\.reconcile: .*failed/)
  r.advance(RECONCILE_MIN_SPACING_MS)
  r.reconciler.onResult('red'); await r.finish(); r.advance(RECONCILE_MIN_SPACING_MS)
  r.reconciler.onResult('red'); await r.finish(); r.advance(RECONCILE_MIN_SPACING_MS)
  r.reconciler.onResult('red'); await r.finish()
  assert.equal(r.logs.filter((l) => l.startsWith('supervisor.reconcile.exhausted')).length, 1)
})

test('a throwing state read is treated as nothing to do', () => {
  const r = rig({ readState: () => { throw new Error('EBUSY') } })
  r.reconciler.onResult('red')
  assert.equal(r.runs.length, 0)
})

const settle = () => new Promise((r) => setImmediate(r))

test('sixty ticks against a live supervisor pid: at most one run per 30 s, every skip refunded, never a false exhausted', async () => {
  const times: number[] = []
  let now = 1_000_000
  const logs: string[] = []
  const reconciler = createSupervisorReconciler({
    platform: 'win32', now: () => now, readState: () => LOST, isPidAlive: () => true, stopMarkerExists: () => false,
    authFailedFlag: () => false, endpointRejectedFlag: () => false, isBusy: () => false,
    run: () => { times.push(now); return Promise.resolve({ code: 0, stdout: 'reconcile.skip — supervisor_live\n', stderr: '' }) },
    log: (e, d) => { logs.push(`${e}: ${d}`) },
  })
  for (let i = 0; i < 60; i++) { reconciler.onResult('red'); await settle(); now += 5_000 }
  assert.ok(times.length >= 2, 'it still asks after the grace')
  for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= RECONCILE_MIN_SPACING_MS)
  assert.equal(logs.filter((l) => l.startsWith('supervisor.reconcile.exhausted')).length, 0)
})

test('after a respawn the new supervisor gets the full grace while the daemon boots (no extra runs)', async () => {
  let now = 1_000_000
  let state: SupervisorFileState = LOST
  let alive = false
  const runs: number[] = []
  const reconciler = createSupervisorReconciler({
    platform: 'win32', now: () => now, readState: () => state, isPidAlive: () => alive, stopMarkerExists: () => false,
    authFailedFlag: () => false, endpointRejectedFlag: () => false, isBusy: () => false,
    run: () => { runs.push(now); state = { ...LOST, pid: 99 }; alive = true; return Promise.resolve({ code: 0, stdout: 'reconcile.ok — respawned\n', stderr: '' }) },
    log: () => {},
  })
  reconciler.onResult('red'); await settle()
  assert.equal(runs.length, 1)
  for (let t = 0; t < RECONCILE_LIVE_PID_GRACE_MS - 5_000; t += 5_000) { now += 5_000; reconciler.onResult('red'); await settle() }
  assert.equal(runs.length, 1, 'daemon still booting inside the grace')
})

test('a changed supervisor pid restarts the grace clock', () => {
  let now = 1_000_000
  let state: SupervisorFileState = LOST
  const runs: number[] = []
  const reconciler = createSupervisorReconciler({
    platform: 'win32', now: () => now, readState: () => state, isPidAlive: () => true, stopMarkerExists: () => false,
    authFailedFlag: () => false, endpointRejectedFlag: () => false, isBusy: () => false,
    run: () => { runs.push(now); return new Promise(() => {}) },
    log: () => {},
  })
  reconciler.onResult('red')
  now += RECONCILE_LIVE_PID_GRACE_MS - 1
  state = { ...LOST, pid: 8 }
  reconciler.onResult('red')
  now += 10
  reconciler.onResult('red')
  assert.equal(runs.length, 0)
})

test('three real failures end in exactly one exhausted event; an unrunnable CLI is refunded', async () => {
  const r = rig({ run: () => Promise.resolve({ code: 75, stdout: 'reconcile.failed — io_error\n', stderr: '' }) })
  for (let i = 0; i < 3; i++) { r.reconciler.onResult('red'); await r.finish(); r.advance(RECONCILE_MIN_SPACING_MS) }
  r.reconciler.onResult('red')
  assert.equal(r.logs.filter((l) => l.startsWith('supervisor.reconcile:')).length, 3)
  assert.equal(r.logs.filter((l) => l.startsWith('supervisor.reconcile.exhausted')).length, 1)

  const broken = rig({ run: () => Promise.reject(new Error('ENOENT')) })
  for (let i = 0; i < 6; i++) { broken.reconciler.onResult('red'); await broken.finish(); broken.advance(RECONCILE_MIN_SPACING_MS) }
  assert.equal(broken.logs.filter((l) => l.startsWith('supervisor.reconcile.exhausted')).length, 0)
  assert.equal(broken.logs.filter((l) => l.includes('could not run')).length, 1, 'logged once, not every run')
})

const skipRun = (reason = 'supervisor_live') => () => Promise.resolve({ code: 0, stdout: `reconcile.skip — ${reason}\n`, stderr: '' })

test('constant skip: runs follow the 30/60/120/240/300 s backoff and the register gets one entry', async () => {
  let now = 1_000_000
  const times: number[] = []
  const logs: string[] = []
  const reconciler = createSupervisorReconciler({
    platform: 'win32', now: () => now, readState: () => LOST, isPidAlive: () => false, stopMarkerExists: () => false,
    authFailedFlag: () => false, endpointRejectedFlag: () => false, isBusy: () => false,
    run: () => { times.push(now); return skipRun()() }, log: (e, d) => { logs.push(`${e}: ${d}`) },
  })
  for (let i = 0; i < 60; i++) { reconciler.onResult('red'); await settle(); now += 30_000 }
  const gaps = times.slice(1).map((t, i) => t - times[i])
  assert.deepEqual(gaps.slice(0, 5), [60_000, 120_000, 240_000, 300_000, 300_000])
  assert.ok(gaps.every((g) => g <= RECONCILE_BACKOFF_CAP_MS + 30_000))
  assert.equal(logs.filter((l) => l.startsWith('supervisor.reconcile:')).length, 1)
  assert.equal(logs.filter((l) => l.startsWith('supervisor.reconcile.exhausted')).length, 0)
})

test('a changed skip reason is logged once; green, pid change and respawn reset the backoff', async () => {
  let now = 1_000_000
  let reason = 'supervisor_live'
  let state: SupervisorFileState = LOST
  let outcome: 'skip' | 'ok' = 'skip'
  const times: number[] = []
  const logs: string[] = []
  const reconciler = createSupervisorReconciler({
    platform: 'win32', now: () => now, readState: () => state, isPidAlive: () => false, stopMarkerExists: () => false,
    authFailedFlag: () => false, endpointRejectedFlag: () => false, isBusy: () => false,
    run: () => { times.push(now); return outcome === 'ok' ? Promise.resolve({ code: 0, stdout: 'reconcile.ok — respawned\n', stderr: '' }) : skipRun(reason)() },
    log: (e, d) => { logs.push(`${e}: ${d}`) },
  })
  const tick = async () => { reconciler.onResult('red'); await settle() }
  await tick(); now += 60_000; await tick() // 2 skips, streak 2
  reason = 'daemon_up'; now += 120_000; await tick()
  assert.equal(logs.length, 2, 'first reason once, then the changed reason')
  // green resets: next run only needs the 30 s base spacing
  reconciler.onResult('green'); now += 30_000; await tick()
  assert.equal(times[times.length - 1], now)
  // pid change resets: wait out the streak-1 gap (60 s) first, then a pid change allows a run after only 30 s
  now += 30_000; state = { ...LOST, pid: 55 }; await tick()
  assert.equal(times[times.length - 1], now, 'base spacing after a pid change')
  // respawn resets
  outcome = 'ok'; now += 300_000; await tick()
  outcome = 'skip'; now += 30_000; await tick()
  assert.equal(times[times.length - 1], now)
})

test('a wall clock stepping backwards does not block reconciliation', async () => {
  let n = 0
  const r = rig({ run: () => { n++; return skipRun()() } })
  r.reconciler.onResult('red'); await r.finish()
  r.advance(-3_600_000)
  r.reconciler.onResult('red'); await r.finish() // clamps the future stamp
  r.advance(RECONCILE_BACKOFF_CAP_MS)
  r.reconciler.onResult('red'); await r.finish()
  assert.equal(n, 2, 'the step back is clamped: the next run is not held for an hour')
})

test('a null exit code (spawn error / timeout) is refunded, logs a truncated stderr once and backs off', async () => {
  const stderr = 'boom ' + 'x'.repeat(500)
  const r = rig({ run: () => Promise.resolve({ code: null, stdout: '', stderr }) })
  for (let i = 0; i < 8; i++) { r.reconciler.onResult('red'); await r.finish(); r.advance(RECONCILE_BACKOFF_CAP_MS) }
  const lines = r.logs.filter((l) => l.startsWith('supervisor.reconcile:'))
  assert.equal(lines.length, 1)
  assert.match(lines[0], /could not run bridge-agent __reconcile: boom/)
  assert.ok(lines[0].length < 'supervisor.reconcile: could not run bridge-agent __reconcile: '.length + 201)
  assert.equal(r.logs.filter((l) => l.startsWith('supervisor.reconcile.exhausted')).length, 0)
  let m = 0
  const boom = rig({ run: () => { m++; return Promise.resolve({ code: null, stdout: '', stderr: 'boom' }) } })
  boom.reconciler.onResult('red'); await boom.finish(); boom.advance(RECONCILE_MIN_SPACING_MS)
  boom.reconciler.onResult('red')
  assert.equal(m, 1, 'null code feeds the backoff: 30 s later is too soon')
})

test('runs are spaced at least 30 s apart whatever the outcome', async () => {
  const r = rig({ run: () => Promise.resolve({ code: 0, stdout: 'reconcile.ok — respawned\n', stderr: '' }) })
  let runs = 0
  const base = r
  base.reconciler.onResult('red'); await base.finish(); runs++
  base.advance(RECONCILE_MIN_SPACING_MS - 1)
  base.reconciler.onResult('red'); await base.finish()
  base.advance(1)
  base.reconciler.onResult('red'); await base.finish()
  assert.equal(base.logs.filter((l) => l.startsWith('supervisor.reconcile:')).length, 2)
  assert.ok(runs === 1)
})
