import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import {
  type BridgeContext,
  listPersonaSchedules,
  createPersonaSchedule,
  updatePersonaSchedule,
  enablePersonaSchedule,
  disablePersonaSchedule,
  deletePersonaSchedule,
  runPersonaScheduleNow,
  dutyInbox,
  dutyAssignments,
  type DutyAssignmentAction,
  nightLoop,
  type NightLoopAction,
  dutyPr,
  morningDigest,
} from '../api.js'
import { safeTool as safe } from '../tool-result.js'
import { createHash } from 'node:crypto'

const NIGHT_LOOP_ACTIONS = ['night_playbook', 'review_candidate', 'review_round', 'review_submit', 'smoke_execute', 'smoke_status', 'smoke_cancel', 'smoke_submit', 'assignment_supersede'] as const

// ONE tool, not four (§4.3): four CRUD tools would cost four prompt updates
// for one resource. Zod validates the argument SHAPE only — idempotency, the
// cap, the provider gate, immutability and the §4.4 role check all live on the
// server, one enforcement point each. REST error codes surface verbatim.
export const PersonaScheduleSchema = z.object({
  action: z.enum(['list', 'create', 'update', 'enable', 'disable', 'delete', 'run_now']).describe('Operation to perform. Create is idempotent on (personaId, projectId, daemonId, kind, atTime), or for kind=manual on (personaId, projectId, daemonId, duty); enabling is a deliberate second action, never folded into create/update. run_now queues one immediate run of an enabled schedule (202 = accepted, not started); it never waits for an offline machine and never retries.'),
  scheduleId:      z.string().min(1).optional().describe('Schedule id (required for update/enable/disable/delete/run_now)'),
  personaId:       z.string().min(1).optional().describe('Persona to run on schedule (required for create)'),
  projectId:       z.string().min(1).optional().describe('Target project (required for create)'),
  daemonId:        z.string().min(1).optional().describe('Machine to run on (required for create). Immutable: update with daemonId, personaId or projectId is refused (immutable_field) — to move a duty to another machine, create a replacement duty and disable the old one.'),
  duty:            z.string().min(1).max(2000).optional().describe('Task text, ≤2000 chars (required for create)'),
  kind:            z.enum(['daily', 'weekly', 'manual']).optional().describe("'daily', 'weekly' or 'manual' (required for create). manual means no clock; fire it with run_now, hooks or events. A manual duty takes no atTime, weekdays or retryOnDaemonOffline (400 clock_fields_forbidden_for_manual)."),
  atTime:          z.string().regex(/^\d{2}:\d{2}$/).optional().describe('HH:MM local wall clock (required for create when kind is daily or weekly; omit for manual)'),
  weekdays:        z.array(z.number().int().min(0).max(6)).optional().describe('0-6 (Sunday=0), required iff kind=weekly, rejected for daily and manual'),
  timezone:        z.string().min(1).optional().describe('IANA timezone (required for create)'),
  maxRuntimeMs:    z.number().int().min(1).optional().describe('Runtime deadline ms (default 900000)'),
  expectedBranchRef: z.string().nullable().optional().describe("Branch pin (create/update): the run only starts if the project checkout is on exactly this branch; otherwise it closes skipped/branch_mismatch and is never retried. Plain branch name (a leading refs/heads/ is stripped); null on update clears it."),
  model: z.string().nullable().optional().describe('Optional launch model pin; null clears to daemon default. The model must be a valid single-token id and offered by the daemon at dispatch time.'),
  quotaGateEnabled: z.unknown().optional().describe('Use bridge_flow apply quota_gate.set for an armed orchestrator; this legacy tool may refuse explicit values.'),
  guardrailMode: z.enum(['read_only_report', 'edit_worktree', 'custom']).optional().describe('Duty guardrail posture (create/update). Defaults to read_only_report. For armed orchestrator writes use bridge_flow apply guardrail.set.'),
  guardrailText: z.string().max(512).nullable().optional().describe('Custom guardrail text, required iff guardrailMode=custom (≤512 chars); null clears it.'),
  retryOnDaemonOffline: z.boolean().optional().describe('Opt in: if the machine is offline at fire time, wait for it and retry up to 5 times within 12 hours (create/update). The run shows phase retry_wait while waiting; it closes skipped/retry_window_expired or skipped/retry_exhausted_daemon_offline if the machine never returns.'),
  idempotencyKey: z.string().uuid().optional().describe('Stable UUID for run_now: repeating the same key returns the same run instead of queueing another'),
  assignmentId: z.string().uuid().optional().describe('run_now only: dispatch this claimed finding assignment to the granted fixer schedule (requires idempotencyKey and assignmentFence from bridge_duty_inbox assignment_claim). Reusing a key with a different assignment is refused.'),
  assignmentFence: z.number().int().min(1).optional().describe('run_now with assignmentId: the fence returned by assignment_claim'),
  night: z.object({ purpose: z.enum(['fixer', 'correction']), attemptKey: z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/) }).strict().optional().describe('run_now, night lead only (refused from anyone else): "fixer" for an assignment\'s first attempt, "correction" for a later one, with a new attemptKey per launch. A night lead may run only an assignment-bound eligible fixer.'),
  assignmentDecisionVersion: z.number().int().min(1).optional().describe('run_now with assignmentId: optional expected decisionVersion'),
  expectedVersion: z.number().int().min(1).optional().describe('update/enable/disable/delete: the schedule `version` you last read. When given, a schedule changed since then is refused with 409 configuration_conflict (the reply carries currentVersion) and nothing is written; re-read with list, then decide again.'),
  discardUnread: z.boolean().optional().describe('For delete only: set true only after the user confirms that unread duty results will be discarded. Never retry automatically with true.'),
})

export function registerPersonaScheduleTools(server: McpServer, ctx: BridgeContext): void {
  server.registerTool('bridge_morning_digest', {
    description: 'Read a bounded, retained project activity digest or inspect one scoped evidence item. This does not acknowledge results or authorize actions.',
    inputSchema: z.discriminatedUnion('action', [
      z.object({ action: z.literal('get'), timezone: z.string().min(1).max(128), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict(),
      z.object({ action: z.literal('evidence'), kind: z.enum(['duty_run','orch_todo','work_seat','free_outcome','approval','pull_request','verification','budget']), id: z.string().min(1).max(128) }).strict(),
    ]),
  }, params => safe(() => morningDigest(ctx, params)))
  server.tool(
    'bridge_duty_pr',
    'Inspect or exercise a duty PR policy. Only the author prepares; an independent project orchestrator submits evidence and publishes. Reconciliation is read-only. Use bridge_flow apply pr_policy.put to set a policy when Flow control is armed.',
    {
      action: z.enum(['status', 'prepare', 'submit_evidence', 'publish', 'reconcile', 'revoke']),
      scheduleId: z.string().min(1).max(256).optional().describe('The fixer duty (persona schedule) that owns the run. Required for revoke; for every other action it may be omitted and is then read from runId.'),
      runId: z.string().min(1).max(256).optional(),
      idempotencyKey: z.string().regex(DUTY_PR_KEY).optional().describe('prepare/publish: a new UUID per operation (repeat the same one only to retry the same operation). Any other 8-128 character key of A-Z a-z 0-9 _ . : - is mapped to one stable UUID for this action, schedule and run.'),
      expectedRevision: z.number().int().positive().optional(),
      evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
      evidence: z.record(z.unknown()).optional(),
    },
    params => safe(async () => {
      if (params.action !== 'revoke') requireParam(params.runId, 'runId')
      if (params.action === 'prepare' || params.action === 'publish') requireParam(params.idempotencyKey, 'idempotencyKey')
      if (params.action === 'submit_evidence') requireParam(params.evidence, 'evidence')
      if (params.action === 'publish') { requireParam(params.expectedRevision, 'expectedRevision'); requireParam(params.evidenceDigest, 'evidenceDigest') }
      const scheduleId: string = params.scheduleId !== undefined ? params.scheduleId
        : params.action === 'revoke' ? requireParam<string>(undefined, 'scheduleId') : await scheduleOfRun(ctx, params.runId as string)
      const idempotencyKey = params.idempotencyKey === undefined ? undefined : dutyPrKey(params.action, scheduleId, params.runId ?? '', params.idempotencyKey)
      return dutyPr(ctx, params.action, scheduleId, { ...params, idempotencyKey })
    }),
  )
  server.tool(
    'bridge_duty_inbox',
    'List or inspect retained duty results for this project without consuming them; explicitly acknowledge only reviewed run IDs. Ack records receipt, not authorization to act. ' +
    'Finding assignments: assignment_propose resolves a sealed result (runId) into assignments; assignment_list returns them in deterministic triage order; assignment_get inspects one; assignment_accept names a fixer schedule whose human PR grant accepts assignments; assignment_dismiss records a reason; assignment_claim leases the triage head (orchestrator only) and returns the fence to pass to bridge_persona_schedule run_now. ' +
    'assignment_context (a fixer duty run, runId = its own run) reads the one sanitized finding it was dispatched for. ' +
    'Night loop: night_playbook (current night lead only) returns the procedure to follow; review_candidate (runId) shows a closed fixer run\'s candidate, its review round, recorded smoke proofs and failedCandidateSmoke (the latest failed required smoke bound to this exact candidate, with bounded UNTRUSTED failure diagnostics). A lead reads failure here and goes to assignment_supersede; it never calls the verifier-only smoke_status or smoke_cancel; review_round (runId, reviews) records the sealed reviews of that candidate and returns the server-derived verdict (each review also needs its own review_submit result). Reviewers count toward the required distinct reviewer pairs only with a known agent AND an explicit model, so spawn every reviewer with an explicit model (bridge_spawn_worker model); a refusal reviewer_diversity_insufficient lists, per reviewer seat, why it was not counted (agent_unknown, model_missing, model_default, duplicate_pair); review_submit (runId, workId, seat, verdict, baseSha, headSha, report) is called by each REVIEWER to record its own candidate-bound verdict and report BEFORE it seals; smoke_execute (runId, workId, seat) starts daemon execution; smoke_status (executionId, verifier only, exact owning spawn) reads its state and receipt digest; failed status includes bounded UNTRUSTED daemon diagnostics in failure (phase/step, exit/timeout, excerpt), never a success signal; smoke_cancel (executionId, verifier only, exact owning spawn) requests cancellation. Once status is succeeded, the independent verifier decides whether to seal complete (bridge_complete_free_task), then calls smoke_submit (runId, workId, seat, executionId, receiptDigest). For an explicitly configured panel-reported policy only, smoke_submit can instead take manifestPath. Smoke order: trigger daemon execution, inspect its result and if it PASSES seal your own task complete (bridge_complete_free_task), then smoke_submit the daemon reference, and the orchestrator confirms the proof is recorded (review_candidate shows it) before retiring the verifier. The two orders differ on purpose: a reviewer submits then seals, a smoke verifier seals then submits. A smoke_submit refused with smoke_verifier_not_sealed (next: seal_complete_then_resubmit) recorded nothing and is recoverable on the same panel: seal complete, then submit again with the same arguments; never seal failed because a submit was early. smoke_verifier_failed (next: dispatch_fresh_verifier) means that verifier sealed without complete and cannot provide the proof, so dispatch a fresh verifier; assignment_supersede (assignmentId) fences a closed attempt whose review round requested changes, or an approved round followed by a failed required smoke of that exact candidate, so a correction can be claimed with the failure note and fresh reviews plus smoke. Seating reviewers and the smoke verifier: an interactive orchestrator needs NO night fields. Spawn each with role reviewer (smoke verifier: executor) and an explicit model, create one bridge_work per seat, and bridge_dispatch_brief with seatBinding {workId, seat}; the server derives judges from the one assigned PR chain you own (review_candidate shows candidate.authorWorkId), or refuses review_judges_required when you own several, in which case pass seatBinding.judges:[authorWorkId]. A seat dispatched without that relation can never submit.',
    {
      action: z.enum(['list', 'get', 'ack', 'assignment_propose', 'assignment_list', 'assignment_get', 'assignment_accept', 'assignment_dismiss', 'assignment_claim', 'assignment_context', 'night_playbook', 'review_candidate', 'review_round', 'review_submit', 'smoke_execute', 'smoke_status', 'smoke_cancel', 'smoke_submit', 'assignment_supersede']),
      runId: z.string().min(1).max(512).optional().describe('Duty run id (get/ack; assignment_propose: the sealed source run; assignment_context: your own run)'),
      state: z.enum(['unread', 'history']).optional(),
      limit: z.number().int().min(1).max(25).optional(),
      cursor: z.string().max(2048).optional(),
      assignmentId: z.string().uuid().optional().describe('Assignment id (assignment_get/accept/dismiss/claim)'),
      expectedDecisionVersion: z.number().int().min(1).optional().describe('Current decisionVersion of the assignment (accept/dismiss/claim); a stale value is refused'),
      fixerScheduleId: z.string().uuid().optional().describe('assignment_accept: the granted fixer schedule'),
      reason: z.string().min(1).max(512).optional().describe('assignment_dismiss (required) / assignment_accept (optional) decision reason'),
      assignmentState: z.enum(['open', 'all']).optional().describe('assignment_list filter (default open)'),
      reviews: z.array(z.object({ workId: z.string().min(1).max(128), seat: z.string().min(1).max(256) }).strict()).min(2).max(16).optional().describe('review_round: one {workId, seat} per sealed review of the candidate (each review is its own work; reviewers must have been spawned with an explicit model)'),
      workId: z.string().min(1).max(128).optional().describe('review_submit / smoke_submit: the work your seat belongs to'),
      seat: z.string().min(1).max(256).optional().describe('review_submit / smoke_submit: your seat name'),
      verdict: z.enum(['clean', 'changes_requested']).optional().describe('review_submit: your verdict on the exact candidate ("clean" only if there is no blocker)'),
      baseSha: z.string().regex(/^[a-f0-9]{40}$/).optional().describe('review_submit: the candidate baseSha you reviewed'),
      headSha: z.string().regex(/^[a-f0-9]{40}$/).optional().describe('review_submit: the candidate headSha you reviewed'),
      report: z.string().min(1).max(4096).optional().describe('review_submit: your review report (what you checked, blockers if any; no absolute host paths)'),
      executionId: z.string().uuid().optional().describe('smoke_status / smoke_cancel / smoke_submit: server-issued execution id'),
      receiptDigest: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('smoke_submit: daemon receipt digest from smoke_status'),
      manifestPath: z.string().min(1).max(512).optional().describe('smoke_submit: relative path of the manifest JSON the smoke runner wrote (inside your working directory)'),
    },
    params => safe(() => (NIGHT_LOOP_ACTIONS as readonly string[]).includes(params.action)
      ? nightLoop(ctx, params.action as NightLoopAction, params)
      : params.action.startsWith('assignment_')
        ? dutyAssignments(ctx, params.action as DutyAssignmentAction, params)
        : dutyInbox(ctx, params.action as 'list' | 'get' | 'ack', params)),
  )
  server.tool(
    'bridge_persona_schedule',
    'Manage scheduled personas — a single tool for list/create/update/enable/disable/delete/run_now of recurring persona duties. ' +
    'Write actions require an orchestrator-role panel; the server enforces it. Create always yields an ENABLED=false schedule; arming is the separate enable action. ' +
    'Update never changes daemonId/personaId/projectId: supplying any of them is refused with immutable_field and nothing is changed. ' +
    'Create/update accept model: a per-schedule launch pin; null uses the daemon default, and an unavailable pin skips the run. guardrailMode defaults to read_only_report. Armed orchestrators use bridge_flow apply for guardrail, quota, trigger and subscription changes; list includes lineageId and quotaGateEnabled and validated quotaAdmission on recent runs, plus structural webhook and internal subscription settings. Schedule writes return wiringWarnings if the text cites a physical schedule ID from its own lineage.',
    PersonaScheduleSchema.shape,
    (params) => safe(async () => {
      switch (params.action) {
        case 'list':
          return listPersonaSchedules(ctx, params.projectId ? { projectId: params.projectId } : undefined)
        case 'create':
          return createPersonaSchedule(ctx, {
            personaId: requireParam(params.personaId, 'personaId'),
            projectId: requireParam(params.projectId, 'projectId'),
            daemonId: requireParam(params.daemonId, 'daemonId'),
            duty: requireParam(params.duty, 'duty'),
            ...clockForCreate(requireParam(params.kind, 'kind'), params.atTime),
            timezone: requireParam(params.timezone, 'timezone'),
            ...(params.weekdays !== undefined ? { weekdays: params.weekdays } : {}),
            ...(params.maxRuntimeMs !== undefined ? { maxRuntimeMs: params.maxRuntimeMs } : {}),
            ...(params.retryOnDaemonOffline !== undefined ? { retryOnDaemonOffline: params.retryOnDaemonOffline } : {}),
            ...(params.expectedBranchRef !== undefined ? { expectedBranchRef: params.expectedBranchRef } : {}),
            ...(params.model !== undefined ? { model: params.model } : {}),
            ...(params.quotaGateEnabled !== undefined ? { quotaGateEnabled: params.quotaGateEnabled } : {}),
            ...(params.guardrailMode !== undefined ? { guardrailMode: params.guardrailMode } : {}),
            ...(params.guardrailText !== undefined ? { guardrailText: params.guardrailText } : {}),
          })
        case 'update':
          // Identity is immutable (server IMMUTABLE_SCHEDULE_FIELDS). Refuse it
          // explicitly instead of silently dropping it from the PATCH body.
          rejectImmutableUpdate(params)
          return updatePersonaSchedule(ctx, requireParam(params.scheduleId, 'scheduleId'), {
            ...(params.duty !== undefined ? { duty: params.duty } : {}),
            ...(params.kind !== undefined ? { kind: params.kind } : {}),
            ...(params.atTime !== undefined ? { atTime: params.atTime } : {}),
            ...(params.weekdays !== undefined ? { weekdays: params.weekdays } : {}),
            ...(params.timezone !== undefined ? { timezone: params.timezone } : {}),
            ...(params.maxRuntimeMs !== undefined ? { maxRuntimeMs: params.maxRuntimeMs } : {}),
            ...(params.expectedBranchRef !== undefined ? { expectedBranchRef: params.expectedBranchRef } : {}),
            ...(params.model !== undefined ? { model: params.model } : {}),
            ...(params.retryOnDaemonOffline !== undefined ? { retryOnDaemonOffline: params.retryOnDaemonOffline } : {}),
            ...(params.quotaGateEnabled !== undefined ? { quotaGateEnabled: params.quotaGateEnabled } : {}),
            ...(params.guardrailMode !== undefined ? { guardrailMode: params.guardrailMode } : {}),
            ...(params.guardrailText !== undefined ? { guardrailText: params.guardrailText } : {}),
            ...(params.expectedVersion !== undefined ? { expectedVersion: params.expectedVersion } : {}),
          })
        case 'enable':
          return enablePersonaSchedule(ctx, requireParam(params.scheduleId, 'scheduleId'), params.expectedVersion)
        case 'disable':
          return disablePersonaSchedule(ctx, requireParam(params.scheduleId, 'scheduleId'), params.expectedVersion)
        case 'delete':
          return deletePersonaSchedule(ctx, requireParam(params.scheduleId, 'scheduleId'), params.discardUnread === true, params.expectedVersion)
        case 'run_now':
          return runPersonaScheduleNow(ctx, requireParam(params.scheduleId, 'scheduleId'), params.idempotencyKey,
            params.assignmentId !== undefined ? { assignmentId: params.assignmentId, assignmentFence: requireParam(params.assignmentFence, 'assignmentFence'), ...(params.assignmentDecisionVersion !== undefined ? { assignmentDecisionVersion: params.assignmentDecisionVersion } : {}) } : undefined,
            params.night)
      }
    }),
  )
}

const UUID_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** A UUID, or the attempt-key alphabet the night playbook teaches (FIX-E4 E19: a lead built `g11-publish-…`). */
const DUTY_PR_KEY = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Za-z0-9_.:-]{8,128})$/i
/** A UUID passes unchanged (lowercased, as the server compares it). Any other key becomes one name-based UUID scoped to
 * this action, schedule and run: retrying with the same key still repeats the same operation, and the same string can
 * never collide with a different operation. */
export function dutyPrKey(action: string, scheduleId: string, runId: string, key: string): string {
  if (UUID_KEY.test(key)) return key.toLowerCase()
  const h = createHash('sha256').update(`bridge_duty_pr:v1\0${action}\0${scheduleId}\0${runId}\0${key}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`
}
/** FIX-E4 E16: the schedule that owns a duty run, from the server's own candidate record. A run the caller cannot read
 * leaves scheduleId as the caller's own missing argument, never a guess. */
async function scheduleOfRun(ctx: BridgeContext, runId: string): Promise<string> {
  let scheduleId: unknown
  try { scheduleId = (await nightLoop(ctx, 'review_candidate', { runId }))['scheduleId'] } catch { scheduleId = undefined }
  if (typeof scheduleId !== 'string' || !scheduleId) throw new Error('missing required argument: scheduleId (it could not be read from runId; pass the fixer schedule that owns the run)')
  return scheduleId
}

/** A clock kind needs atTime; a manual duty has none, and any it is given is
 * passed through so the server refuses it (never silently dropped). */
function clockForCreate(kind: 'daily' | 'weekly' | 'manual', atTime: string | undefined): { kind: 'daily' | 'weekly' | 'manual'; atTime?: string } {
  if (kind === 'manual') return atTime === undefined ? { kind } : { kind, atTime }
  return { kind, atTime: requireParam(atTime, 'atTime') }
}

/** Immutable schedule identity a caller may try to change through update. */
export const IMMUTABLE_UPDATE_ARGUMENTS = ['daemonId', 'personaId', 'projectId'] as const
function rejectImmutableUpdate(params: Partial<Record<(typeof IMMUTABLE_UPDATE_ARGUMENTS)[number], unknown>>): void {
  const supplied = IMMUTABLE_UPDATE_ARGUMENTS.filter(name => params[name] !== undefined)
  if (supplied.length) {
    throw new Error(`immutable_field: ${supplied.join(', ')} cannot be changed by update; the schedule was not modified. To run this duty on another machine or for another persona/project, create a replacement duty and disable this one.`)
  }
}

function requireParam<T>(value: T | undefined, name: string): T {
  if (value === undefined || value === null) {
    throw new Error(`missing required argument: ${name}`)
  }
  return value
}
