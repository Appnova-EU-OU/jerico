/** Contract for the derived Flow rule view. This is not a persisted flow graph. */
export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical'
export type RuleWhen =
  | { kind: 'schedule'; cadence: 'daily' | 'weekly'; atTime: string; weekdays: number[]; timezone: string }
  | { kind: 'github_workflow_completed'; repo: string; conclusions: string[]; workflows: string[]; branches: string[] }
  | { kind: 'webhook'; authMode: 'hmac' | 'bearer' | 'url_token'; label: string }
  | { kind: 'manual' }
  | { kind: 'project_findings'; scope: 'project' }
  | { kind: 'orch_run_terminal'; scope: 'project'; includePartial: boolean }
export type RuleRun =
  | { kind: 'persona'; personaId: string; machineId: string; task: string; mode: 'read' | 'write' }
  | { kind: 'clash'; schemaId: string; task: string; machineId: string; reconcile: 'lead'; outcome: 'auto' }
export type RuleThen =
  | { kind: 'keep_report_digest' }
  | { kind: 'review_findings_then_fixer_pr'; fixerDutyId: string; severities: Severity[] }
  | { kind: 'project_reader_checks_findings' }
  | { kind: 'orch_terminal_reader' }
export type NeedsYouItem = { kind: 'enable_duty' | 'connect_webhook' | 'enable_trigger' | 'grant_pr_consent' | 'review_findings' | 'resolve_configuration'; detail: string }
export type RuleStatus = 'on' | 'off' | 'unavailable'
export interface Rule { id: string; when: RuleWhen; run: RuleRun; then: RuleThen[]; status: RuleStatus; needsYou: NeedsYouItem[] }

/** Each step denotes one existing write. IDs/revisions are read back before dependent steps. */
export type RulePlanStep =
  | { kind: 'create_duty_off'; projectId: string; run: RuleRun; when: RuleWhen }
  | { kind: 'enable_duty'; dutyId: string; expectedVersion: number }
  | { kind: 'add_trigger'; dutyId: string; when: Extract<RuleWhen, { kind: 'github_workflow_completed' | 'webhook' }>; cooldownSeconds: number; maxRunsPerDay: number }
  | { kind: 'enable_trigger'; dutyId: string; triggerId: string; expectedVersion: number }
  | { kind: 'add_subscription'; dutyId: string; sourceKind: 'duty_run_findings' | 'orch_run_terminal'; includePartial: boolean; cooldownSeconds: number; maxRunsPerDay: number }
  | { kind: 'enable_subscription'; dutyId: string; subscriptionId: string; expectedConfigVersion: number }
  | { kind: 'grant_pr_consent'; dutyId: string; expectedGeneration: number; repositoryName: string; baseRef: string; sourceDutyIds: string[]; sourceKinds: ('root' | 'webhook')[]; severities: Severity[]; acknowledgeGuardrails: boolean; acknowledgeAutomation: boolean }

export interface ClashScheduleRequest { schemaId: string; task: string; machineId: string; reconcile: 'lead'; outcome: 'auto'; when: RuleWhen; lead: { agentKey: string; model: string }; caps: { maxSeats: number; maxRuntimeMinutes: number } }
export interface ClashScheduleResponse { dutyId: string; version: number; enabled: boolean; config: ClashScheduleRequest }
export type ClashSeatAnswer = { status: 'findings' | 'no_findings' | 'blocked'; summary: string; findings: Array<{ title: string; severity: Severity; evidence: string; location?: string }>; recommendedAction?: string; limitations?: string }
export type ClashSeatOutcome = { seatId: string; agentKey: string; model: string; status: 'pending' | 'sealed' | 'failed'; reportRef: string | null; answer: ClashSeatAnswer | null }
export type ClashDisagreement = { topic: string; resolution: string | null }
export type ClashAssignmentState = 'proposed' | 'accepted' | 'assigned' | 'published' | 'dismissed' | 'expired' | 'blocked'
/** `code` is the recorded hand-off to the existing finding-assignment path: its id and the assignment's real current state, never a PR claim. */
export type ClashChosenOutcome = { kind: 'report'; reportRef: string } | { kind: 'findings'; findingCount: number } | { kind: 'code'; assignmentId: string; assignmentState: ClashAssignmentState } | { kind: 'pr'; prUrl: string } | { kind: 'pending' }
export type ClashPhase = 'scheduled' | 'launching' | 'running' | 'reconciling' | 'complete' | 'incomplete' | 'failed'
export type ClashIncompleteReason = 'seat_missing' | 'seat_failed' | 'seat_unsealed' | 'brief_mismatch' | 'lead_unavailable' | 'quota_refused' | 'project_unavailable' | 'scope_unverified' | 'provider_unsupported' | 'capacity_exceeded' | 'deadline_expired' | 'schema_invalid' | 'outcome_unavailable' | 'kickoff_unconfirmed' | 'seat_provenance_mismatch' | 'worktree_cwd_capability_unavailable'
export type ClashPublicationState = 'preparing' | 'no_changes' | 'awaiting_evidence' | 'ready' | 'push_pending' | 'pushed' | 'pr_pending' | 'uncertain' | 'blocked' | 'revoked'
export type ClashPublication = { state: ClashPublicationState; prUrl: null } | { state: 'opened'; prUrl: string }
export interface ClashRunResponse { runId: string; dutyId: string; seats: ClashSeatOutcome[]; disagreements: ClashDisagreement[]; chosenOutcome: ClashChosenOutcome; phase: ClashPhase; incompleteReasons: ClashIncompleteReason[]; reportRef: string | null; publication: ClashPublication | null }

// All guards are pure structural checks. Server authority, eligibility and endpoint
// validation remain separate; no guard grants permission or executes a step.
type Guard = (value: unknown) => boolean
const str = (max: number): Guard => v => typeof v === 'string' && v.trim().length > 0 && v.length <= max
const id = str(128), text = str(2000), short = str(256)
const bool: Guard = v => typeof v === 'boolean'
const integer = (min: number, max: number): Guard => v => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max
const one = (...values: unknown[]): Guard => v => values.includes(v)
const nullable = (g: Guard): Guard => v => v === null || g(v)
const array = (g: Guard, max: number, min = 0): Guard => v => Array.isArray(v) && v.length >= min && v.length <= max && v.every(g)
const obj = (fields: Record<string, Guard>): Guard => v => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const o = v as Record<string, unknown>, keys = Object.keys(fields)
  return Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k) && fields[k]!(o[k]))
}
const union = (...guards: Guard[]): Guard => v => guards.some(g => g(v))
const literal = (kind: string, fields: Record<string, Guard> = {}): Guard => obj({ kind: one(kind), ...fields })
const severity = one('info', 'low', 'medium', 'high', 'critical')
const severityList = array(severity, 5, 1)
const projectSource = one('duty_run_findings', 'orch_run_terminal')
const limits = { cooldownSeconds: integer(60, 86400), maxRunsPerDay: integer(1, 24) }
const schedule: Guard = v => {
  if (!obj({ kind: one('schedule'), cadence: one('daily', 'weekly'), atTime: v => typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v), weekdays: array(integer(0, 6), 7), timezone: str(128) })(v)) return false
  const o = v as { cadence: string; weekdays: number[] }
  return new Set(o.weekdays).size === o.weekdays.length && (o.cadence === 'weekly' ? o.weekdays.length > 0 : o.weekdays.length === 0)
}
const github = literal('github_workflow_completed', { repo: short, conclusions: array(short, 20), workflows: array(short, 20), branches: array(short, 20) })
const webhook = literal('webhook', { authMode: one('hmac', 'bearer', 'url_token'), label: str(80) })
const when = union(schedule, github, webhook, literal('manual'), literal('project_findings', { scope: one('project') }), literal('orch_run_terminal', { scope: one('project'), includePartial: bool }))
const run = union(literal('persona', { personaId: id, machineId: id, task: text, mode: one('read', 'write') }), literal('clash', { schemaId: id, task: text, machineId: id, reconcile: one('lead'), outcome: one('auto') }))
const then = union(literal('keep_report_digest'), literal('review_findings_then_fixer_pr', { fixerDutyId: id, severities: severityList }), literal('project_reader_checks_findings'), literal('orch_terminal_reader'))
const needsYou = obj({ kind: one('enable_duty', 'connect_webhook', 'enable_trigger', 'grant_pr_consent', 'review_findings', 'resolve_configuration'), detail: str(480) })
const plan = union(
  literal('create_duty_off', { projectId: id, run, when }),
  literal('enable_duty', { dutyId: id, expectedVersion: integer(0, Number.MAX_SAFE_INTEGER) }),
  literal('add_trigger', { dutyId: id, when: union(github, webhook), ...limits }),
  literal('enable_trigger', { dutyId: id, triggerId: id, expectedVersion: integer(0, Number.MAX_SAFE_INTEGER) }),
  v => obj({ kind: one('add_subscription'), dutyId: id, sourceKind: projectSource, includePartial: bool, ...limits })(v) && ((v as { sourceKind: string; includePartial: boolean }).sourceKind === 'orch_run_terminal' || !(v as { includePartial: boolean }).includePartial),
  literal('enable_subscription', { dutyId: id, subscriptionId: id, expectedConfigVersion: integer(0, Number.MAX_SAFE_INTEGER) }),
  literal('grant_pr_consent', { dutyId: id, expectedGeneration: integer(0, Number.MAX_SAFE_INTEGER), repositoryName: short, baseRef: short, sourceDutyIds: array(id, 100, 1), sourceKinds: array(one('root', 'webhook'), 2, 1), severities: severityList, acknowledgeGuardrails: bool, acknowledgeAutomation: bool }),
)
const clashConfig = obj({ schemaId: id, task: text, machineId: id, reconcile: one('lead'), outcome: one('auto'), when, lead: obj({ agentKey: id, model: id }), caps: obj({ maxSeats: integer(2, 100), maxRuntimeMinutes: integer(1, 1440) }) })
const clashPhase = one('scheduled', 'launching', 'running', 'reconciling', 'complete', 'incomplete', 'failed')
const incompleteReason = one('seat_missing', 'seat_failed', 'seat_unsealed', 'brief_mismatch', 'lead_unavailable', 'quota_refused', 'project_unavailable', 'scope_unverified', 'provider_unsupported', 'capacity_exceeded', 'deadline_expired', 'schema_invalid', 'outcome_unavailable', 'kickoff_unconfirmed', 'seat_provenance_mismatch', 'worktree_cwd_capability_unavailable')
/**
 * A report reference is either a server-owned API path (`/api/...`) or a repository-relative path. It is the ONE
 * validator for writes and reads: never an absolute host path (POSIX or Windows), a drive letter, a backslash, a
 * `.`/`..` segment or an empty segment, and never longer than the contract bound.
 */
export const CLASH_REPORT_REF_MAX = 256
export const isClashReportRef = (v: unknown): v is string => {
  if (typeof v !== 'string' || v.length < 1 || v.length > CLASH_REPORT_REF_MAX) return false
  const segments = (path: string) => path.split('/').every(segment => segment.length > 0 && segment !== '.' && segment !== '..' && /^[A-Za-z0-9_.-]+$/.test(segment))
  if (v.startsWith('/')) return v.startsWith('/api/') && segments(v.slice(1))
  return segments(v)
}
const clashReportRef: Guard = isClashReportRef
const reportPath: Guard = v => typeof v === 'string' && v.length <= 2048 && /^\/api\/[A-Za-z0-9_./-]+$/.test(v) && !v.includes('..')
const prUrl: Guard = v => typeof v === 'string' && v.length <= 2048 && /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*$/.test(v)
const publication = union(obj({ state: one('opened'), prUrl }), obj({ state: one('preparing', 'no_changes', 'awaiting_evidence', 'ready', 'push_pending', 'pushed', 'pr_pending', 'uncertain', 'blocked', 'revoked'), prUrl: one(null) }))
const answerFinding: Guard = v => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const o = v as Record<string, unknown>, keys = Object.keys(o)
  return keys.every(k => ['title', 'severity', 'evidence', 'location'].includes(k)) && str(200)(o['title']) && severity(o['severity']) && str(1000)(o['evidence']) && (o['location'] === undefined || str(300)(o['location']))
}
const seatAnswer: Guard = v => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const o = v as Record<string, unknown>
  return Object.keys(o).every(k => ['status', 'summary', 'findings', 'recommendedAction', 'limitations'].includes(k)) && one('findings', 'no_findings', 'blocked')(o['status']) && str(480)(o['summary'])
    && array(answerFinding, 20)(o['findings']) && (o['recommendedAction'] === undefined || str(480)(o['recommendedAction'])) && (o['limitations'] === undefined || str(480)(o['limitations']))
}
const seat = obj({ seatId: id, agentKey: id, model: id, status: one('pending', 'sealed', 'failed'), reportRef: nullable(clashReportRef), answer: nullable(seatAnswer) })
const disagreement = obj({ topic: str(480), resolution: nullable(str(2000)) })
const chosen = union(literal('report', { reportRef: short }), literal('findings', { findingCount: integer(0, 20) }), literal('code', { assignmentId: id, assignmentState: one('proposed', 'accepted', 'assigned', 'published', 'dismissed', 'expired', 'blocked') }), literal('pr', { prUrl: str(2048) }), literal('pending'))
export const isRuleWhen = (v: unknown): v is RuleWhen => when(v)
export const isRuleRun = (v: unknown): v is RuleRun => run(v)
export const isRuleThen = (v: unknown): v is RuleThen => then(v)
export const isNeedsYouItem = (v: unknown): v is NeedsYouItem => needsYou(v)
export const isRule = (v: unknown): v is Rule => obj({ id, when, run, then: array(then, 4), status: one('on', 'off', 'unavailable'), needsYou: array(needsYou, 100) })(v)
export const isRulePlanStep = (v: unknown): v is RulePlanStep => plan(v)
export const isClashScheduleRequest = (v: unknown): v is ClashScheduleRequest => clashConfig(v)
export const isClashScheduleResponse = (v: unknown): v is ClashScheduleResponse => obj({ dutyId: id, version: integer(0, Number.MAX_SAFE_INTEGER), enabled: bool, config: clashConfig })(v)
export const isClashSeatOutcome = (v: unknown): v is ClashSeatOutcome => seat(v)
export const isClashDisagreement = (v: unknown): v is ClashDisagreement => disagreement(v)
export const isClashChosenOutcome = (v: unknown): v is ClashChosenOutcome => chosen(v)
export const isClashRunResponse = (v: unknown): v is ClashRunResponse => {
  if (!obj({ runId: id, dutyId: id, seats: array(seat, 100), disagreements: array(disagreement, 100), chosenOutcome: chosen, phase: clashPhase, incompleteReasons: array(incompleteReason, 20), reportRef: nullable(reportPath), publication: nullable(publication) })(v)) return false
  const r = v as ClashRunResponse
  if (r.phase === 'incomplete' && r.incompleteReasons.length === 0) return false
  if (r.chosenOutcome.kind === 'report' && r.chosenOutcome.reportRef !== r.reportRef) return false
  if (r.chosenOutcome.kind === 'pr' && (r.publication?.state !== 'opened' || r.publication.prUrl !== r.chosenOutcome.prUrl)) return false
  return true
}
