import { createHash, randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import type { RulesContextEventMessage, RulesContextSource } from '@jerico/shared'
import { getPanelRules } from '../rules/cache.js'
import { reportRulesContextEvent, respondSessionStart } from './session-start-rules.js'

type Provider = 'claude' | 'codex' | 'agy' | 'opencode'
type RulesEvent = 'SessionStart' | 'PreInvocation' | 'RulesTransform' | 'ContextReset' | 'RulesUnavailable'
type EventSocket = Parameters<typeof reportRulesContextEvent>[0]

/** Each provider's native response schema. Claude's existing encoder is unchanged. */
export const RULES_PROVIDERS = {
  claude: { events: ['SessionStart'], encode: (text: string) => ({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } }) },
  codex: { events: ['SessionStart'], encode: (text: string) => ({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } }) },
  agy: { events: ['SessionStart', 'PreInvocation'], encode: (text: string, event: RulesEvent) => ({ injectSteps: [event === 'PreInvocation' ? { ephemeralMessage: text } : { systemMessage: { systemMessage: text } }] }) },
  opencode: { events: ['RulesTransform', 'ContextReset', 'RulesUnavailable'], encode: (text: string) => ({ rules: { text } }) },
} as const

export function isRulesProvider(provider: string): provider is Provider {
  return Object.hasOwn(RULES_PROVIDERS, provider)
}

// Bound to the live PTY instance, never a daemon-wide descriptor credential.
const conversations = new Map<string, string>()
export function providerRulesSource(agentId: string, instanceId: number, sessionId: string | undefined, source: RulesContextSource): RulesContextSource {
  if (!sessionId) return source
  const key = `${agentId}#${instanceId}`
  const previous = conversations.get(key)
  conversations.delete(key)
  conversations.set(key, sessionId)
  if (conversations.size > 512) conversations.delete(conversations.keys().next().value!)
  return source === 'startup' && previous !== undefined && previous !== sessionId ? 'clear' : source
}

export function respondProviderRules(res: ServerResponse, args: {
  provider: Provider; event: RulesEvent; agentId: string; instanceId: number;
  source: RulesContextSource; sessionId?: string; ws: EventSocket;
}): void {
  if (args.provider === 'claude') {
    respondSessionStart(res, args)
    return
  }
  if (args.provider === 'opencode' && args.event === 'RulesUnavailable') {
    // Positive runtime-shape failure: no transform fetched or injected rules.
    reportRulesContextEvent(args.ws, {
      type: 'rules_context_event', agentId: args.agentId, panelInstanceId: args.instanceId,
      source: 'startup', delivered: false, evidence: 'hook', hookObserved: false,
      hookUnavailable: true, eventId: randomUUID(),
    })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{}')
    return
  }
  const rules = getPanelRules(args.agentId)
  const source = args.event === 'PreInvocation' ? 'startup'
    : args.provider === 'codex' ? args.source
    : providerRulesSource(args.agentId, args.instanceId, args.sessionId, args.source)
  const inject = args.event !== 'ContextReset' && !(args.provider === 'codex' && source === 'startup')
  const text = inject ? rules?.text : undefined
  const body = JSON.stringify(text ? RULES_PROVIDERS[args.provider].encode(text, args.event) : {})
  let reported = false
  const report = (finished: boolean): void => {
    if (reported) return
    reported = true
    reportRulesContextEvent(args.ws, {
      type: 'rules_context_event', agentId: args.agentId, panelInstanceId: args.instanceId,
      source, delivered: finished && text !== undefined,
      evidence: args.event === 'PreInvocation' ? 'invocation' : 'hook',
      hookObserved: args.event === 'SessionStart' || args.event === 'RulesTransform',
      ...(text && rules ? { digest: rules.digest, textDigest: createHash('sha256').update(text).digest('hex') } : {}),
      eventId: randomUUID(),
    })
    console.log('[daemon] rules.provider_hook', { agentId: args.agentId.slice(-8), provider: args.provider, source, event: args.event, delivered: finished && text !== undefined })
  }
  res.on('finish', () => report(true))
  res.on('close', () => report(false))
  if (!rules) console.warn('[daemon] rules.cache_miss', { agentId: args.agentId.slice(-8), provider: args.provider })
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(body)
}

const pendingTurns = new Map<string, { instanceId: number; text: string; digest: string }>()
export function armSpawnRulesTurn(agentId: string, instanceId: number, text: string): void {
  pendingTurns.delete(agentId)
  const rules = getPanelRules(agentId)
  if (!rules || !text.includes(rules.text)) return
  pendingTurns.set(agentId, { instanceId, text, digest: rules.digest })
  if (pendingTurns.size > 512) pendingTurns.delete(pendingTurns.keys().next().value!)
}
export function forgetSpawnRulesTurn(agentId: string): void { pendingTurns.delete(agentId) }

/** Called only after a successful write, including the retained readiness-queue path. */
export function noteSpawnRulesTurnWritten(agentId: string, instanceId: number | undefined, text: string, ws: EventSocket): void {
  const pending = pendingTurns.get(agentId)
  if (!pending || pending.instanceId !== instanceId || pending.text !== text) return
  pendingTurns.delete(agentId)
  const rules = getPanelRules(agentId)
  if (!rules || rules.digest !== pending.digest || !text.includes(rules.text)) return
  const event: RulesContextEventMessage = {
    type: 'rules_context_event', agentId, panelInstanceId: instanceId, source: 'startup',
    delivered: true, digest: rules.digest, textDigest: createHash('sha256').update(rules.text).digest('hex'),
    evidence: 'pty', hookObserved: false, eventId: randomUUID(),
  }
  reportRulesContextEvent(ws, event)
}

export function __test_resetProviderRulesSessions(): void { conversations.clear() }
