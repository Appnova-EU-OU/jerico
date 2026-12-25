import { expect, test } from 'bun:test'
import { restartSupervisor, startSupervisor, stopSupervisor, type SupervisorControl } from './control.js'
import type { SupervisorState } from './state.js'

const state: SupervisorState = {
  pid: 77,
  startedAt: 1000,
  nonce: '69b1cb9a-666e-4da2-83d8-0b65465653f6',
  childPid: 78,
  desired: 'running',
  lastDecision: null,
}

function fixture(processes = new Map([[77, 1000]]), supervisorState: SupervisorState | null = state) {
  let now = 0
  const actions: string[] = []
  const control: SupervisorControl = {
    readState: () => supervisorState,
    isAlive: pid => processes.has(pid),
    creationTime: pid => processes.get(pid) ?? null,
    now: () => now,
    sleep: ms => { now += ms },
    clearMarker: () => { actions.push('clear') },
    writeMarker: (nonce, purge) => { actions.push(`mark ${nonce} purge=${purge}`) },
    markStopped: previous => { actions.push(`tombstone ${previous.nonce}`) },
  }
  const spawn = () => {
    actions.push('spawn')
    supervisorState = { ...state, pid: 99, startedAt: 1100, nonce: '5be1540c-a073-4ebc-8073-b7407279c4d9' }
    processes.set(99, 1100)
    return 99
  }
  const fallback = () => { actions.push('fallback'); return { ok: true, reason: 'stopped' } }
  return { control, actions, spawn, fallback, processes }
}

test('start reuses exact live supervisor and leaves even a matching stop marker alone', () => {
  const { control, spawn, actions } = fixture()
  expect(startSupervisor(control, spawn)).toEqual({ kind: 'existing', state })
  expect(actions).toEqual([])
})

test('a reused PID is stale and start clears the old marker before spawning', () => {
  const { control, spawn, actions } = fixture(new Map([[77, 1001]]))
  expect(startSupervisor(control, spawn)).toMatchObject({ kind: 'spawned', state: { pid: 99 } })
  expect(actions).toEqual(['clear', 'spawn'])
})

test('unreadable creation time leaves the marker untouched and does not spawn', () => {
  const { control, spawn, actions } = fixture()
  control.creationTime = () => null
  expect(startSupervisor(control, spawn)).toEqual({ kind: 'failed', reason: 'supervisor_unconfirmed' })
  expect(actions).toEqual([])
})

test('stop bounds supervisor wait, reports unconfirmed and always calls daemon fallback', () => {
  const { control, fallback, actions } = fixture()
  expect(stopSupervisor(control, fallback, true)).toEqual({ ok: false, reason: 'supervisor_unconfirmed' })
  expect(control.now()).toBe(18_000)
  expect(actions).toEqual([`mark ${state.nonce} purge=true`, 'fallback'])
})

test('stop is confirmed when the daemon fallback kill makes a hung supervisor exit', () => {
  const { control, actions, processes } = fixture()
  const fallback = () => { actions.push('fallback'); processes.delete(state.pid); return { ok: true, reason: 'stopped' } }
  expect(stopSupervisor(control, fallback)).toEqual({ ok: true, reason: 'stopped' })
  expect(actions).toEqual([`mark ${state.nonce} purge=false`, 'fallback'])
  expect(control.now()).toBe(15_000)
})

test('stop stays unconfirmed when the supervisor survives a successful fallback', () => {
  const { control, fallback } = fixture()
  expect(stopSupervisor(control, fallback)).toEqual({ ok: false, reason: 'supervisor_unconfirmed' })
  expect(control.now()).toBe(15_000 + 3_000)
})

test('restart waits for the supervisor and runs daemon fallback before starting', () => {
  const { control, actions, spawn, fallback, processes } = fixture()
  const sleep = control.sleep
  control.sleep = ms => { sleep(ms); processes.delete(state.pid) }
  expect(restartSupervisor(() => stopSupervisor(control, fallback), () => {
    const result = startSupervisor(control, spawn)
    return { ok: result.kind !== 'failed', reason: result.kind }
  })).toEqual({ ok: true, reason: 'spawned' })
  expect(actions).toEqual([`mark ${state.nonce} purge=false`, 'fallback', 'clear', 'spawn'])
})

test('restart skips start after any unconfirmed stop', () => {
  const { control, actions, fallback } = fixture()
  expect(restartSupervisor(() => stopSupervisor(control, fallback), () => {
    actions.push('start')
    return { ok: true, reason: 'spawned' }
  })).toEqual({ ok: false, reason: 'supervisor_unconfirmed' })
  expect(actions).toEqual([`mark ${state.nonce} purge=false`, 'fallback'])
})

// PR #773 round 2 A5: the CIM creation-time probe needs far more than the 200 ms poll interval.
test('the final PID-reuse probe is given a dedicated 2000 ms timeout, not the poll interval', () => {
  const { control, fallback } = fixture()
  const timeouts: Array<number | undefined> = []
  const inner = control.creationTime
  control.creationTime = (pid, timeoutMs) => { timeouts.push(timeoutMs); return inner(pid, timeoutMs) }
  stopSupervisor(control, fallback)
  const probes = timeouts.filter((value) => value !== undefined)
  expect(probes.length).toBeGreaterThan(0)
  expect(probes.every((value) => value === 2000)).toBe(true)
})

// Stop with no live supervisor must still record the intent, or the reconciler would restart what the user just stopped.
test('stop with a dead supervisor writes the tombstone once, before the daemon fallback', () => {
  const { control, fallback, actions } = fixture(new Map())
  expect(stopSupervisor(control, fallback)).toEqual({ ok: true, reason: 'stopped' })
  expect(actions).toEqual([`tombstone ${state.nonce}`, 'fallback'])
})

test('stop with a recycled supervisor pid also writes the tombstone', () => {
  const { control, fallback, actions } = fixture(new Map([[77, 1001]]))
  expect(stopSupervisor(control, fallback).ok).toBe(true)
  expect(actions).toEqual([`tombstone ${state.nonce}`, 'fallback'])
})

test('no state file means nothing to tombstone', () => {
  const { control, fallback, actions } = fixture(new Map(), null)
  expect(stopSupervisor(control, fallback).ok).toBe(true)
  expect(actions).toEqual(['fallback'])
})

test('a supervisor verdict that already explains the stop is preserved, not overwritten', () => {
  for (const lastDecision of [
    { kind: 'stop', reason: 'config_error' }, { kind: 'give_up', reason: 'crash_loop' }, { kind: 'give_up', reason: 'transient_exhausted' },
  ] as const) {
    const { control, fallback, actions } = fixture(new Map(), { ...state, childPid: null, lastDecision })
    expect(stopSupervisor(control, fallback).ok).toBe(true)
    expect(actions).toEqual(['fallback'])
  }
  const stopping = fixture(new Map(), { ...state, desired: 'stopping' })
  stopSupervisor(stopping.control, stopping.fallback)
  expect(stopping.actions).toEqual(['fallback'])
})

test('a live supervisor keeps the current exact call sequence (no tombstone)', () => {
  const { control, fallback, actions, processes } = fixture()
  control.sleep = () => { processes.delete(77) }
  expect(stopSupervisor(control, fallback, true).ok).toBe(true)
  expect(actions).toEqual([`mark ${state.nonce} purge=true`, 'fallback'])
})

test('a tombstone I/O failure still runs the fallback but reports stop_state_unwritable (the daemon IS stopped)', () => {
  const { control, fallback, actions } = fixture(new Map())
  control.markStopped = () => { throw new Error('disk full') }
  expect(stopSupervisor(control, fallback)).toEqual({ ok: false, reason: 'stop_state_unwritable' })
  expect(actions).toEqual([`mark ${state.nonce} purge=false`, 'fallback'])
})

test('an unwritable tombstone also writes the stop marker so the reconciler cannot resurrect the supervisor', () => {
  const { control, fallback, actions } = fixture(new Map())
  control.markStopped = () => { throw new Error('disk full') }
  expect(stopSupervisor(control, fallback)).toEqual({ ok: false, reason: 'stop_state_unwritable' })
  expect(actions).toEqual([`mark ${state.nonce} purge=false`, 'fallback'])
})

test('tombstone and marker both unwritable still reports stop_state_unwritable and runs the fallback', () => {
  const { control, fallback, actions } = fixture(new Map())
  control.markStopped = () => { throw new Error('disk full') }
  control.writeMarker = () => { throw new Error('read-only') }
  expect(stopSupervisor(control, fallback)).toEqual({ ok: false, reason: 'stop_state_unwritable' })
  expect(actions).toEqual(['fallback'])
})

test('a failed daemon fallback keeps its own reason when the tombstone is also unwritable', () => {
  const { control } = fixture(new Map())
  control.markStopped = () => { throw new Error('disk full') }
  expect(stopSupervisor(control, () => ({ ok: false, reason: 'daemon_unreachable' }))).toEqual({ ok: false, reason: 'daemon_unreachable' })
})

test('start after a tombstone spawns a fresh supervisor that overwrites it', () => {
  const tombstone = { ...state, desired: 'stopping' as const, childPid: null, lastDecision: { kind: 'stop' as const, reason: 'requested' } }
  const { control, spawn, actions } = fixture(new Map(), tombstone)
  expect(startSupervisor(control, spawn)).toMatchObject({ kind: 'spawned', state: { pid: 99 } })
  expect(actions).toEqual(['clear', 'spawn'])
})

test('a state file with no lastDecision (truncated or hand-edited) is treated as a restartable state, not a crash', () => {
  const broken = { ...state } as Partial<SupervisorState>
  delete broken.lastDecision
  const { control, fallback, actions } = fixture(new Map(), broken as SupervisorState)
  expect(stopSupervisor(control, fallback)).toEqual({ ok: true, reason: 'stopped' })
  expect(actions).toEqual([`tombstone ${state.nonce}`, 'fallback'])
})
