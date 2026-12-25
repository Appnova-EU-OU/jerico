import { randomUUID } from 'node:crypto'
import { CODEX_HOOK_UNTRUSTED } from './codex-hook-trust.js'
import { reportRulesContextEvent } from './session-start-rules.js'

type Socket = Parameters<typeof reportRulesContextEvent>[0]
const waiting = new Map<string, {
  instanceId: number; timer?: ReturnType<typeof setTimeout>; failed: boolean; tail: string;
  submitted: boolean; observed: boolean; timeoutMs: number; socket: () => Socket;
}>()

export function forgetCodexHookLiveness(agentId: string): void {
  const item = waiting.get(agentId)
  if (item) clearTimeout(item.timer)
  waiting.delete(agentId)
}

/** Register output observation at spawn; an idle TUI has not run SessionStart. */
export function expectCodexHook(agentId: string, instanceId: number, socket: () => Socket, timeoutMs = 15_000): void {
  forgetCodexHookLiveness(agentId)
  waiting.set(agentId, { instanceId, failed: false, tail: '', submitted: false, observed: false, timeoutMs, socket })
}

/** Called after the first successful PTY submit write, never when queued. */
export function noteCodexTurnSubmitted(agentId: string, instanceId: number): void {
  const item = waiting.get(agentId)
  if (!item || item.instanceId !== instanceId || item.submitted || item.observed || item.failed) return
  item.submitted = true
  item.timer = setTimeout(() => {
    if (waiting.get(agentId) !== item || item.observed || item.failed) return
    // Silence is diagnostic, not positive evidence that argv delivery failed.
    console.warn('[daemon] codex.hook.not_observed', { agentId: agentId.slice(-8), instanceId })
  }, item.timeoutMs)
  item.timer.unref?.()
}

export function noteCodexHookObserved(agentId: string, instanceId: number): void {
  const item = waiting.get(agentId)
  if (!item || item.instanceId !== instanceId) return
  clearTimeout(item.timer)
  item.observed = true
}

function failCodexHook(agentId: string, instanceId: number, ws: Socket, reason: string): void {
  const item = waiting.get(agentId)
  if (!item || item.instanceId !== instanceId || item.failed) return
  clearTimeout(item.timer)
  item.failed = true
  console.warn('[daemon] codex.hook.unavailable', { agentId: agentId.slice(-8), instanceId, reason, delivery: 'unknown' })
  reportRulesContextEvent(ws, {
    type: 'rules_context_event', agentId, panelInstanceId: instanceId, source: 'startup', delivered: false,
    evidence: 'hook', hookObserved: false, hookUnavailable: true, eventId: randomUUID(),
  })
}

export function noteCodexHookOutput(agentId: string, instanceId: number, data: string, ws: Socket): void {
  const item = waiting.get(agentId)
  // Authenticated SessionStart proves startup; later model prose is not a trust modal.
  if (!item || item.instanceId !== instanceId || item.observed) return
  item.tail = (item.tail + data).slice(-2048).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
  if (CODEX_HOOK_UNTRUSTED.test(item.tail)) {
    failCodexHook(agentId, instanceId, ws, 'untrusted')
  }
}
