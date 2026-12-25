import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SpawnAttemptId } from '../shared/types.js'

class FakePty extends EventEmitter {
  constructor(public pid: number) { super() }
  killed = false
  write() {} resize() {} destroy() {} kill() { this.killed = true }
  onData(handler: (data: string) => void) { this.on('data', handler) }
  onExit(handler: (event: { exitCode: number; signal: number | null }) => void) { this.on('exit', handler) }
}
const processes: FakePty[] = []
let failFork = false
const realNodePty = { ...require('node-pty') }
mock.module('node-pty', () => ({ ...realNodePty, spawn: mock(() => {
  if (failFork) throw new Error('mock fork failure')
  const proc = new FakePty(2_000_000_000 + processes.length); processes.push(proc); return proc
}) }))
const { PtyManager } = await import('../pty/manager.js')
type Reservation = import('../pty/manager.js').PtyGenerationReservation
const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' as SpawnAttemptId
const b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' as SpawnAttemptId
const c = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' as SpawnAttemptId
const oldHome = process.env.HOME; const oldKill = process.kill; let home = ''
beforeEach(() => { processes.length = 0; failFork = false; home = mkdtempSync(join(tmpdir(), 'duty-reserve-')); process.env.HOME = home; process.kill = mock(() => true) as typeof process.kill })
afterEach(() => { process.kill = oldKill; if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome; rmSync(home, { recursive: true, force: true }) })
afterAll(() => { mock.module('node-pty', () => ({ ...realNodePty })) })
const start = (manager: InstanceType<typeof PtyManager>, agent: string, attempt: SpawnAttemptId, reservation?: Reservation) => manager.spawn(agent, 'claude', '/fake/claude', [], 80, 24, () => {}, () => {}, undefined, attempt, reservation)

describe('actual PTY generation reservation', () => {
  test('uses the actual allocator, binds an opaque token, and preserves unreserved behavior', () => {
    const manager = new PtyManager(); const other = new PtyManager(); const reservation = manager.reserveGeneration('agent', a)!
    expect(reservation.instanceId).toBe(1); expect(Object.isFrozen(reservation)).toBe(true); expect(manager.isGenerationPending(reservation)).toBe(true); expect(manager.isGenerationLive(reservation)).toBe(false); expect(manager.getScheduledCleanupRoster()).toContainEqual({ agentId: 'agent' })
    const clone = { ...reservation }; expect(manager.isGenerationPending(clone)).toBe(false); expect(start(manager, 'agent', a, clone)).toBe(false)
    expect(start(other, 'agent', a, reservation)).toBe(false); expect(start(manager, 'other', a, reservation)).toBe(false); expect(start(manager, 'agent', b, reservation)).toBe(false)
    expect(manager.isGenerationPending(reservation)).toBe(true); expect(start(manager, 'agent', a, reservation)).toBe(true); expect(manager.getPanelInstanceId('agent')).toBe(reservation.instanceId)
    expect(manager.isGenerationPending(reservation)).toBe(false); expect(manager.isGenerationLive(reservation)).toBe(true); expect(manager.reserveGeneration('agent', a)).toBeNull(); expect(manager.isGenerationLive(clone)).toBe(false); expect(start(manager, 'agent', a, reservation)).toBe(false)
    expect(start(manager, 'legacy', b)).toBe(true); expect(manager.getPanelInstanceId('legacy')).toBe(2)
  })
  test('release and cancellation clear only exact pending reservations and never reuse allocated IDs', () => {
    const manager = new PtyManager({ generationReservationLimit: 2 }); const one = manager.reserveGeneration('one', a)!; const two = manager.reserveGeneration('two', b)!
    expect(manager.reserveGeneration('three', c)).toBeNull(); expect(manager.releaseGeneration({ ...one })).toBe(false); expect(manager.cancelSpawnAttempt('one', b)).toBe('prevented'); expect(manager.isGenerationPending(one)).toBe(true)
    expect(manager.cancelSpawnAttempt('one', a)).toBe('prevented'); expect(manager.isGenerationPending(one)).toBe(false); expect(start(manager, 'one', a, one)).toBe(false)
    expect(manager.releaseGeneration(two)).toBe(true); expect(manager.releaseGeneration(two)).toBe(false); expect(start(manager, 'two', b, two)).toBe(false)
    const next = manager.reserveGeneration('three', c)!; expect(next.instanceId).toBeGreaterThan(two.instanceId); expect(manager.reserveGeneration('one', a)).toBeNull(); manager.killAll(); expect(manager.isGenerationPending(next)).toBe(false)
  })
  test('the final synchronous cancellation fence rejects a consumed reservation before fork', () => {
    const manager = new PtyManager(); const reservation = manager.reserveGeneration('agent', a)!; const original = manager.isSpawnAttemptCancelled.bind(manager); let checks = 0
    manager.isSpawnAttemptCancelled = (agentId, attempt) => ++checks >= 3 || original(agentId, attempt)
    expect(start(manager, 'agent', a, reservation)).toBe(false); expect(processes).toHaveLength(0); expect(manager.isGenerationPending(reservation)).toBe(false); expect(manager.getPanelInstanceId('agent')).toBeUndefined(); expect(manager.getPanelEventToken('agent', reservation.instanceId)).toBeUndefined()
  })
  test('failed reserved fork leaves the old process live and consumes the reservation', () => {
    const manager = new PtyManager(); expect(start(manager, 'agent', a)).toBe(true); const oldId = manager.getPanelInstanceId('agent'); const replacement = manager.reserveGeneration('agent', b)!
    expect(manager.getPanelInstanceId('agent')).toBe(oldId); expect(manager.isGenerationPending(replacement)).toBe(true); failFork = true
    expect(start(manager, 'agent', b, replacement)).toBe(false); expect(manager.getPanelInstanceId('agent')).toBe(oldId); expect(manager.getSpawnAttemptId('agent')).toBe(a); expect(manager.isGenerationPending(replacement)).toBe(false)
    failFork = false; expect(start(manager, 'agent', b, replacement)).toBe(false); const fresh = manager.reserveGeneration('agent', b)!; expect(fresh.instanceId).toBeGreaterThan(replacement.instanceId)
    expect(start(manager, 'agent', b, fresh)).toBe(true); expect(manager.getPanelInstanceId('agent')).toBe(fresh.instanceId); expect(manager.isGenerationLive(fresh)).toBe(true)
  })
  test('a synchronous old-handle exit callback cannot publish a cancelled reserved child', () => {
    const manager = new PtyManager()
    expect(manager.spawn('agent', 'claude', '/fake/claude', [], 80, 24, () => {}, () => { manager.cancelSpawnAttempt('agent', b) }, undefined, a)).toBe(true)
    const next = manager.reserveGeneration('agent', b)!
    expect(start(manager, 'agent', b, next)).toBe(false); expect(processes.at(-1)!.killed).toBe(true)
    expect(manager.getPanelInstanceId('agent')).toBeUndefined(); expect(manager.isGenerationPending(next)).toBe(false); expect(manager.isGenerationLive(next)).toBe(false)
  })
  test('a competing replacement or retirement invalidates a stale reservation without clobbering the replacement', () => {
    const manager = new PtyManager(); expect(start(manager, 'agent', a)).toBe(true); const pending = manager.reserveGeneration('agent', b)!
    expect(start(manager, 'agent', c)).toBe(true); const current = manager.getPanelInstanceId('agent'); expect(manager.isGenerationPending(pending)).toBe(false); expect(start(manager, 'agent', b, pending)).toBe(false); expect(manager.getPanelInstanceId('agent')).toBe(current)
    const pending2 = manager.reserveGeneration('agent', b)!; processes.at(-1)!.emit('exit', { exitCode: 0, signal: null }); expect(manager.isGenerationPending(pending2)).toBe(false); expect(start(manager, 'agent', b, pending2)).toBe(false)
  })
})
