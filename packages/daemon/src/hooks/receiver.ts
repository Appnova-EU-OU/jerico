import { noteCodexHookObserved } from './codex-hook-liveness.js'
import { isRulesProvider, RULES_PROVIDERS, respondProviderRules } from './provider-rules.js'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { PtyManager } from '../pty/manager.js'
import type { ServerMessage } from '../shared/types.js'
import {
  HOOK_PROTOCOL_VERSION,
  HOOK_PROTOCOL,
  HEADER_TOKEN,
  HEADER_HOOK_SOURCE,
  HEADER_HOOK_PID,
  HEADER_PROTOCOL,
  HEADER_PROTOCOL_VERSION,
  HEADER_AGENT_ID,
  HEADER_INSTANCE_ID,
  HEADER_EVENT_NAME,
  PROVIDER_EVENT_FIELD,
  PROVIDER_EVENT_TURN_ENDED,
  PROVIDER_EVENT_TURN_FAILED,
  PROVIDER_SESSION_FIELD,
  PROVIDER_CONVERSATION_FIELD,
  PROVIDER_ERROR_FIELD,
  PROVIDER_TERMINATION_FIELD,
  type AgentHookTurnEvent,
} from './protocol.js'
export { HOOK_ROUTE_PATH as HOOK_EVENT_PATH } from './protocol.js'
import { AI_AGENT_KEYS, type AgentKey } from '../shared/types.js'
import type { WebSocket } from 'ws'
import { HEADER_EVENT_TOKEN } from './protocol.js'
import { beginClaudePromptSettle, noteClaudeHookFailure, noteClaudeSessionStart } from './claude-delivery.js'
import { sessionStartSource } from './session-start-rules.js'
import { lookupDutyRewakeRuntime } from './duty-rewake-runtime.js'
// Claude's UserPromptSubmit body carries the whole prompt; validation used ≥64 KiB.
export const HOOK_BODY_MAX_BYTES = 64 * 1024
export const HOOK_BODY_TIMEOUT_MS = 5_000

/**
 * Claude waits CLAUDE_UPS_HOOK_TIMEOUT_S (5 s) for the UserPromptSubmit
 * response, then blocks the prompt. A response finished later than this budget
 * may have arrived after Claude gave up, so it never counts as delivery.
 */
let claudeResponseBudgetMs = 4_000
export function __test_setClaudeResponseBudgetMs(ms: number): void {
  claudeResponseBudgetMs = ms
}

function safeTokenEqual(actual: string | undefined, expected: string): boolean {
  if (typeof actual !== 'string' || actual.length !== expected.length) return false
  let mismatch = 0
  for (let i = 0; i < actual.length; ++i) {
    mismatch |= actual.charCodeAt(i) ^ expected.charCodeAt(i)
  }
  return mismatch === 0
}

async function readBoundedJsonBody(req: IncomingMessage): Promise<{ body:unknown; raw:Buffer }> {
  if (req.headers['content-type'] !== 'application/json') {
    throw new Error('415')
  }

  const cl = req.headers['content-length']
  if (cl) {
    const len = parseInt(cl, 10)
    if (isNaN(len) || len > HOOK_BODY_MAX_BYTES) {
      throw new Error('413')
    }
  }

  return new Promise((resolve, reject) => {
    let bytes = 0
    const chunks: Buffer[] = []
    
    const timeout = setTimeout(() => {
      req.destroy()
      reject(new Error('408'))
    }, HOOK_BODY_TIMEOUT_MS)

    req.on('data', chunk => {
      bytes += chunk.length
      if (bytes > HOOK_BODY_MAX_BYTES) {
        clearTimeout(timeout)
        req.destroy()
        reject(new Error('413'))
        return
      }
      chunks.push(chunk)
    })

    req.on('end', () => {
      clearTimeout(timeout)
      try {
        const raw = Buffer.concat(chunks)
        resolve({ body: JSON.parse(raw.toString('utf-8')), raw })
      } catch {
        reject(new Error('422'))
      }
    })

    req.on('error', () => {
      clearTimeout(timeout)
      reject(new Error('400'))
    })
  })
}

import { HOOK_TARGETS } from './targets.js'

const PROVIDER_SESSION_MAX_LEN = 128

function readSessionId(b: Record<string, unknown>, field: string): string | null {
  const value = b[field]
  if (typeof value !== 'string' || value.length > PROVIDER_SESSION_MAX_LEN) return null
  return value
}

/** agy reports the outcome in its payload rather than in the event name: a
 *  non-empty `error`, or a `terminationReason` that mentions an error, is a
 *  failed turn. Measured on agy 1.1.21 — a clean turn reports
 *  `terminationReason: "NO_TOOL_CALL"`, not the `model_stop` its docs claim, so
 *  nothing here may depend on an exact success string. Providers that send
 *  neither field (claude/kimi/codex) are unaffected. */
function carriesFailure(b: Record<string, unknown>): boolean {
  const error = b[PROVIDER_ERROR_FIELD]
  if (typeof error === 'string' && error.length > 0) return true
  const termination = b[PROVIDER_TERMINATION_FIELD]
  return typeof termination === 'string' && termination.toLowerCase().includes('error')
}

/** `headerEventName` is the fallback for providers whose payload carries no
 *  event-name field (agy). The body always wins when both are present. */
export function normalizeProviderHookEvent(
  body: unknown,
  derivedAgentKey: string,
  headerEventName?: string
): { event: AgentHookTurnEvent; providerSessionId?: string } | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const b = body as Record<string, unknown>
  const rawEvent = b[PROVIDER_EVENT_FIELD] !== undefined ? b[PROVIDER_EVENT_FIELD] : headerEventName
  const event = rawEvent === PROVIDER_EVENT_TURN_ENDED
    ? 'turn_ended'
    : rawEvent === PROVIDER_EVENT_TURN_FAILED
      ? 'turn_failed'
      : null
  if (!event) return null

  if (!(HOOK_TARGETS as readonly string[]).includes(derivedAgentKey)) return null

  const out: { event: AgentHookTurnEvent; providerSessionId?: string } = {
    event: event === 'turn_ended' && carriesFailure(b) ? 'turn_failed' : event
  }
  const sessionId = readSessionId(b, PROVIDER_SESSION_FIELD) ?? readSessionId(b, PROVIDER_CONVERSATION_FIELD)
  if (sessionId !== null) out.providerSessionId = sessionId
  return out
}

export async function handleAgentHookRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: {
    manager: PtyManager
    expectedToken: string
    ws: WebSocket | null
    /** Told about every accepted turn event, also while the server is unreachable. */
    onTurnEvent?: (agentId: string, panelInstanceId: number, event: AgentHookTurnEvent) => void
  }
): Promise<void> {
  const receivedAt = Date.now()
  const token = req.headers[HEADER_TOKEN] as string | undefined
  const protocol = req.headers[HEADER_PROTOCOL] as string | undefined
  const protocolVersion = req.headers[HEADER_PROTOCOL_VERSION] as string | undefined
  const agentId = req.headers[HEADER_AGENT_ID] as string | undefined
  const instanceIdStr = req.headers[HEADER_INSTANCE_ID] as string | undefined

  // Native Claude HTTP hooks receive a scoped per-PTY credential.  Retain the
  // descriptor token for all existing providers; the target is still checked
  // below before a Claude credential can be accepted.
  const eventToken = req.headers[HEADER_EVENT_TOKEN] as string | undefined
  const hasDescriptorToken = safeTokenEqual(token, deps.expectedToken)
  if (!hasDescriptorToken && !eventToken) {
    req.resume()
    res.writeHead(403, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'invalid_token' }))
    console.warn('[daemon] hook.receiver.rejected', { reason: 'invalid_token' })
    return
  }

  if (protocol !== HOOK_PROTOCOL || protocolVersion !== String(HOOK_PROTOCOL_VERSION)) {
    req.resume()
    res.writeHead(422, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'protocol_mismatch' }))
    console.warn('[daemon] hook.receiver.rejected', { reason: 'protocol_mismatch' })
    return
  }

  if (!agentId || agentId.trim() === '' || !instanceIdStr) {
    req.resume()
    res.writeHead(422, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'missing_identity' }))
    console.warn('[daemon] hook.receiver.rejected', { reason: 'missing_identity' })
    return
  }

  const instanceId = parseInt(instanceIdStr, 10)
  if (isNaN(instanceId)) {
    req.resume()
    res.writeHead(422, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'invalid_instance' }))
    console.warn('[daemon] hook.receiver.rejected', { reason: 'invalid_instance' })
    return
  }

  const target = deps.manager.getLiveHookTarget(agentId, instanceId)
  if (!target) {
    req.resume()
    res.writeHead(409, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'panel_gone' }))
    console.warn('[daemon] hook.receiver.rejected', { reason: 'panel_gone', agentId: agentId.slice(-8) })
    return
  }

  if (!hasDescriptorToken && (!eventToken || !safeTokenEqual(eventToken, deps.manager.getPanelEventToken(agentId, instanceId) ?? ''))) {
    req.resume()
    res.writeHead(403, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'invalid_token' }))
    return
  }

  // Existing shared blocks still serve legacy daemons. A new generation accepts
  // only its argv-selected hook, never the global callback inherited by a nested CLI.
  if (target.processHooks) {
    if (req.headers[HEADER_HOOK_SOURCE] !== 'process') {
      req.resume()
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, ignored: 'legacy_hook' }))
      return
    }
    if (!eventToken || !safeTokenEqual(eventToken, deps.manager.getPanelEventToken(agentId, instanceId) ?? '')) {
      req.resume()
      res.writeHead(403, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'scoped_token_required' }))
      return
    }
    // OpenCode inherits its additive config dir into nested CLIs. Its plugin
    // runs in-process and must identify the actual root process, not its child.
    if (target.agentKey === 'opencode' && req.headers[HEADER_HOOK_PID] !== String(target.pid)) {
      req.resume()
      res.writeHead(409, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'nested_process' }))
      return
    }
  }

  const validAgentKey = (AI_AGENT_KEYS as readonly string[]).find(k => k === target.agentKey) as AgentKey | undefined
  if (!validAgentKey) {
    req.resume()
    res.writeHead(409, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'invalid_agent_key' }))
    console.warn('[daemon] hook.receiver.rejected', { reason: 'invalid_agent_key', agentId: agentId.slice(-8) })
    return
  }

  // An authenticated Claude delivery hook (per-PTY event token verified above).
  // A UserPromptSubmit we answer with an error makes Claude block the prompt
  // (`onFailure:"block"`) and keep it in the composer, so the panel freezes.
  const claudeDeliveryHook = target.agentKey === 'claude' && !hasDescriptorToken
  const claudeUps = claudeDeliveryHook && req.headers[HEADER_EVENT_NAME] === 'UserPromptSubmit'

  let body: unknown
  let rawBody: Buffer
  try {
    const read = await readBoundedJsonBody(req); body = read.body; rawBody = read.raw
  } catch (err: unknown) {
    const code = err instanceof Error ? parseInt(err.message, 10) || 400 : 400
    req.resume()
    res.writeHead(code, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'body_error', code }))
    console.warn('[daemon] hook.receiver.rejected', { reason: 'body_error', code, agentId: agentId.slice(-8) })
    if (claudeUps) noteClaudeHookFailure(agentId, instanceId, `body_error_${code}`)
    return
  }

  const rulesBody = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  if (rulesBody.type === 'duty_hook_rewake') {
    // Reserved helper requests are stricter than generic provider events.
    // Neither the daemon-wide descriptor token nor a non-process hook can
    // authorize them, and H2 remains inert until composition installs it.
    if (hasDescriptorToken || !eventToken || target.agentKey !== 'claude' || target.processHooks !== true || req.headers[HEADER_HOOK_SOURCE] !== 'process' || rawBody.length > 4096) { res.writeHead(403,{'content-type':'application/json'});res.end('{}');return }
    try { const raw = new TextDecoder('utf-8',{fatal:true}).decode(rawBody); if (JSON.stringify(body)!==raw) throw new Error('invalid') } catch { res.writeHead(422,{'content-type':'application/json'});res.end('{}');return }
    const runtime=lookupDutyRewakeRuntime(deps.manager)
    if (!runtime) { res.writeHead(409,{'content-type':'application/json'});res.end('{}');return }
    await runtime.handle(req,res,body);return
  }
  const rulesEvent = rulesBody[PROVIDER_EVENT_FIELD] ?? req.headers[HEADER_EVENT_NAME]
  const rulesSessionId = readSessionId(rulesBody, PROVIDER_SESSION_FIELD) ?? readSessionId(rulesBody, PROVIDER_CONVERSATION_FIELD) ?? undefined
  const validClaudeStart = target.agentKey !== 'claude' || (rulesBody[PROVIDER_EVENT_FIELD] === 'SessionStart' && rulesSessionId !== undefined)
  if (validClaudeStart && isRulesProvider(target.agentKey) && (RULES_PROVIDERS[target.agentKey].events as readonly unknown[]).includes(rulesEvent)) {
    // Shared descriptor tokens remain valid only for generic Stop/Error events.
    if (hasDescriptorToken || !eventToken) {
      res.writeHead(403, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'scoped_token_required' }))
      return
    }
    if (target.agentKey === 'codex') noteCodexHookObserved(agentId, instanceId)
    if (target.agentKey === 'claude') { noteClaudeSessionStart(agentId, instanceId, rulesSessionId!); lookupDutyRewakeRuntime(deps.manager)?.noteSession(agentId, instanceId, rulesSessionId!) }
    const rawSource = rulesBody['source']
    const source = target.agentKey !== 'claude' && rawSource === 'fork' ? 'fork' : sessionStartSource(rulesBody)
    respondProviderRules(res, {
      provider: target.agentKey, event: rulesEvent as 'SessionStart' | 'PreInvocation' | 'RulesTransform' | 'ContextReset' | 'RulesUnavailable',
      agentId, instanceId, source,
      sessionId: rulesSessionId,
      ws: deps.ws,
    })
    return
  }

  // Claude's delivery hooks answer synchronously with JSON and never 4xx a
  // well-formed event: an unowned UserPromptSubmit (a user's own prompt, or a
  // late/duplicate one after the dispatch settled) must still be allowed.
  if (claudeDeliveryHook && rulesEvent !== 'Stop' && rulesEvent !== 'Error') {
    const claudeBody = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
    const eventName = claudeBody[PROVIDER_EVENT_FIELD]
    const sessionId = readSessionId(claudeBody, PROVIDER_SESSION_FIELD) ?? undefined
    if (eventName === 'UserPromptSubmit' && typeof claudeBody['prompt'] === 'string') {
      // Write the response first; the verdict is decided by whether it got out.
      const decision = beginClaudePromptSettle(agentId, instanceId, sessionId, claudeBody['prompt'])
      if (decision) {
        let decided = false
        res.on('finish', () => {
          if (decided) return
          decided = true
          console.info('[daemon] claude.delivery.hook_response', { dispatchId: decision.dispatchId, withinDeadline: Date.now() - receivedAt <= claudeResponseBudgetMs })
          if (Date.now() - receivedAt > claudeResponseBudgetMs) decision.fail('hook_response_late')
          else decision.commit()
        })
        // Node emits 'close' on the response; Bun only on the socket. Either
        // one before 'finish' means the response never fully went out.
        const failed = () => {
          if (decided) return
          decided = true
          decision.fail('hook_response_failed')
        }
        res.on('close', failed)
        res.socket?.once('close', failed)
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(decision && (decision.verdict === 'mismatch' || decision.verdict === 'collision')
        ? { decision: 'block', reason: 'Guarded dispatch did not match.' }
        : decision?.additionalContext
        ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: decision.additionalContext } }
        : {}))
      return
    }
    req.resume()
    res.writeHead(422, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'invalid_event' }))
    console.warn('[daemon] hook.receiver.rejected', { reason: 'invalid_claude_delivery_event', agentId: agentId.slice(-8) })
    if (claudeUps) noteClaudeHookFailure(agentId, instanceId, 'invalid_event')
    return
  }

  const headerEventName = req.headers[HEADER_EVENT_NAME] as string | undefined
  const norm = normalizeProviderHookEvent(body, target.agentKey, headerEventName)
  if (!norm) {
    req.resume()
    res.writeHead(422, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'invalid_event' }))
    console.warn('[daemon] hook.receiver.rejected', { reason: 'invalid_event', agentId: agentId.slice(-8) })
    return
  }

  const eventId = Math.random().toString(36).substring(2, 10)

  // Use the canonical type: agent_hook_event
  const eventPayload: Extract<ServerMessage, { type: "agent_hook_event" }> = {
    type: "agent_hook_event",
    protocolVersion: HOOK_PROTOCOL_VERSION,
    eventId,
    agentId: target.agentId,
    panelInstanceId: target.instanceId,
    agentKey: validAgentKey,
    event: norm.event,
    providerSessionId: norm.providerSessionId
  }

  // Completion notices are settled on this machine, so they must not depend on
  // the server socket below.
  deps.onTurnEvent?.(target.agentId, target.instanceId, norm.event)

  const ws = deps.ws
  if (!ws || ws.readyState !== 1 /* WebSocket.OPEN */) {
    req.resume()
    res.writeHead(503, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'server_unreachable' }))
    console.warn('[daemon] hook.receiver.rejected', { reason: 'server_unreachable', agentId: agentId.slice(-8) })
    return
  }

  ws.send(JSON.stringify(eventPayload), (err: unknown) => {
    if (err) {
      if (!res.headersSent) {
        req.resume()
        res.writeHead(503, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'send_failed' }))
      }
      console.warn(`[daemon] hook.${norm.event}.rejected`, { reason: 'send_failed', agentId: agentId.slice(-8), eventId })
      return
    }

    res.writeHead(202, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      ok: true,
      protocol: HOOK_PROTOCOL,
      protocolVersion: HOOK_PROTOCOL_VERSION,
      accepted: norm.event,
      eventId
    }))
    console.log(`[daemon] hook.${norm.event}.accepted`, { agentId: agentId.slice(-8), eventId })
  })
}
