import { createHash, randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import type { WebSocket } from 'ws'
import type { RulesContextEventMessage, RulesContextSource } from '@jerico/shared'
import { getPanelRules } from '../rules/cache.js'

/**
 * Claude fires SessionStart with `source: "compact"` after manual and
 * automatic compaction, and with `resume` / `clear` when the context is
 * replaced. Its command-hook stdout (here: curl's output of this response) is
 * added to the new context, capped at 10,000 characters — which is why the
 * server keeps the constitution under 6,000. Startup needs nothing: the same
 * rules are already in the spawn's system prompt.
 */
const REDELIVER: ReadonlySet<string> = new Set(['compact', 'resume', 'clear'])

export function sessionStartSource(body: Record<string, unknown>): RulesContextSource {
  const source = body['source']
  return source === 'compact' || source === 'resume' || source === 'clear' ? source : 'startup'
}

export function sessionStartBody(agentId: string, source: RulesContextSource): { body: string; digest: string | null; textDigest: string | null } {
  const rules = REDELIVER.has(source) ? getPanelRules(agentId) : undefined
  if (!rules) return { body: '{}', digest: null, textDigest: null }
  return {
    body: JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: rules.text } }),
    digest: rules.digest,
    textDigest: createHash('sha256').update(rules.text).digest('hex'),
  }
}

/** A socket the event can go out on: `readyState` 1 is OPEN. */
type EventSocket = Pick<WebSocket, 'readyState' | 'send'>

// Events not yet settled with the server, the latest per panel (review C3 /
// F6). Without them, a compaction with nothing cached would never be counted
// and the panel would read as fresh. An event waits here while the server
// socket is down; and when the server acknowledges events (its
// `rulesContextAckV1`), every event stays until acknowledged and goes out
// again after each reconnect, under the same id, which the server counts once
// (review R2-03). An older server never acknowledges: there an event is kept
// only until it is sent.
const pending = new Map<string, RulesContextEventMessage>()
const MAX_PENDING = 512
let acknowledged = false

/** Set from the server's registration: does it acknowledge each context event it settles? */
export function setRulesContextAcknowledgements(enabled: boolean): void {
  acknowledged = enabled
}

/** The server settled this event; a newer one for the same panel stays queued. */
export function acknowledgeRulesContextEvent(agentId: string, eventId: string): boolean {
  if (pending.get(agentId)?.eventId !== eventId) return false
  pending.delete(agentId)
  return true
}

function sendOrQueue(ws: EventSocket | null, event: RulesContextEventMessage): void {
  const open = ws !== null && ws.readyState === 1
  if (open) ws.send(JSON.stringify(event))
  if (open && !acknowledged) return
  pending.delete(event.agentId)
  pending.set(event.agentId, event)
  if (pending.size > MAX_PENDING) {
    const oldest = pending.keys().next().value
    if (oldest !== undefined) pending.delete(oldest)
  }
}

/**
 * Sends every unsettled event, for PTY instances that are still live, after
 * the daemon's resync. Returns how many went out.
 */
export function flushPendingRulesContextEvents(ws: EventSocket, isLiveInstance: (agentId: string, instanceId: number) => boolean): number {
  if (ws.readyState !== 1) return 0
  let sent = 0
  for (const [agentId, event] of [...pending]) {
    if (event.panelInstanceId === undefined || !isLiveInstance(agentId, event.panelInstanceId)) {
      pending.delete(agentId)
      continue
    }
    ws.send(JSON.stringify(event))
    if (!acknowledged) pending.delete(agentId)
    sent++
  }
  return sent
}

/** Test seam. */
export function __test_clearPendingRulesContextEvents(): void {
  pending.clear()
}

/**
 * Answers the hook, then tells the server the session started and whether the
 * rules went out with the response. "Delivered" means the response finished
 * writing — not that the model read it; the server only uses it to decide
 * whether the panel still owes a re-delivery on its next action. Startup is
 * reported too (never as a delivery): it is how the server learns that this
 * PTY instance's hook actually runs.
 */
export function respondSessionStart(
  res: ServerResponse,
  args: { agentId: string; instanceId: number; source: RulesContextSource; ws: EventSocket | null },
): void {
  const { body, digest, textDigest } = sessionStartBody(args.agentId, args.source)
  let reported = false
  const report = (delivered: boolean): void => {
    if (reported) return
    reported = true
    const event: RulesContextEventMessage = {
      type: 'rules_context_event',
      agentId: args.agentId,
      panelInstanceId: args.instanceId,
      source: args.source,
      delivered: delivered && digest !== null,
      ...(digest ? { digest } : {}),
      ...(textDigest ? { textDigest } : {}),
      eventId: randomUUID(),
    }
    sendOrQueue(args.ws, event)
    console.log('[daemon] rules.session_start', { agentId: args.agentId.slice(-8), source: args.source, delivered: event.delivered, digest: digest?.slice(0, 12) ?? null })
  }
  res.on('finish', () => report(true))
  res.on('close', () => report(false))
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(body)
}

/** Shared evidence transport, including the existing offline/ACK behavior. */
export { sendOrQueue as reportRulesContextEvent }
