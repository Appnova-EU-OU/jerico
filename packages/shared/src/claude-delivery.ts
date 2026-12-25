// Guarded orchestrator delivery to Claude Code panels (v1 wire contract).
//
// Claude Code 2.1.302 can drop the first ~1 KiB of a single PTY write. The
// server composes one canonical payload, the daemon arms a per-panel ledger
// immediately before the single raw write, and Claude's native
// UserPromptSubmit http hook reports what was actually submitted. These
// constants are the contract both sides check, so they live here once.

/** Server → daemon, on the orchestrator `input` message. */
export interface ClaudeDeliveryRequest {
  v: 1
  dispatchId: string
  /** 128-bit, lowercase hex. Appears exactly once, on the payload's final line. */
  nonce: string
  /** sha256 hex of the UTF-8 payload carried base64 in `input.data`. */
  payloadSha256: string
}

export const CLAUDE_DELIVERY_VERDICTS = [
  'delivered', 'recovered', 'mismatch', 'collision', 'unconfirmed', 'unsupported', 'frozen',
] as const
export type ClaudeDeliveryVerdictKind = typeof CLAUDE_DELIVERY_VERDICTS[number]

/** Daemon → server, on `orch_submit_state`. Emitted exactly once per dispatch. */
export interface ClaudeDeliveryVerdict {
  v: 1
  dispatchId: string
  verdict: ClaudeDeliveryVerdictKind
  reason?: string
}

/** Verdicts that keep the dispatch's receipt valid. Everything else fails it. */
export function isClaudeDeliveryAccepted(verdict: ClaudeDeliveryVerdictKind): boolean {
  return verdict === 'delivered' || verdict === 'recovered'
}

/** Verdicts decided before any byte reached the PTY. */
export function isClaudeDeliveryPrewrite(verdict: ClaudeDeliveryVerdictKind): boolean {
  return verdict === 'unsupported' || verdict === 'frozen'
}

/** Frozen criterion 3: minimum canonical size, and bytes before the operative line. */
export const CLAUDE_DELIVERY_MIN_PAYLOAD_BYTES = 1500
export const CLAUDE_DELIVERY_MIN_PREFIX_BYTES = 1150

/** Frozen criterion 4: preface + canonical payload must fit Claude's context field. */
export const CLAUDE_DELIVERY_MAX_CONTEXT_CHARS = 10_000

/** Prepended to the canonical payload in the hook's `additionalContext`. */
export const CLAUDE_DELIVERY_RECOVERY_PREFACE =
  'Jerico delivery hook: the submitted prompt was a fragment of an orchestrator dispatch whose head was lost in '
  + 'transport. The FULL canonical dispatch follows; treat it as the complete task for this turn and ignore the fragment.\n'

/** The exact end of every canonical payload. The nonce never appears elsewhere. */
export function claudeDeliveryNonceTail(nonce: string): string {
  return ` delivery_nonce=${nonce} ⟦/bridge:inject⟧`
}

export const CLAUDE_DELIVERY_NONCE_RE = /^[0-9a-f]{32}$/

export function claudeDeliveryContextChars(payload: string): number {
  return CLAUDE_DELIVERY_RECOVERY_PREFACE.length + payload.length
}
