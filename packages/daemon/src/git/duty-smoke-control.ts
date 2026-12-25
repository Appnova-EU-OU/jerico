import { parseSmokeCommand, parseSmokeFailure, type SmokeFailureDiagnostic, type DutySmokeCommand } from '@jerico/shared/duty-smoke-protocol'
import { SmokeJobManager } from './duty-smoke-job.js'

type StartCommand = Extract<DutySmokeCommand, { action: 'start' }>
type Run = (command: StartCommand, signal: AbortSignal) => Promise<{ ok: boolean; cleanupVerified: boolean; receipt: unknown }>
export interface SmokeControlReply { type: 'duty_smoke_result'; version: 1; requestId: string; executionId: string; action: DutySmokeCommand['action']; bindingDigest: string; accepted: boolean; state: string; failure?: SmokeFailureDiagnostic }
/** This entry point is only for authenticated server WS commands. The caller
 * must supply a trusted executor that resolves and revalidates the registered
 * worktree and BASE assets; no panel data may construct it. */
export function handleSmokeCommand(value: unknown, currentDaemonId: string, manager: SmokeJobManager, run: Run): SmokeControlReply | null {
  const command = parseSmokeCommand(value)
  if (!command || command.binding.daemonId !== currentDaemonId) return null
  try {
    let state: string, accepted = true
    if (command.action === 'start') {
      state = manager.start(command.executionId, command.bindingDigest, signal => run(command, signal)).entry.state
    } else {
      const entry = manager.status(command.executionId)
      if (!entry) {
        manager.notStarted(command.executionId, command.bindingDigest)
        state = 'not_started'
        accepted = true
      } else {
        if (entry.bindingDigest !== command.bindingDigest) return null
        state = entry.state
        if (command.action === 'cancel') accepted = ['succeeded','failed','cancelled'].includes(entry.state) || manager.cancel(command.executionId, command.bindingDigest)
      }
    }
    return { type: 'duty_smoke_result', version: 1, requestId: command.requestId, executionId: command.executionId, action: command.action, bindingDigest: command.bindingDigest, accepted, state, ...smokeFailureStatus(manager, command.executionId) }
  } catch { return null }
}
/** A reconnect may replay exactly the durable success receipt. */
export function smokeTerminalEvent(manager: SmokeJobManager, executionId: string, bindingDigest: string): { type:'duty_smoke_terminal'; receipt:unknown } | null {
  const entry = manager.status(executionId)
  if (!entry || entry.bindingDigest !== bindingDigest || entry.state !== 'succeeded' || !entry.receipt || typeof entry.receipt !== 'object' || Array.isArray(entry.receipt)) return null
  return { type:'duty_smoke_terminal',receipt:entry.receipt }
}

export function smokeFailureStatus(manager: SmokeJobManager, id: string): { failure?: SmokeFailureDiagnostic } {
  const entry = manager.status(id)
  if (!entry || !['failed','cancelled','uncertain'].includes(entry.state)) return {}
  const failure = parseSmokeFailure((entry.receipt as { failure?: unknown } | undefined)?.failure)
  return failure ? { failure } : {}
}
