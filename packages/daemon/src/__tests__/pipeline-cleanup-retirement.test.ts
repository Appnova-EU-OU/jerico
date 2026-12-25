import { expect, test } from 'bun:test'
import { CleanupRetirements } from '../pty/cleanup-retirements.js'
import { PtyManager } from '../pty/manager.js'
import type { SpawnAttemptId } from '../shared/types.js'

const attempt = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' as SpawnAttemptId
const agentId = `pipeline-${attempt}`

for (const action of ['cancel', 'kill'] as const) {
  test(`pipeline process group remains in cleanup roster after ${action} until absent`, () => {
    const manager = new PtyManager()
    let alive = true
    const internals = manager as any
    internals.cleanupRetirements = new CleanupRetirements(() => alive)
    internals.unregisterSessionId = () => undefined
    internals.handles.set(agentId, {
      agentId, spawnAttemptId: attempt, agentKey: 'sh', pid: 12345,
      process: { pid: 12345, kill: () => undefined }, killed: false, instanceId: 1,
      spawnEnv: {}, reissueTimer: null, onExit: () => undefined,
    })
    const originalKill = process.kill
    const originalSetTimeout = globalThis.setTimeout
    process.kill = (() => true) as typeof process.kill
    // Prevent kill's delayed escalation from signalling a synthetic PID after the test.
    globalThis.setTimeout = (() => ({ unref() {} })) as unknown as typeof setTimeout
    try {
      expect(manager.getScheduledCleanupRoster()).toEqual([{ agentId }])
      if (action === 'cancel') expect(manager.cancelSpawnAttempt(agentId, attempt, false)).toBe('killed')
      else manager.kill(agentId, true)
      expect(manager.getScheduledCleanupRoster()).toEqual([{ agentId }])
      alive = false
      expect(manager.getScheduledCleanupRoster()).toEqual([])
    } finally {
      process.kill = originalKill
      globalThis.setTimeout = originalSetTimeout
    }
  })
}
