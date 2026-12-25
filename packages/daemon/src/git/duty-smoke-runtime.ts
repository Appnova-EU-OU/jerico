import { parseSmokeCommand } from '@jerico/shared/duty-smoke-protocol'
import { mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { handleSmokeCommand, smokeTerminalEvent, smokeFailureStatus } from './duty-smoke-control.js'
import { SmokeJournal } from './duty-smoke-journal.js'
import { SmokeJobManager } from './duty-smoke-job.js'
import { runSmokeJob, type SmokeRunnerDependencies } from './duty-smoke-run-job.js'

/** Construct once per daemon process, not once per websocket connection. */
export async function createSmokeRuntime(root: string, dependencies: SmokeRunnerDependencies): Promise<{ handle: (message: unknown, daemonId: string, send: (value: unknown) => void) => void }> {
  if (dependencies.backend.scope !== 'host_process_group' || !/^[a-f0-9]{64}$/.test(dependencies.executorDigest)) throw new Error('smoke_executor_unavailable')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const rootReal = await realpath(root), journal = new SmokeJournal(join(rootReal,'smoke-journal')), manager = new SmokeJobManager(journal)
  await manager.recoverOwned(handle => dependencies.backend.recover(handle))
  return { handle(message, daemonId, send) {
    void (async () => {
      const command = parseSmokeCommand(message)
      // Operators retry status/cancel to recover interrupted ownership. Never
      // recover an active job or accept a command for a different binding.
      const current = command ? manager.status(command.executionId) : null
      if (command && command.binding.daemonId === daemonId && command.action !== 'start' && current?.bindingDigest === command.bindingDigest && current.state === 'uncertain') {
        try { await manager.recoverOwned(id => dependencies.backend.recover(id)) } catch { /* report the durable non-success state below */ }
      }
      const reply = handleSmokeCommand(message,daemonId,manager,(command,signal) => runSmokeJob(command,signal,rootReal,manager,dependencies))
      if (!reply) return
      send(reply)
      const replay = () => { const event = smokeTerminalEvent(manager,reply.executionId,reply.bindingDigest); if (event) send(event) }
      if (reply.state === 'succeeded') replay()
      else if (reply.action === 'start' && reply.accepted) void manager.wait(reply.executionId).then(() => {
        const current = manager.status(reply.executionId)
        if (!current || current.bindingDigest !== reply.bindingDigest) return
        send({ ...reply, action:'status', state:current.state, ...smokeFailureStatus(manager,reply.executionId) })
        replay()
      }).catch(() => undefined)
    })().catch(() => undefined)
  } }
}
