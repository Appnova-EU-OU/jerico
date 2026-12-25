// ============================================================================
// Rules delivery protocol — how the server's rendered rules reach agents
// ============================================================================
//
// The server renders each role's constitution from the rule pack and owns
// every decision. These messages only move rendered text and delivery
// evidence between server, daemon and MCP; nothing here can authorize an
// action.

/** HTTP response header carrying the rules stamp to panel callers. */
export const RULES_STAMP_HEADER = 'x-jerico-rules'

/** A rendered constitution as the daemon caches it per panel. */
export interface RulesInjection {
  packId: string
  packVersion: number
  /** Full policy digest the text was rendered from. */
  digest: string
  text: string
  /** Length in UTF-16 code units. */
  chars: number
}

/** Native provider context-reset sources (fork is sent by Codex). */
export type RulesContextSource = 'startup' | 'resume' | 'clear' | 'compact' | 'fork'

export const RULES_CONTEXT_SOURCES: readonly RulesContextSource[] = ['startup', 'resume', 'clear', 'compact', 'fork']

/**
 * daemon → server: a provider session (re)started for a panel's PTY instance
 * (startup may also report a queued first-turn write). `hookObserved`
 * distinguishes native SessionStart / system-transform proof from PTY and
 * per-invocation delivery. `delivered` is true only when the cached text was
 * fully written in the hook response or the queued PTY turn; the server treats anything else
 * as a context reset the panel has not yet been re-taught. An event the
 * daemon could not send while disconnected is sent after it reconnects; to a
 * server that acknowledges events (`rulesContextAckV1`), it is sent again
 * after every reconnect until acknowledged.
 */
export interface RulesContextEventMessage {
  type: 'rules_context_event'
  agentId: string
  panelInstanceId?: number
  source: RulesContextSource
  delivered: boolean
  /** Admission boundary: a served hook, per-invocation response, a written queued turn, or the control channel of a governed Pi. */
  evidence?: 'hook' | 'invocation' | 'pty' | 'control'
  /** Only SessionStart or a system-transform fetch proves reset-hook coverage. */
  hookObserved?: boolean
  /** Native hook missing/untrusted: discard prior delivery claims for this generation. */
  hookUnavailable?: boolean
  /** Policy digest of the text the daemon delivered, when it delivered one. */
  digest?: string
  /** sha256 of the exact text delivered; the server binds it to the panel's role. */
  textDigest?: string
  /** Unique per event: a repeat is acknowledged again and counted once. */
  eventId?: string
}

/**
 * server → daemon: the server has settled this context event — applied it, or
 * found it can never apply (another generation, a panel no longer live) — so
 * the daemon stops sending it. An event the server cannot place yet is not
 * acknowledged, and the daemon keeps it.
 */
export interface RulesContextEventAckMessage {
  type: 'rules_context_event_ack'
  agentId: string
  eventId: string
}

/** What the server tells a daemon it supports, on `daemon_registered`. */
export interface ServerDaemonCapabilities {
  piManualV1?: true
  piWorkspaceManualV1?: true
  piLaunchEffortV1?: true
  /** The server admits governed Pi panels. */
  piGovernedV1?: true
  /** The server acknowledges every rules_context_event it settles. */
  rulesContextAckV1?: boolean
  /** Server can emit cumulative rx_progress acknowledgements. */
  creditAckV1?: boolean
  /** Server accepts the native duty channel protocol and its receiver semantics. */
  dutyInboxNativeChannelV1?: boolean
  dutyInboxProtectedInputV1?: boolean
  dutyInboxHookRewakeV1?: boolean
}

/** Server receive progress for the daemon's cumulative main-socket sequence. */
export interface RxProgressMessage {
  type: 'rx_progress'
  seq: number
}

/** server → daemon: (re)place the constitution cached for a live panel. */
export interface RulesInjectionSetMessage {
  type: 'rules_injection_set'
  agentId: string
  daemonId: string
  rules: RulesInjection | null
}

export type RulesDeliveryState = 'fresh' | 'stale' | 'unknown'

/** Echoed on every response to a panel caller (header `x-jerico-rules`). */
export interface RulesStamp {
  /** `<packId>/<packVersion>`, e.g. `builtin/1`. */
  pack: string
  /** First 12 hex characters of the policy digest. */
  digest: string
  /** Increments each time the panel's context is reset (compaction, clear, resume). */
  epoch: number
  /** The epoch at which the current rules were last delivered. */
  deliveredEpoch: number
  state: RulesDeliveryState
  /**
   * Identifies the server's in-memory delivery state. It changes when that
   * state starts over (a server restart), after which epochs restart too, so
   * an epoch is only comparable to one from the same incarnation. Absent from
   * servers that predate it.
   */
  incarnation?: string
}

export function formatRulesStamp(stamp: RulesStamp): string {
  const base = `pack=${stamp.pack};digest=${stamp.digest};epoch=${stamp.epoch};delivered=${stamp.deliveredEpoch};state=${stamp.state}`
  return stamp.incarnation === undefined ? base : `${base};inc=${stamp.incarnation}`
}

export function parseRulesStamp(value: string | null | undefined): RulesStamp | null {
  if (!value) return null
  const fields = new Map<string, string>()
  for (const part of value.split(';')) {
    const at = part.indexOf('=')
    if (at > 0) fields.set(part.slice(0, at).trim(), part.slice(at + 1).trim())
  }
  const pack = fields.get('pack')
  const digest = fields.get('digest')
  const epoch = Number(fields.get('epoch'))
  const deliveredEpoch = Number(fields.get('delivered'))
  const state = fields.get('state')
  if (!pack || !digest || !/^[0-9a-f]{12}$/.test(digest)) return null
  if (!Number.isSafeInteger(epoch) || epoch < 0 || !Number.isSafeInteger(deliveredEpoch) || deliveredEpoch < 0) return null
  if (state !== 'fresh' && state !== 'stale' && state !== 'unknown') return null
  const incarnation = fields.get('inc')
  if (incarnation === undefined) return { pack, digest, epoch, deliveredEpoch, state }
  if (!/^[0-9a-f]{8,32}$/.test(incarnation)) return null
  return { pack, digest, epoch, deliveredEpoch, state, incarnation }
}
