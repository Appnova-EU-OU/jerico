// PR #773 follow-up item 1: reconcile a lost Windows supervisor only when the daemon is DOWN and the supervisor is provably absent.
import { expect, test } from 'bun:test'
import { reconcileSupervisor, runReconcile, type ReconcileFacts } from './reconcile.js'
import type { SupervisorState } from './state.js'

const NONCE = '69b1cb9a-666e-4da2-83d8-0b65465653f6'
const state = (over: Partial<SupervisorState> = {}): SupervisorState => ({
  pid: 77, startedAt: 1000, nonce: NONCE, childPid: null, desired: 'running', lastDecision: null, ...over,
})
const facts = (over: Partial<ReconcileFacts> = {}): ReconcileFacts => ({
  state: state(), supervisor: 'absent', stopMarker: false, authFailedFlag: false, endpointRejectedFlag: false, daemon: 'down', ...over,
})

test('a lost supervisor with a down daemon is respawned', () => {
  expect(reconcileSupervisor(facts())).toEqual({ act: 'respawn', why: 'supervisor_lost' })
  expect(reconcileSupervisor(facts({ state: state({ lastDecision: { kind: 'restart', delayMs: 1000 } }) }))).toEqual({ act: 'respawn', why: 'supervisor_lost' })
  // A crashed supervisor can leave a child pid behind in its last persisted state.
  expect(reconcileSupervisor(facts({ state: state({ childPid: 4242 }) }))).toEqual({ act: 'respawn', why: 'supervisor_lost' })
})

test('every other combination skips, with the reason that blocked it', () => {
  const cases: Array<[Partial<ReconcileFacts>, string]> = [
    [{ state: null }, 'no_state'],
    [{ supervisor: 'live' }, 'supervisor_live'],
    [{ supervisor: 'unconfirmed' }, 'unconfirmed'],
    [{ daemon: 'up' }, 'daemon_up'],
    [{ authFailedFlag: true }, 'auth_failed'],
    [{ endpointRejectedFlag: true }, 'endpoint_rejected'],
    [{ stopMarker: true }, 'stopping'],
    [{ state: state({ desired: 'stopping' }) }, 'stopping'],
    [{ state: state({ lastDecision: { kind: 'stop', reason: 'requested' } }) }, 'terminal_decision'],
    [{ state: state({ lastDecision: { kind: 'stop', reason: 'config_error' } }) }, 'terminal_decision'],
    [{ state: state({ lastDecision: { kind: 'give_up', reason: 'crash_loop' } }) }, 'terminal_decision'],
    [{ state: state({ lastDecision: { kind: 'give_up', reason: 'transient_exhausted' } }) }, 'terminal_decision'],
  ]
  for (const [over, why] of cases) expect(reconcileSupervisor(facts(over))).toEqual({ act: 'skip', why })
})

test('the stop marker beats every other fact, and a persisted verdict is never overridden', () => {
  expect(reconcileSupervisor(facts({ stopMarker: true, authFailedFlag: true, endpointRejectedFlag: true, daemon: 'up', supervisor: 'unconfirmed' }))).toEqual({ act: 'skip', why: 'stopping' })
  for (const supervisor of ['absent', 'unconfirmed', 'live'] as const)
    for (const daemon of ['up', 'down'] as const) {
      const verdict = reconcileSupervisor(facts({ supervisor, daemon, state: state({ lastDecision: { kind: 'give_up', reason: 'crash_loop' } }) }))
      expect(verdict.act).toBe('skip')
    }
})

test('exhaustive table: respawn happens for exactly one combination of the decisive facts', () => {
  let respawns = 0
  for (const stateKind of [null, 'running', 'stopping'] as const)
    for (const decision of [null, 'restart', 'stop', 'give_up'] as const)
      for (const supervisor of ['live', 'absent', 'unconfirmed'] as const)
        for (const stopMarker of [false, true])
          for (const authFailedFlag of [false, true])
            for (const endpointRejectedFlag of [false, true])
              for (const daemon of ['up', 'down'] as const) {
                const lastDecision = decision === null ? null : decision === 'restart' ? { kind: 'restart' as const, delayMs: 1 } : { kind: decision, reason: 'x' }
                const f = facts({ state: stateKind === null ? null : state({ desired: stateKind, lastDecision }), supervisor, stopMarker, authFailedFlag, endpointRejectedFlag, daemon })
                if (reconcileSupervisor(f).act === 'respawn') {
                  respawns++
                  expect(f.state?.desired).toBe('running')
                  expect(supervisor).toBe('absent')
                  expect(daemon).toBe('down')
                  expect(stopMarker || authFailedFlag || endpointRejectedFlag).toBe(false)
                  expect(decision === null || decision === 'restart').toBe(true)
                }
              }
  // desired=running × decision∈{null,restart} × supervisor=absent × no flags × daemon=down
  expect(respawns).toBe(2)
})

function harness(over: { facts?: ReconcileFacts; gate?: boolean; start?: () => { kind: string; reason?: string } } = {}) {
  const log: string[] = []
  let started = 0
  const deps = {
    gate: <T,>(run: (owner: string) => T): T | undefined => (over.gate === false ? undefined : run('owner')),
    facts: () => over.facts ?? facts(),
    start: (owner: string) => { started++; expect(owner).toBe('owner'); return (over.start ?? (() => ({ kind: 'spawned' })))() as never },
    log: (event: string, data?: Record<string, unknown>) => { log.push(`${event}${data ? ' ' + JSON.stringify(data) : ''}`) },
  }
  return { deps, log, started: () => started }
}

test('runReconcile starts exactly one supervisor under the gate on a respawn verdict', () => {
  const h = harness()
  expect(runReconcile(h.deps)).toEqual({ outcome: 'respawned', why: 'supervisor_lost' })
  expect(h.started()).toBe(1)
  expect(h.log[0]).toContain('lifecycle.reconcile.respawn')
})

test('runReconcile never starts anything on a skip verdict', () => {
  const h = harness({ facts: facts({ stopMarker: true }) })
  expect(runReconcile(h.deps)).toEqual({ outcome: 'skipped', why: 'stopping' })
  expect(h.started()).toBe(0)
})

test('a supervisor that appeared meanwhile, a legacy daemon, or a failed start are reported, never retried', () => {
  expect(runReconcile(harness({ start: () => ({ kind: 'existing' }) }).deps)).toEqual({ outcome: 'skipped', why: 'supervisor_live' })
  expect(runReconcile(harness({ start: () => ({ kind: 'legacy' }) }).deps)).toEqual({ outcome: 'skipped', why: 'daemon_up' })
  expect(runReconcile(harness({ start: () => ({ kind: 'failed', reason: 'spawn_failed: x' }) }).deps)).toEqual({ outcome: 'failed', why: 'spawn_failed: x' })
})

test('a gate that cannot be taken is a skip, and a throwing probe is a failure the caller can retry', () => {
  expect(runReconcile(harness({ gate: false }).deps)).toEqual({ outcome: 'skipped', why: 'gate_timeout' })
  const h = harness()
  h.deps.facts = () => { throw new Error('io') }
  expect(runReconcile(h.deps)).toEqual({ outcome: 'failed', why: 'io_error' })
})

test('the stop tombstone round-trips through the state reader and makes the reconciler skip', async () => {
  const { mkdtempSync, rmSync, readFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const { readSupervisorState, writeStopTombstone } = await import('./state.js')
  const dir = mkdtempSync(path.join(tmpdir(), 'tombstone-'))
  try {
    const file = path.join(dir, 'supervisor.json')
    writeStopTombstone(file, state({ childPid: 4242, lastDecision: { kind: 'restart', delayMs: 1000 } }))
    const written = readSupervisorState(file)!
    expect(written).toMatchObject({ pid: 77, startedAt: 1000, nonce: NONCE, childPid: null, desired: 'stopping', lastDecision: { kind: 'stop', reason: 'requested' } })
    expect(readFileSync(file, 'utf8').endsWith('\n')).toBe(true)
    expect(reconcileSupervisor(facts({ state: written }))).toEqual({ act: 'skip', why: 'stopping' })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// PR #773 round 5 item 4: a truncated/hand-edited supervisor.json must not crash the facts or the stop path.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readSupervisorState } from './state.js'

test('readSupervisorState normalises a missing or non-object lastDecision to null, so reconcile skips nothing wrongly and never throws', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sup-state-'))
  try {
    const base = { pid: 77, startedAt: 1000, nonce: NONCE, childPid: null, desired: 'running' }
    for (const lastDecision of [undefined, 'restart', 5, [], { reason: 'x' }]) {
      const file = path.join(dir, 'supervisor.json')
      writeFileSync(file, JSON.stringify({ ...base, lastDecision }))
      const read = readSupervisorState(file)
      expect(read?.lastDecision).toBeNull()
      expect(reconcileSupervisor(facts({ state: read })).act).toBe('respawn')
    }
    writeFileSync(path.join(dir, 'supervisor.json'), JSON.stringify({ ...base, lastDecision: { kind: 'restart', delayMs: 1 } }))
    expect(readSupervisorState(path.join(dir, 'supervisor.json'))?.lastDecision).toEqual({ kind: 'restart', delayMs: 1 })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
