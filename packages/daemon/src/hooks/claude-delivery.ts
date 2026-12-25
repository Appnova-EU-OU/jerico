/**
 * Claude prompt-delivery ledger (frozen criteria 1, 2, 4, 5, 6).
 *
 * One pending entry per Claude panel instance, armed immediately before the
 * single raw PTY write of a guarded dispatch and consumed exactly once by the
 * first terminal verdict: the panel's UserPromptSubmit hook, the absent-UPS
 * timeout, a hook failure, or the panel going away. While an entry is pending,
 * or after the panel froze, every orchestrator write to that panel is held by
 * the caller (`claudeDeliveryHoldsWrites`). Verdicts leave through one sink
 * that drops a second emission for the same dispatch, so a late or duplicate
 * UPS can never change what the server was told.
 *
 * No websocket or HTTP dependency: the receiver and ws client both call in.
 */
import { createHash } from 'node:crypto'
import {
  CLAUDE_DELIVERY_NONCE_RE,
  CLAUDE_DELIVERY_RECOVERY_PREFACE,
  claudeDeliveryContextChars,
  CLAUDE_DELIVERY_MAX_CONTEXT_CHARS,
  claudeDeliveryNonceTail,
  type ClaudeDeliveryRequest,
  type ClaudeDeliveryVerdict,
  type ClaudeDeliveryVerdictKind,
} from '@jerico/shared'

export type ClaudePromptVerdict = 'delivered' | 'recovered' | 'mismatch' | 'collision'

interface Pending {
  dispatchId: string
  nonce: string
  payload: string
  sessionId: string
  foreign: boolean
  upsTimer?: ReturnType<typeof setTimeout>
  /** The UPS was classified; the verdict waits for the hook response to finish. */
  responding?: boolean
}

interface PanelLedger {
  sessionId?: string
  pending?: Pending
  frozen?: string
}

const panels = new Map<string, PanelLedger>()
const key = (agentId: string, instanceId: number) => `${agentId}#${instanceId}`

/** Absent UPS after the submit CR → unconfirmed. Claude's own hook timeout is 5 s. */
let upsTimeoutMs = 30_000

// ── Verdict sink (exactly once per dispatch) ─────────────────────────────────

type VerdictSink = (agentId: string, verdict: ClaudeDeliveryVerdict) => void
/** Called after a pending entry settles, and when a panel freezes. */
type SettleListener = (agentId: string, instanceId: number) => void
let sink: VerdictSink = () => {}
let settleListener: SettleListener = () => {}
const emitted = new Set<string>()
const EMITTED_MAX = 4096

export function setClaudeDeliverySink(next: VerdictSink, onSettle: SettleListener = () => {}): void {
  sink = next
  settleListener = onSettle
}

/** Returns false when this dispatch already had its one verdict. */
export function emitClaudeDeliveryVerdict(agentId: string, verdict: ClaudeDeliveryVerdict): boolean {
  if (emitted.has(verdict.dispatchId)) {
    console.warn('[daemon] claude.delivery.duplicate_verdict_dropped', { agentId: agentId.slice(-8), dispatchId: verdict.dispatchId, verdict: verdict.verdict })
    return false
  }
  emitted.add(verdict.dispatchId)
  if (emitted.size > EMITTED_MAX) emitted.delete(emitted.values().next().value as string)
  console.log('[daemon] claude.delivery.verdict', { agentId: agentId.slice(-8), ...verdict })
  sink(agentId, verdict)
  return true
}

// ── Classifier (criterion 5) ─────────────────────────────────────────────────

// What Claude Code (2.1.302–2.1.325) was captured emitting around a paste
// (FIX4, from raw UPS prompts of the real binary):
//   · `\n\n<open>\n` before every paste, `\n</close>\n` after it;
//   · typed text that follows a paste gets ONE extra `\n` unless it already
//     starts with `\n` (the raw text after `</close>` is therefore `\n\n` +
//     text, or `\n` + text when text starts with `\n`).
// All separators are removed in ONE pass so a payload newline at a segment edge
// is never mistaken for one. The extra-newline rule cannot be inverted from the
// raw prompt alone (`\n\nX` is either "inserted + X" or "text starts with \n"),
// so `claudePromptCandidates` returns every reading and the classifier accepts
// only an EXACT match of one of them against the known payload.
const PASTE_SEPARATOR_SOURCE = String.raw`\n\n<pasted_content id="[0-9a-f]+">\n|\n</pasted_content id="[0-9a-f]+">\n`
const MAX_AMBIGUOUS_BOUNDARIES = 3

export function claudePromptCandidates(prompt: string): string[] {
  const pattern = new RegExp(PASTE_SEPARATOR_SOURCE, 'g')
  const pieces: string[] = []
  const ambiguous: number[] = [] // indexes into `pieces` whose leading "\n" may have been inserted
  let cursor = 0
  let afterClose = false
  for (const match of prompt.matchAll(pattern)) {
    const text = prompt.slice(cursor, match.index)
    if (afterClose && text.length > 0 && text[0] === '\n' && text[1] !== '\n') ambiguous.push(pieces.length)
    pieces.push(text)
    afterClose = match[0].startsWith('\n</')
    cursor = match.index! + match[0].length
  }
  const tail = prompt.slice(cursor)
  if (afterClose && tail.length > 0 && tail[0] === '\n' && tail[1] !== '\n') ambiguous.push(pieces.length)
  pieces.push(tail)
  if (ambiguous.length === 0) return [pieces.join('')]
  const usable = ambiguous.length <= MAX_AMBIGUOUS_BOUNDARIES ? ambiguous : []
  const out: string[] = []
  // Reading `a` (inserted newline removed) first; bit set = keep that newline.
  for (let mask = 0; mask < 1 << (usable.length || 1); mask++) {
    if (usable.length === 0 && mask > 0) break
    out.push(pieces.map((piece, i) => {
      const at = ambiguous.indexOf(i)
      if (at === -1) return piece
      const keep = usable.length > 0 && (mask >> at & 1) === 1
      return keep ? piece : piece.slice(1)
    }).join(''))
  }
  return out
}

/** The first reading; the one nearly every prompt has. Logging and shape only. */
export function normalizeClaudePrompt(prompt: string): string {
  return claudePromptCandidates(prompt)[0]!
}

/** Only structural numbers are logged; never retain prompt or wrapper contents. */
export function summarizeClaudePromptShape(prompt: string): { segmentCount: number; segmentBytes: number[]; wrapperCount: number; wrapperOffsets: number[]; wrapperKinds: Array<'open' | 'close'>; truncated: boolean } {
  const wrapperOffsets: number[] = []
  const wrapperKinds: Array<'open' | 'close'> = []
  const segmentBytes: number[] = []
  const pattern = new RegExp(PASTE_SEPARATOR_SOURCE, 'g')
  let cursor = 0, offset = 0, wrapperCount = 0, segmentCount = 0
  for (const match of prompt.matchAll(pattern)) {
    const length = Buffer.byteLength(prompt.slice(cursor, match.index), 'utf8')
    if (length > 0) {
      segmentCount++
      if (segmentBytes.length < 32) segmentBytes.push(length)
      offset += length
    }
    wrapperCount++
    if (wrapperOffsets.length < 32) {
      wrapperOffsets.push(offset)
      wrapperKinds.push(match[0].includes('</') ? 'close' : 'open')
    }
    cursor = match.index! + match[0].length
  }
  const tail = Buffer.byteLength(prompt.slice(cursor), 'utf8')
  if (tail > 0) {
    segmentCount++
    if (segmentBytes.length < 32) segmentBytes.push(tail)
  }
  return { segmentCount, segmentBytes, wrapperCount, wrapperOffsets, wrapperKinds, truncated: segmentCount > 32 || wrapperCount > 32 }
}

type PromptTopology = { topology: 'whole' | 'suffix' | 'prefix_gap_suffix' | 'none'; prefixBytes: number; gapBytes: number; tailBytes: number }
const noTopology = (): PromptTopology => ({ topology: 'none', prefixBytes: 0, gapBytes: 0, tailBytes: 0 })

// Prove a single byte-range omission and protect the anchor for every valid split.
function segmentedTopology(payload: string, prompt: string, normalized: string, nonce: string): PromptTopology | null {
  if (!/<pasted_content id="[0-9a-f]+">\n/.test(prompt)) return null
  if (/<\/?pasted_content\b/.test(normalized)) return null
  const line = payload.lastIndexOf('\n') + 1
  const contract = payload.slice(line)
  const contractStart = '[Bridge completion contract] When this task reaches a terminal outcome, do not print a DONE marker. Call bridge_complete_free_task with receiptId="'
  const contractEnd = `" and outcome="complete", or outcome="failed" with a closed failureCode and optional note.${claudeDeliveryNonceTail(nonce)}`
  if (!contract.startsWith(contractStart) || !contract.endsWith(contractEnd)
    || contract.length <= contractStart.length + contractEnd.length) return null
  const want = Buffer.from(payload), got = Buffer.from(normalized), anchor = Buffer.byteLength(contract)
  if (got.length >= want.length || got.length <= anchor || !got.subarray(got.length - anchor).equals(want.subarray(want.length - anchor))) return null
  let prefix = 0, suffix = 0
  while (prefix < got.length && got[prefix] === want[prefix]) prefix++
  while (suffix < got.length && got[got.length - 1 - suffix] === want[want.length - 1 - suffix]) suffix++
  const low = Math.max(1, got.length - suffix)
  let high = Math.min(prefix, got.length - 1)
  const gap = want.length - got.length
  // Select the largest valid prefix: it gives the shortest possible tail.
  const boundary = (buffer: Buffer, offset: number) => offset === buffer.length || (buffer[offset]! & 0xc0) !== 0x80
  while (high >= low && (!boundary(want, high) || !boundary(want, high + gap) || !boundary(got, high))) high--
  if (high < low || high > got.length - anchor) return null
  const tailStart = high + gap
  return { topology: 'prefix_gap_suffix', prefixBytes: high, gapBytes: tailStart - high, tailBytes: want.length - tailStart }
}

/** Which reading of the prompt matched, and how. */
function resolveClaudePrompt(payload: string, prompt: string, nonce: string): { verdict: ClaudePromptVerdict; normalized: string } {
  const candidates = claudePromptCandidates(prompt)
  const want = Buffer.from(payload, 'utf8')
  let recovered: string | undefined
  for (const normalized of candidates) {
    if (normalized === payload) return { verdict: 'delivered', normalized }
    const got = Buffer.from(normalized, 'utf8')
    if (recovered === undefined
      && ((got.length >= 32 && got.length < want.length
        && want.subarray(want.length - got.length).equals(got)
        && normalized.includes(nonce))
        || segmentedTopology(payload, prompt, normalized, nonce))) recovered = normalized
  }
  return recovered !== undefined ? { verdict: 'recovered', normalized: recovered } : { verdict: 'mismatch', normalized: candidates[0]! }
}

/** Exact bytes, or an exact ≥32-byte suffix carrying the entire nonce. No fuzzy match. */
export function classifyClaudePrompt(payload: string, prompt: string, nonce: string, foreign: boolean): ClaudePromptVerdict {
  if (foreign) return 'collision'
  return resolveClaudePrompt(payload, prompt, nonce).verdict
}

const ESC = '\x1b'
const BRACKETED_PASTE_START = `${ESC}[200~`
const BRACKETED_PASTE_END = `${ESC}[201~`

/**
 * The bytes the guarded Claude write puts on the PTY: the payload as ONE
 * bracketed paste (Claude Code enables the mode itself and joins every read
 * into a single paste event). The hook compares the payload without the
 * markers, so the delivery hash is unchanged. Refuses a payload containing ESC
 * so it can never close the paste early.
 */
export function bracketClaudeDeliveryPayload(payload: string): string {
  if (payload.includes(ESC)) throw new Error('claude delivery payload contains ESC')
  return `${BRACKETED_PASTE_START}${payload}${BRACKETED_PASTE_END}`
}

// ── Prewrite validation (addendum §2) ────────────────────────────────────────

export type PrewriteRefusal = { verdict: 'unsupported'; reason: 'payload_mismatch' | 'too_large' | 'escape_in_payload' }

/** Static checks on the bytes the daemon is about to write. */
export function validateClaudeDeliveryPayload(payload: string, delivery: ClaudeDeliveryRequest): PrewriteRefusal | null {
  // The payload is written inside a bracketed paste; a single ESC could carry
  // an `ESC[201~` that ends the paste early and lets the rest run as keystrokes.
  if (payload.includes(ESC)) return { verdict: 'unsupported', reason: 'escape_in_payload' }
  if (delivery.v !== 1 || !CLAUDE_DELIVERY_NONCE_RE.test(delivery.nonce)
    || createHash('sha256').update(payload, 'utf8').digest('hex') !== delivery.payloadSha256
    || !payload.endsWith(claudeDeliveryNonceTail(delivery.nonce))
    || payload.indexOf(delivery.nonce) !== payload.lastIndexOf(delivery.nonce)) {
    return { verdict: 'unsupported', reason: 'payload_mismatch' }
  }
  if (claudeDeliveryContextChars(payload) > CLAUDE_DELIVERY_MAX_CONTEXT_CHARS) return { verdict: 'unsupported', reason: 'too_large' }
  return null
}

// ── Liveness / lifecycle ─────────────────────────────────────────────────────

export function noteClaudeSessionStart(agentId: string, instanceId: number, sessionId: string): void {
  const ledger = panels.get(key(agentId, instanceId)) ?? {}
  ledger.sessionId = sessionId
  panels.set(key(agentId, instanceId), ledger)
  console.log('[daemon] claude.delivery.session_start', { agentId: agentId.slice(-8), instanceId })
}

export function isClaudeHookLive(agentId: string, instanceId: number): boolean {
  return panels.get(key(agentId, instanceId))?.sessionId !== undefined
}

/** Current scoped SessionStart value, not a provider or model receipt. */
export function getClaudeHookSession(agentId: string, instanceId: number): string | undefined {
  return panels.get(key(agentId, instanceId))?.sessionId
}

/** True while a guarded dispatch is pending or the panel froze: hold every orchestrator write. */
export function claudeDeliveryHoldsWrites(agentId: string, instanceId: number | undefined): boolean {
  if (instanceId === undefined) return false
  const ledger = panels.get(key(agentId, instanceId))
  return !!ledger && (ledger.pending !== undefined || ledger.frozen !== undefined)
}

export function getClaudeDeliveryFrozenReason(agentId: string, instanceId: number | undefined): string | undefined {
  return instanceId === undefined ? undefined : panels.get(key(agentId, instanceId))?.frozen
}

export function hasPendingClaudeDelivery(agentId: string, instanceId: number): boolean {
  return panels.get(key(agentId, instanceId))?.pending !== undefined
}

// ── Arm / settle ─────────────────────────────────────────────────────────────

export type ArmResult = { ok: true } | { ok: false; verdict: 'unsupported' | 'frozen'; reason: string }

/**
 * Arm immediately before the single raw write. Refusals are returned, not
 * emitted: the caller emits them so it can also decide what to write.
 */
export function armClaudeDelivery(agentId: string, instanceId: number, payload: string, delivery: ClaudeDeliveryRequest): ArmResult {
  const ledger = panels.get(key(agentId, instanceId)) ?? {}
  if (ledger.frozen !== undefined) return { ok: false, verdict: 'frozen', reason: ledger.frozen }
  if (ledger.pending) return { ok: false, verdict: 'unsupported', reason: 'pending_delivery_exists' }
  if (ledger.sessionId === undefined) return { ok: false, verdict: 'unsupported', reason: 'hook_not_live' }
  const invalid = validateClaudeDeliveryPayload(payload, delivery)
  if (invalid) return { ok: false, ...invalid }
  ledger.pending = { dispatchId: delivery.dispatchId, nonce: delivery.nonce, payload, sessionId: ledger.sessionId, foreign: false }
  panels.set(key(agentId, instanceId), ledger)
  console.log('[daemon] claude.delivery.armed', { agentId: agentId.slice(-8), instanceId, dispatchId: delivery.dispatchId, bytes: Buffer.byteLength(payload, 'utf8') })
  return { ok: true }
}

/** Any non-orchestrator byte in the pending window disables suffix recovery. */
export function noteClaudeForeignWrite(agentId: string, instanceId: number | undefined): void {
  if (instanceId === undefined) return
  const pending = panels.get(key(agentId, instanceId))?.pending
  if (pending && !pending.foreign) {
    pending.foreign = true
    console.log('[daemon] claude.delivery.foreign_write', { agentId: agentId.slice(-8), dispatchId: pending.dispatchId })
  }
}

/** The submit CR was written: start waiting for the UPS. */
export function noteClaudeSubmitWritten(agentId: string, instanceId: number | undefined): void {
  if (instanceId === undefined) return
  const pending = panels.get(key(agentId, instanceId))?.pending
  if (!pending || pending.upsTimer) return
  const dispatchId = pending.dispatchId
  pending.upsTimer = setTimeout(() => {
    if (panels.get(key(agentId, instanceId))?.pending?.dispatchId !== dispatchId) return
    // No UPS means either nothing was submitted or the hook failed and Claude
    // kept the text in a blocked composer. The two are indistinguishable from
    // here, and writing into a blocked composer concatenates (finding 4), so
    // the panel freezes until it is replaced.
    freeze(agentId, instanceId, 'ups_absent')
    settlePending(agentId, instanceId, 'unconfirmed', 'ups_absent')
  }, upsTimeoutMs)
}

function settlePending(agentId: string, instanceId: number, verdict: ClaudeDeliveryVerdictKind, reason?: string): Pending | undefined {
  const ledger = panels.get(key(agentId, instanceId))
  const pending = ledger?.pending
  if (!ledger || !pending) return undefined
  if (pending.upsTimer) clearTimeout(pending.upsTimer)
  ledger.pending = undefined // consumed exactly once, whatever the verdict
  emitClaudeDeliveryVerdict(agentId, { v: 1, dispatchId: pending.dispatchId, verdict, ...(reason ? { reason } : {}) })
  settleListener(agentId, instanceId)
  return pending
}

function freeze(agentId: string, instanceId: number, reason: string): void {
  const ledger = panels.get(key(agentId, instanceId)) ?? {}
  if (ledger.frozen === undefined) {
    ledger.frozen = reason
    console.warn('[daemon] claude.delivery.frozen', { agentId: agentId.slice(-8), instanceId, reason, remedy: 'respawn the panel' })
  }
  panels.set(key(agentId, instanceId), ledger)
  if (!ledger.pending) settleListener(agentId, instanceId)
}

export interface ClaudePromptDecision {
  dispatchId: string
  verdict: ClaudePromptVerdict
  additionalContext?: string
  /** The hook response reached Claude in time: emit the classified verdict. */
  commit(): void
  /** The response failed or was late: Claude blocked the prompt. Never claim delivery. */
  fail(reason: 'hook_response_failed' | 'hook_response_late'): void
}

/**
 * Classify a UPS against the pending entry (fix round 1, M3). The entry is
 * claimed at once — a duplicate UPS is unowned and writes stay held — but its
 * verdict is emitted only by `commit`/`fail`, after the HTTP response the
 * verdict depends on has been written. Returns null when the prompt is
 * unowned: a user prompt, or a late/duplicate UPS.
 */
export function beginClaudePromptSettle(agentId: string, instanceId: number, sessionId: string | undefined, prompt: string): ClaudePromptDecision | null {
  const ledger = panels.get(key(agentId, instanceId))
  const pending = ledger?.pending
  if (!pending || pending.responding) return null
  pending.responding = true
  const sessionChanged = sessionId !== pending.sessionId
  const resolved = pending.foreign ? { verdict: 'collision' as const, normalized: normalizeClaudePrompt(prompt) } : resolveClaudePrompt(pending.payload, prompt, pending.nonce)
  const verdict: ClaudePromptVerdict = sessionChanged ? 'mismatch' : resolved.verdict
  const expected = Buffer.from(pending.payload, 'utf8')
  const observed = Buffer.from(resolved.normalized, 'utf8')
  const offset = expected.length - observed.length
  const suffixOffset = offset >= 0 && expected.subarray(offset).equals(observed) ? offset : null
  const shape: PromptTopology = verdict === 'delivered' ? { topology: 'whole', prefixBytes: expected.length, gapBytes: 0, tailBytes: 0 }
    : verdict === 'recovered' && suffixOffset !== null ? { topology: 'suffix', prefixBytes: 0, gapBytes: suffixOffset, tailBytes: observed.length }
      : verdict === 'recovered' ? segmentedTopology(pending.payload, prompt, resolved.normalized, pending.nonce) ?? noTopology() : noTopology()
  console.info('[daemon] claude.delivery.classified', { dispatchId: pending.dispatchId, version: 1, expectedBytes: expected.length, observedBytes: observed.length, suffixOffset, ...shape, verdict, ...((verdict === 'mismatch' || verdict === 'collision') ? { promptShape: summarizeClaudePromptShape(prompt) } : {}) })
  const current = () => panels.get(key(agentId, instanceId))?.pending === pending
  return {
    dispatchId: pending.dispatchId,
    verdict,
    ...(verdict === 'recovered' ? { additionalContext: CLAUDE_DELIVERY_RECOVERY_PREFACE + pending.payload } : {}),
    commit: () => {
      if (!current()) return
      // Claude retains a blocked prompt in its composer. Never concatenate a
      // later dispatch with those bytes; replacing the panel clears the state.
      if (verdict === 'mismatch' || verdict === 'collision') freeze(agentId, instanceId, verdict)
      settlePending(agentId, instanceId, verdict, sessionChanged ? 'session_changed' : undefined)
    },
    fail: reason => {
      if (!current()) return
      freeze(agentId, instanceId, reason)
      settlePending(agentId, instanceId, 'unconfirmed', reason)
    },
  }
}

/** Classify and commit in one step (the response is known to have reached Claude). */
export function settleClaudePrompt(agentId: string, instanceId: number, sessionId: string | undefined, prompt: string): { dispatchId: string; verdict: ClaudePromptVerdict; additionalContext?: string } | null {
  const decision = beginClaudePromptSettle(agentId, instanceId, sessionId, prompt)
  if (!decision) return null
  decision.commit()
  const { dispatchId, verdict, additionalContext } = decision
  return additionalContext ? { dispatchId, verdict, additionalContext } : { dispatchId, verdict }
}

/** The daemon answered a Claude UPS with an error: Claude blocked the prompt (`onFailure:"block"`). */
export function noteClaudeHookFailure(agentId: string, instanceId: number, reason: string): void {
  freeze(agentId, instanceId, `hook_failure:${reason}`)
  settlePending(agentId, instanceId, 'frozen', `hook_failure:${reason}`)
}

/** The panel instance is gone (exit, kill, respawn). A pending entry never claims delivery. */
export function forgetClaudeDeliveryPanel(agentId: string, instanceId: number): void {
  settlePending(agentId, instanceId, 'unconfirmed', 'panel_gone')
  panels.delete(key(agentId, instanceId))
}

// ── Test seams ───────────────────────────────────────────────────────────────

export function __test_resetClaudeDelivery(): void {
  for (const ledger of panels.values()) if (ledger.pending?.upsTimer) clearTimeout(ledger.pending.upsTimer)
  panels.clear()
  emitted.clear()
  sink = () => {}
  settleListener = () => {}
  upsTimeoutMs = 30_000
}

export function __test_setUpsTimeoutMs(ms: number): void {
  upsTimeoutMs = ms
}
