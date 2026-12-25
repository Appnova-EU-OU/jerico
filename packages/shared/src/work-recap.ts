// Work recap (docs/reports/work-recap-spec-synthesis.md D10, D12, D16, D18).
//
// One validator for the recap a work (free_works.recap) or a manual group
// (teams.recap) carries: Task / Done so far / Now. The server is the only
// authority; MCP uses the same caps to fail early, and the web renders the
// sanitised text as plain text nodes. Everything here is pure.

/** Field caps in Unicode scalar values, measured after sanitising (D10). */
export const RECAP_LIMITS = {
  task: 200,
  now: 240,
  milestone: 160,
  milestones: 20,
  /** Serialised recap ceiling; the oldest milestones are evicted to fit (D10). */
  serializedBytes: 12 * 1024,
  /** Raw input ceiling per text field before sanitising. */
  inputScalars: 4096,
  /** Transport body ceiling for the recap routes (D16: 413 above). */
  bodyBytes: 32 * 1024,
} as const

export interface RecapMilestone { text: string; at: string }

export interface Recap {
  task: string
  now: string | null
  /** When Now last changed; null while Now is empty. */
  nowAt: string | null
  /** Oldest first. */
  milestones: RecapMilestone[]
  /** How many older milestones were evicted by the caps. */
  droppedMilestones: number
  /** Last accepted, effective recap change. */
  updatedAt: string
  /** Works only. */
  phase?: 'review'
}

export type RecapKind = 'work' | 'team'

export interface RecapPatch {
  task?: string
  now?: string | null
  milestone?: string
  /** Team only, browser only: whole-list replacement for the inline editor. */
  milestones?: string[]
  /** Work only. */
  phase?: 'review' | null
  /** Work only. */
  conclude?: true
}

export interface SanitizeRecapOptions {
  /** Host-path redaction; the server passes the event pipeline's helper (D18). */
  redactPaths?: (text: string) => string
}

// Complete escape sequences first (CSI, OSC, DCS/SOS/PM/APC), in both their
// 7-bit (ESC-prefixed) and 8-bit (C1) forms; what survives of an unterminated
// sequence is its introducer, which the control strip below removes, so a
// missing terminator never swallows the prose after it.
const RE_CSI = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g
const RE_STRING_SEQ = /(?:\x1b[\]PX^_]|[\x90\x98\x9d\x9e\x9f])[^\x07\x1b\x9c]{0,4096}(?:\x07|\x1b\\|\x9c)/g
const RE_ESC_INTRO = /\x1b[@-_]?/g
const RE_CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g
// F8: also soft hyphen, combining grapheme joiner, Mongolian vowel separator and
// the Unicode tag block (invisible to people, read by models: "ASCII smuggling").
const RE_INVISIBLE = /[\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{E0000}-\u{E007F}]/gu
const RE_SENTINEL = /JERICO_(?:DONE|REJECT)_[A-Za-z0-9_-]*/gi
const RE_BRIDGE_MARKER = /⟦\s*\/?\s*bridge:[^⟧]{0,256}⟧?/gi
// Server-owned provenance/trust markers, kept in sync with the event guardrails.
const RESERVED_MARKERS = [
  'jerico_server_owned_guardrails',
  'bridge:inject',
  '[BRIDGE-ORCH]',
  'mandatory_project_guardrails',
  'duty_guardrail_floor',
  'duty_guardrail_posture',
  'duty_trigger_event',
]
const RE_RESERVED = new RegExp(RESERVED_MARKERS.map(marker => marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi')

function stripMarkers(text: string): string {
  let current = text
  // Removing one marker can join two halves into another; repeat until stable.
  for (let i = 0; i < 16; i++) {
    const next = current.replace(RE_SENTINEL, '').replace(RE_BRIDGE_MARKER, '').replace(RE_RESERVED, '')
    if (next === current) return next
    current = next
  }
  return current
}

// R2-B: a lone UTF-16 surrogate is not a Unicode scalar; Postgres jsonb refuses
// it, so it becomes U+FFFD before anything else looks at the text.
const RE_LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g

export function toWellFormedText(text: string): string {
  return text.replace(RE_LONE_SURROGATE, '\ufffd')
}

function scalars(text: string): string[] {
  return Array.from(text)
}

/** Scalar count, matching Postgres char_length. */
export function recapLength(text: string): number {
  return scalars(text).length
}

function truncate(text: string, cap: number): string {
  const units = scalars(text)
  if (units.length <= cap) return text
  return units.slice(0, Math.max(0, cap - 1)).join('').trimEnd() + '…'
}

/**
 * The display sanitiser (D18). Returns '' for text with nothing displayable
 * left; callers decide whether that is an error. Idempotent: f(f(x)) === f(x).
 */
export function sanitizeRecapText(text: string, cap: number, options: SanitizeRecapOptions = {}): string {
  let value = toWellFormedText(text).normalize('NFC')
    .replace(RE_CSI, '')
    .replace(RE_STRING_SEQ, '')
    .replace(RE_ESC_INTRO, '')
    .replace(RE_CONTROLS, '')
    .replace(RE_INVISIBLE, '')
  value = stripMarkers(value)
  if (options.redactPaths) value = options.redactPaths(value)
  value = value.replace(/\r\n|[\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim()
  value = stripMarkers(value).replace(/\s+/g, ' ').trim()
  return truncate(value, cap)
}

export type RecapPatchResult = { ok: true; patch: RecapPatch } | { ok: false; error: 'invalid_recap'; detail: string }

const WORK_KEYS = ['task', 'now', 'milestone', 'phase', 'conclude']
const TEAM_KEYS = ['task', 'now', 'milestone', 'milestones']

function invalid(detail: string): RecapPatchResult {
  return { ok: false, error: 'invalid_recap', detail }
}

function cleanRequired(value: unknown, cap: number, field: string, options: SanitizeRecapOptions): string | { error: string } {
  if (typeof value !== 'string') return { error: `${field} must be a string` }
  if (recapLength(value) > RECAP_LIMITS.inputScalars) return { error: `${field} is longer than ${RECAP_LIMITS.inputScalars} characters` }
  const clean = sanitizeRecapText(value, cap, options)
  return clean ? clean : { error: `${field} is empty after sanitising` }
}

/**
 * Parses and sanitises a recap patch (D16). Unknown keys, an empty patch,
 * `milestone` with `milestones`, and fields that belong to the other kind are
 * refused. `milestones` is accepted only when the caller allows it (the
 * browser editing a manual group).
 */
export function parseRecapPatch(raw: unknown, kind: RecapKind, options: SanitizeRecapOptions & { allowMilestones?: boolean } = {}): RecapPatchResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid('recap patch must be an object')
  const body = raw as Record<string, unknown>
  const keys = Object.keys(body)
  if (keys.length === 0) return invalid('recap patch is empty')
  const allowed = kind === 'work' ? WORK_KEYS : TEAM_KEYS
  const unknown = keys.filter(key => !allowed.includes(key))
  if (unknown.length) return invalid(`unknown recap field: ${unknown.join(', ')}`)
  if ('milestone' in body && 'milestones' in body) return invalid('send milestone or milestones, not both')
  if ('milestones' in body && !options.allowMilestones) return invalid('milestones replacement is only available in the browser editor')
  const patch: RecapPatch = {}
  if ('task' in body) {
    const task = cleanRequired(body.task, RECAP_LIMITS.task, 'task', options)
    if (typeof task !== 'string') return invalid(task.error)
    patch.task = task
  }
  if ('now' in body) {
    if (body.now === null) patch.now = null
    else {
      const now = cleanRequired(body.now, RECAP_LIMITS.now, 'now', options)
      if (typeof now !== 'string') return invalid(now.error)
      patch.now = now
    }
  }
  if ('milestone' in body) {
    const milestone = cleanRequired(body.milestone, RECAP_LIMITS.milestone, 'milestone', options)
    if (typeof milestone !== 'string') return invalid(milestone.error)
    patch.milestone = milestone
  }
  if ('milestones' in body) {
    if (!Array.isArray(body.milestones)) return invalid('milestones must be an array')
    if (body.milestones.length > RECAP_LIMITS.milestones) return invalid(`at most ${RECAP_LIMITS.milestones} milestones`)
    const list: string[] = []
    for (const item of body.milestones) {
      const clean = cleanRequired(item, RECAP_LIMITS.milestone, 'milestone', options)
      if (typeof clean !== 'string') return invalid(clean.error)
      list.push(clean)
    }
    patch.milestones = list
  }
  if ('phase' in body) {
    if (body.phase !== null && body.phase !== 'review') return invalid('phase must be "review" or null')
    patch.phase = body.phase
  }
  if ('conclude' in body) {
    if (body.conclude !== true) return invalid('conclude must be true')
    patch.conclude = true
  }
  return { ok: true, patch }
}

/** True when the patch carries a recap change, not only `conclude`. */
export function patchHasRecapFields(patch: RecapPatch): boolean {
  return Object.keys(patch).some(key => key !== 'conclude')
}

export function recapSerializedBytes(recap: Recap): number {
  return new TextEncoder().encode(JSON.stringify(recap)).length
}

export type ApplyRecapResult =
  | { ok: true; recap: Recap; changed: boolean; milestonesDropped: number }
  | { ok: false; error: 'recap_too_large' }

/**
 * Applies a parsed patch (D10, D12). An identical effective patch is a no-op:
 * `changed:false`, and neither `updatedAt` nor `nowAt` moves. A new milestone
 * is always a change. `fallbackTask` (the work label or group name, already
 * sanitised) fills Task on a first write that does not carry one.
 */
export function applyRecapPatch(current: Recap | null, patch: RecapPatch, opts: { at: Date; fallbackTask: string; kind: RecapKind }): ApplyRecapResult {
  const at = opts.at.toISOString()
  const base: Recap = current
    ? { ...current, milestones: current.milestones.map(m => ({ ...m })) }
    : { task: opts.fallbackTask, now: null, nowAt: null, milestones: [], droppedMilestones: 0, updatedAt: at }
  const next: Recap = { ...base, milestones: base.milestones.map(m => ({ ...m })) }
  let changed = current === null
  if (patch.task !== undefined && patch.task !== base.task) { next.task = patch.task; changed = true }
  if (patch.now !== undefined && patch.now !== base.now) {
    next.now = patch.now
    next.nowAt = patch.now === null ? null : at
    changed = true
  }
  if (opts.kind === 'work' && patch.phase !== undefined) {
    const phase = patch.phase ?? undefined
    if (phase !== base.phase) {
      if (phase) next.phase = phase
      else delete next.phase
      changed = true
    }
  }
  if (opts.kind === 'team') delete next.phase
  let milestonesDropped = 0
  if (patch.milestone !== undefined) {
    next.milestones.push({ text: patch.milestone, at })
    changed = true
  }
  if (patch.milestones !== undefined) {
    const same = patch.milestones.length === base.milestones.length && patch.milestones.every((text, i) => text === base.milestones[i]!.text)
    if (!same) {
      // A replaced entry keeps its time when its text is unchanged; new text is stamped now.
      const unused = base.milestones.map(m => ({ ...m }))
      next.milestones = patch.milestones.map(text => {
        const index = unused.findIndex(m => m.text === text)
        if (index < 0) return { text, at }
        const [kept] = unused.splice(index, 1)
        return kept!
      })
      changed = true
    }
  }
  while (next.milestones.length > RECAP_LIMITS.milestones) {
    next.milestones.shift()
    milestonesDropped++
  }
  next.droppedMilestones = base.droppedMilestones + milestonesDropped
  if (!changed) return { ok: true, recap: base, changed: false, milestonesDropped: 0 }
  next.updatedAt = at
  while (recapSerializedBytes(next) > RECAP_LIMITS.serializedBytes && next.milestones.length > 0) {
    next.milestones.shift()
    next.droppedMilestones++
    milestonesDropped++
  }
  if (recapSerializedBytes(next) > RECAP_LIMITS.serializedBytes) return { ok: false, error: 'recap_too_large' }
  return { ok: true, recap: next, changed: true, milestonesDropped }
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/

function isoOrNull(value: unknown): string | null {
  return typeof value === 'string' && ISO.test(value) && Number.isFinite(Date.parse(value)) ? value : null
}

/**
 * Read-side defence (D18): re-sanitises a stored recap and drops anything not
 * shaped like one. Returns null for a value that is not a recap at all.
 */
export function normalizeStoredRecap(value: unknown, kind: RecapKind, options: SanitizeRecapOptions = {}): Recap | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const updatedAt = isoOrNull(raw.updatedAt)
  if (typeof raw.task !== 'string' || !updatedAt) return null
  const task = sanitizeRecapText(raw.task, RECAP_LIMITS.task, options)
  if (!task) return null
  const now = typeof raw.now === 'string' ? sanitizeRecapText(raw.now, RECAP_LIMITS.now, options) || null : null
  const milestones: RecapMilestone[] = []
  if (Array.isArray(raw.milestones)) {
    for (const item of raw.milestones.slice(-RECAP_LIMITS.milestones)) {
      if (!item || typeof item !== 'object') continue
      const entry = item as Record<string, unknown>
      const text = typeof entry.text === 'string' ? sanitizeRecapText(entry.text, RECAP_LIMITS.milestone, options) : ''
      const at = isoOrNull(entry.at)
      if (text && at) milestones.push({ text, at })
    }
  }
  const dropped = typeof raw.droppedMilestones === 'number' && Number.isInteger(raw.droppedMilestones) && raw.droppedMilestones >= 0 ? raw.droppedMilestones : 0
  const recap: Recap = { task, now, nowAt: now ? isoOrNull(raw.nowAt) : null, milestones, droppedMilestones: dropped, updatedAt }
  if (kind === 'work' && raw.phase === 'review') recap.phase = 'review'
  return recap
}

/** Strict instant comparison; equal instants are fresh (B §4.3). */
export function recapIsStale(recap: Recap | null, lastWorkerEventAt: string | null): boolean {
  if (!lastWorkerEventAt) return false
  if (!recap) return true
  return Date.parse(lastWorkerEventAt) > Date.parse(recap.updatedAt)
}

/** Header status words a work can carry (D5). A group header carries the aggregate of its home works (G9). */
export type WorkStatusWord = 'RUNNING' | 'REVIEW' | 'BLOCKED' | 'FAILED' | 'WRAP-UP'

export type WorkerFactState = 'working' | 'finished' | 'blocked' | 'failed' | 'delivery_unconfirmed' | 'unknown'

export const STATUS_REASON_AWAITING = 'Awaiting dispatch'
export const STATUS_REASON_UNKNOWN = 'Worker state unknown'

/**
 * G9: one status for a group's header over its home works (status AND reason).
 * FAILED > BLOCKED > RUNNING > REVIEW across works (one work under review must
 * not hide another still executing); WRAP-UP only when every home work is
 * WRAP-UP; otherwise any unresolved work reads "Worker state unknown", and
 * works that only await their first dispatch read "Awaiting dispatch". A null
 * status is never read as success. No home works: null (no word at all).
 */
export function aggregateWorkStatus(works: ReadonlyArray<{ status: WorkStatusWord | null; statusReason: string | null }>): { status: WorkStatusWord | null; reason: string | null } | null {
  if (works.length === 0) return null
  for (const word of ['FAILED', 'BLOCKED', 'RUNNING', 'REVIEW'] as const) {
    if (works.some(work => work.status === word)) return { status: word, reason: null }
  }
  if (works.every(work => work.status === 'WRAP-UP')) return { status: 'WRAP-UP', reason: null }
  const unresolved = works.filter(work => work.status !== 'WRAP-UP')
  if (unresolved.every(work => work.status === null && work.statusReason === STATUS_REASON_AWAITING)) return { status: null, reason: STATUS_REASON_AWAITING }
  return { status: null, reason: STATUS_REASON_UNKNOWN }
}

/** The browser DTO of GET …/projects/:pid/free-works (D8, D17). No dispatch/completion/seat ids. */
export interface GopWorkWorker {
  agentId: string
  seat: string
  agentKey: string | null
  model: string | null
  state: WorkerFactState
  outcome: null | { outcome: 'complete' | 'failed'; failureCode: string | null; acceptedAt: string }
  dispatchedAt: string
}

export interface GopWork {
  workId: string
  label: string
  createdAt: string
  /** G1: the work's persisted home group; null = unbound (shown on the Ungrouped header, G7). */
  groupId: string | null
  recap: Recap | null
  /** Content hash of `recap` (R2-A); the browser echoes it as `baseEtag`. */
  recapEtag: string
  lastWorkerEventAt: string | null
  stale: boolean
  status: WorkStatusWord | null
  statusReason: string | null
  workers: GopWorkWorker[]
}

export interface GopManualGroup {
  groupId: string
  /** The group notes (G11), written by the browser and the orchestrator. */
  recap: Recap | null
  /** Content hash of `recap` (R2-A); the browser editor sends it back as `baseEtag`. */
  recapEtag: string
  agentIds: string[]
  lastWorkerEventAt: string | null
  /** Staleness of the group notes alone; the header combines it with the home works (G11). */
  stale: boolean
}

export interface GopWorksSnapshot {
  ok: true
  asOf: string
  recapAvailable: boolean
  works: GopWork[]
  manualGroups: GopManualGroup[]
}
