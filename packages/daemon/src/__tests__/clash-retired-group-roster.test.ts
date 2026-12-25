// FIX11 T7 — a retired process group that survives its logical exit stays in the cleanup roster for scheduler-owned
// (`sched-`) ids (and pipeline-owned ids). The child below is spawned by this test, in its own process group, ignoring SIGTERM; nothing else is signalled.
// The ids the server now gives every clash AI attempt are `sched-<uuid>`, which is what makes the journal reconciler's
// "fresh roster proves absence" check mean something; the old `clash-<occurrence>` / `mcp-*` ids fall outside it.
import { afterEach, expect, test } from 'bun:test'
import { spawn, type ChildProcess } from 'node:child_process'
import { PtyManager } from '../pty/manager.js'

const children: ChildProcess[] = []
afterEach(() => { for (const child of children.splice(0)) { try { process.kill(-child.pid!, 'SIGKILL') } catch { /* gone */ } } })

async function isolatedGroup(): Promise<ChildProcess> {
  const child = spawn('/bin/sh', ['-c', 'trap "" TERM HUP INT; while :; do sleep 1; done'], { detached: true, stdio: 'ignore' })
  children.push(child)
  await new Promise(resolve => setTimeout(resolve, 300)) // the trap must be installed before anything signals the group
  return child
}

function inject(manager: PtyManager, agentId: string, pid: number): void {
  const handle = { agentId, spawnAttemptId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', agentKey: 'codex', process: { pid, kill: () => undefined }, pid, killed: false, instanceId: 1, spawnEnv: {}, dutyInput: {}, reissueTimer: null, onExit: () => undefined }
  ;(manager as unknown as { handles: Map<string, unknown> }).handles.set(agentId, handle)
}

test('a killed sched- panel whose process group survives stays in the roster until the group is absent', async () => {
  const manager = new PtyManager()
  const child = await isolatedGroup()
  const agentId = 'sched-7c1f1d2e-5b0a-4b1f-9e4c-0d6f2a1b3c4d'
  inject(manager, agentId, child.pid!)
  manager.kill(agentId, true)
  await new Promise(resolve => setTimeout(resolve, 300))
  // The handle is gone and the group ignored SIGTERM: only the retirement ledger keeps the id present.
  expect(manager.getScheduledCleanupRoster()).toEqual([{ agentId }])
  process.kill(-child.pid!, 'SIGKILL')
  await new Promise(resolve => setTimeout(resolve, 300))
  expect(manager.getScheduledCleanupRoster()).toEqual([])
})

test('the same survivor under a non-scheduler id (the old clash-/mcp- shape) vanishes from the roster at once — the gap the sched- ids close', async () => {
  const manager = new PtyManager()
  const child = await isolatedGroup()
  const agentId = 'clash-7c1f1d2e-5b0a-4b1f-9e4c-0d6f2a1b3c4d'
  inject(manager, agentId, child.pid!)
  manager.kill(agentId, true)
  await new Promise(resolve => setTimeout(resolve, 300))
  expect(manager.getScheduledCleanupRoster()).toEqual([])
  expect(() => process.kill(-child.pid!, 0)).not.toThrow() // still alive: the roster would have lied
})
