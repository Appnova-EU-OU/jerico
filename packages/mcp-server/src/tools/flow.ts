import { validPipelineLiveFailures } from '@jerico/shared'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { BridgeApiError, request, type BridgeContext, workspacePath } from '../api.js'
import { safeTool } from '../tool-result.js'

const id = z.string().min(1).max(256)
const revision = z.number().int().positive()
const nonnegative = z.number().int().min(0)
const limits = { cooldownSeconds: z.number().int().min(60).max(86400), maxRunsPerDay: z.number().int().min(1).max(24) }
const githubConfig = z.object({ repo: z.string().min(1), conclusions: z.array(z.enum(['failure','timed_out','startup_failure','cancelled','action_required'])).optional(), workflows: z.array(z.string()).optional(), branches: z.array(z.string()).optional() }).strict()
const genericConfig = z.object({ authMode: z.enum(['hmac','bearer','url_token']), label: z.string().min(1).max(80).optional() }).strict()
const patchConfig = z.union([githubConfig, genericConfig, z.object({ label: z.string().min(1).max(80) }).strict()])
const sourceKind = z.enum(['duty_run_findings','orch_run_terminal'])
const severity = z.enum(['info','low','medium','high','critical'])
const apply = <O extends string, T extends z.ZodRawShape>(op: O, fields: T) => z.object({ op: z.literal(op), ...fields }).strict()
const schedule = { scheduleId: id }
const trigger = { ...schedule, triggerId: id, expectedVersion: revision }
const subscription = { ...schedule, subscriptionId: id, expectedVersion: revision }

const FlowApplySchema = z.discriminatedUnion('op', [
    apply('trigger.create', { ...schedule, source: z.enum(['github_workflow_run','generic_webhook']), config: z.union([githubConfig, genericConfig]), cooldownSeconds: limits.cooldownSeconds.optional(), maxRunsPerDay: limits.maxRunsPerDay.optional() }),
    apply('trigger.patch', { ...trigger, config: patchConfig.optional(), cooldownSeconds: limits.cooldownSeconds.optional(), maxRunsPerDay: limits.maxRunsPerDay.optional() }),
    apply('trigger.enable', trigger), apply('trigger.disable', trigger), apply('trigger.rotate_secret', trigger), apply('trigger.delete', trigger),
    apply('subscription.create', { ...schedule, sourceKind, includePartial: z.boolean(), ...limits }),
    apply('subscription.patch', { ...subscription, includePartial: z.boolean(), ...limits }),
    apply('subscription.enable', subscription), apply('subscription.disable', subscription), apply('subscription.delete', subscription),
    apply('replacement.create', { ...schedule, daemonId: id, expectedVersion: revision })
      .describe('Create the replacement of one duty on another attached machine. It starts off. Internal subscriptions and the brief, roster and lead of a group run are copied; the subscriptions stay off until the replacement is enabled. Webhook triggers, posture, quota consent and pull request grants are not copied. A move back to a machine the duty already ran on is refused (machine_replacement_return_unsupported). Moving every duty of a machine at once is for the workspace owner only, in the browser. While such a move is unfinished, inspect shows it as view.machineMove and changes to its duties are refused with machine_replacement_in_progress; report that to the owner.'),
    apply('pr_policy.put', { ...schedule, expectedGeneration: nonnegative, repositoryName: z.string().min(1), baseRef: z.string().min(1), acknowledgeGuardrails: z.boolean(), acknowledgeAutomation: z.boolean(), assignmentConsent: z.object({ acceptsAssignments: z.boolean(), sourceScheduleIds: z.array(id), sourceKinds: z.array(z.enum(['root','event'])), eligibleSeverities: z.array(severity) }).strict().optional() }),
    apply('digest.policy', { enabled: z.boolean(), timezone: z.string().min(1), expectedGeneration: revision.nullable() }),
    apply('digest.agent_mark', { emissionId: id, kind: z.enum(['reviewed','dismissed','restore']) }),
    apply('quorum.confirm', { proposalId: id }), apply('allowance.create', { workId: id }),
    apply('clash_schedule.create', { schemaId: id, task: z.string().min(1).max(2000), machineId: id, reconcile: z.literal('lead'), outcome: z.literal('auto'), when: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('schedule'), cadence: z.enum(['daily','weekly']), atTime: z.string(), weekdays: z.array(z.number().int().min(0).max(6)), timezone: z.string() }).strict(),
      z.object({ kind: z.literal('manual') }).strict(),
      z.object({ kind: z.literal('github_workflow_completed'), repo: id, conclusions: z.array(z.string()), workflows: z.array(z.string()), branches: z.array(z.string()) }).strict(),
      z.object({ kind: z.literal('webhook'), authMode: z.enum(['hmac','bearer','url_token']), label: z.string().min(1).max(80) }).strict(),
      z.object({ kind: z.literal('project_findings'), scope: z.literal('project') }).strict(),
      z.object({ kind: z.literal('orch_run_terminal'), scope: z.literal('project'), includePartial: z.boolean() }).strict(),
    ]), lead: z.object({ agentKey: z.string().min(1), model: z.string().min(1) }).strict(), caps: z.object({ maxSeats: z.number().int().min(2).max(100), maxRuntimeMinutes: z.number().int().min(1).max(1440) }).strict() }),
    apply('guardrail.set', { ...schedule, expectedVersion: revision, guardrailMode: z.enum(['read_only_report','edit_worktree','custom']), guardrailText: z.string().max(512).nullable().optional() }),
    apply('quota_gate.set', { ...schedule, expectedVersion: revision, quotaGateEnabled: z.boolean() }),
    apply('night_lead.set', { expectedGeneration: nonnegative, policy: z.object({ enabled: z.boolean(), timezone: z.string().min(1), windowStart: z.string().regex(/^\d{2}:\d{2}$/), windowEnd: z.string().regex(/^\d{2}:\d{2}$/), daemonId: id, agentKey: z.enum(['claude','codex']), model: z.string().nullable(), eligibleSeverities: z.array(severity), eligibleFixerScheduleIds: z.array(id), maxAssignments: nonnegative, maxWorkers: nonnegative, maxCorrections: nonnegative }).strict() }),
    apply('schedule.operator_release', { ...schedule, expectedVersion: revision }),
    apply('machine.attach', { daemonId: id }), apply('machine.detach', { daemonId: id }),
    apply('pipeline_policy.put', { expectedGeneration: nonnegative, policy: z.unknown() }),
    apply('pipeline_policy.arm', { expectedGeneration: revision }),
    apply('pipeline_run.start', { issueNumber: z.number().int().positive(), publish: z.boolean().optional() }),
    apply('pipeline_run.attest_live', { runId: id, fence: revision, head: z.string(), criteria: z.array(z.string()), isolated: z.boolean(), outcome: z.enum(['passed','infra_failed','candidate_failed']), failures: z.array(z.object({ criterion: z.string().min(1).max(256), evidence: z.string().min(1).max(1000) }).strict()).max(10).refine(validPipelineLiveFailures, 'live_evidence_invalid').optional() }),
    apply('pipeline_run.cancel', { runId: id }),
  ])

export const FlowSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('inspect'), timezone: z.string().min(1).max(128) }).strict(),
  z.object({ action: z.literal('stop_all') }).strict(),
  z.object({ action: z.literal('audit'), cursor: z.string().min(1).max(512).optional(), workspaceCursor: z.string().min(1).max(512).optional() }).strict(),
  z.object({ action: z.literal('apply'), request: FlowApplySchema }).strict(),
  z.object({ action: z.literal('request_arm'), scope: z.enum(['project','workspace']), reason: z.string().trim().min(1).regex(/^[^\p{Cc}\p{Cf}\u2028\u2029]+$/u).refine(value => [...value].length <= 280) }).strict(),
])

export type FlowInput = z.infer<typeof FlowSchema>
const FlowWireSchema = z.object({
  action: z.enum(['inspect', 'apply', 'stop_all', 'audit', 'request_arm']),
  timezone: z.string().min(1).max(128).optional(),
  scope: z.enum(['project','workspace']).optional(),
  reason: z.string().trim().min(1).optional(),
  cursor: z.string().min(1).max(512).optional(),
  workspaceCursor: z.string().min(1).max(512).optional(),
  request: FlowApplySchema.optional(),
}).strict()
type FlowRequest = { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string; body?: unknown; expectedVersion?: number }
const encoded = (value: string) => encodeURIComponent(value)

/** Secret values are never returned, including on an error body from an older server. */
export function redactFlowResponse(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactFlowResponse)
  if (typeof value === 'string') {
    if (/\b(?:bearer\s+\S+|https?:\/\/\S*[?&](?:token|secret|key|signature|auth)=\S+)/i.test(value)) return '[redacted]'
    return value
  }
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    if (key !== 'secretDelivery' && /(?:secret|token|credential|api[_-]?key|authorization|password)/i.test(key)) return []
    if (/url/i.test(key) && typeof item === 'string' && /https?:\/\//i.test(item)) return [[key, '[redacted]']]
    return [[key, redactFlowResponse(item)]]
  }))
}

export function flowRequest(input: z.infer<typeof FlowApplySchema>, projectId: string): FlowRequest {
  const projectPath = `/projects/${encoded(projectId)}`
  const schedulePath = 'scheduleId' in input ? `/persona-schedules/${encoded(input.scheduleId)}` : ''
  const triggerPath = 'triggerId' in input ? `${schedulePath}/triggers/${encoded(input.triggerId)}` : ''
  const subPath = 'subscriptionId' in input ? `${schedulePath}/internal-subscriptions/${encoded(input.subscriptionId)}` : ''
  const version = 'expectedVersion' in input ? input.expectedVersion : undefined
  switch (input.op) {
    case 'trigger.create': return { method: 'POST', path: `${schedulePath}/triggers`, body: { source: input.source, config: input.config, ...(input.cooldownSeconds !== undefined ? { cooldownSeconds: input.cooldownSeconds } : {}), ...(input.maxRunsPerDay !== undefined ? { maxRunsPerDay: input.maxRunsPerDay } : {}) } }
    case 'trigger.patch': return { method: 'PATCH', path: triggerPath, expectedVersion: version, body: { ...(input.config !== undefined ? { config: input.config } : {}), ...(input.cooldownSeconds !== undefined ? { cooldownSeconds: input.cooldownSeconds } : {}), ...(input.maxRunsPerDay !== undefined ? { maxRunsPerDay: input.maxRunsPerDay } : {}) } }
    case 'trigger.enable': case 'trigger.disable': return { method: 'POST', path: `${triggerPath}/${input.op.split('.')[1]}`, expectedVersion: version }
    case 'trigger.rotate_secret': return { method: 'POST', path: `${triggerPath}/rotate-secret`, expectedVersion: version }
    case 'trigger.delete': return { method: 'DELETE', path: triggerPath, expectedVersion: version }
    case 'subscription.create': return { method: 'POST', path: `${schedulePath}/internal-subscriptions`, body: { sourceKind: input.sourceKind, includePartial: input.includePartial, cooldownSeconds: input.cooldownSeconds, maxRunsPerDay: input.maxRunsPerDay } }
    case 'subscription.patch': return { method: 'PATCH', path: subPath, expectedVersion: version, body: { includePartial: input.includePartial, cooldownSeconds: input.cooldownSeconds, maxRunsPerDay: input.maxRunsPerDay } }
    case 'subscription.enable': case 'subscription.disable': return { method: 'POST', path: `${subPath}/${input.op.split('.')[1]}`, expectedVersion: version }
    case 'subscription.delete': return { method: 'DELETE', path: subPath, expectedVersion: version }
    case 'replacement.create': return { method: 'POST', path: `${schedulePath}/replacement`, expectedVersion: version, body: { daemonId: input.daemonId } }
    case 'pr_policy.put': return { method: 'PUT', path: `${schedulePath}/pr-policy`, body: { expectedGeneration: input.expectedGeneration, repositoryName: input.repositoryName, baseRef: input.baseRef, acknowledgeGuardrails: input.acknowledgeGuardrails, acknowledgeAutomation: input.acknowledgeAutomation, ...(input.assignmentConsent ? { assignmentConsent: input.assignmentConsent } : {}) } }
    case 'digest.policy': return { method: 'PUT', path: `${projectPath}/morning-digest/policy`, body: { enabled: input.enabled, timezone: input.timezone, expectedGeneration: input.expectedGeneration } }
    case 'digest.agent_mark': return { method: 'POST', path: `${projectPath}/morning-digest/emissions/${encoded(input.emissionId)}/agent-mark`, body: { kind: input.kind } }
    case 'quorum.confirm': return { method: 'POST', path: `${projectPath}/free-work-quorum/confirm`, body: { proposalId: input.proposalId } }
    case 'allowance.create': return { method: 'POST', path: `${projectPath}/free-work-allowances`, body: { workId: input.workId } }
    case 'clash_schedule.create': return { method: 'POST', path: `${projectPath}/clash-schedules`, body: { schemaId: input.schemaId, task: input.task, machineId: input.machineId, reconcile: input.reconcile, outcome: input.outcome, when: input.when, lead: input.lead, caps: input.caps } }
    case 'guardrail.set': return { method: 'PATCH', path: schedulePath, expectedVersion: version, body: { guardrailMode: input.guardrailMode, ...(input.guardrailText !== undefined ? { guardrailText: input.guardrailText } : {}) } }
    case 'quota_gate.set': return { method: 'PATCH', path: schedulePath, expectedVersion: version, body: { quotaGateEnabled: input.quotaGateEnabled } }
    case 'night_lead.set': return { method: 'PUT', path: `${projectPath}/night-lead`, body: { expectedGeneration: input.expectedGeneration, policy: input.policy } }
    case 'schedule.operator_release': return { method: 'DELETE', path: `${schedulePath}?release=operator`, expectedVersion: version }
    case 'machine.attach': return { method: 'POST', path: '/machines', body: { daemonId: input.daemonId } }
    case 'machine.detach': return { method: 'DELETE', path: `/machines/${encoded(input.daemonId)}` }
    case 'pipeline_policy.put': return { method: 'PUT', path: `${projectPath}/pipeline-policy`, body: { expectedGeneration: input.expectedGeneration, policy: input.policy } }
    case 'pipeline_policy.arm': return { method: 'POST', path: `${projectPath}/pipeline-policy/arm`, body: { expectedGeneration: input.expectedGeneration } }
    case 'pipeline_run.start': return { method: 'POST', path: `${projectPath}/pipeline-runs`, body: { issueNumber: input.issueNumber, ...(input.publish !== undefined ? { publish: input.publish } : {}) } }
    case 'pipeline_run.attest_live': return { method: 'POST', path: `${projectPath}/pipeline-runs/${encoded(input.runId)}/live-attestation`, body: { fence: input.fence, head: input.head, criteria: input.criteria, isolated: input.isolated, outcome: input.outcome, ...(input.failures !== undefined ? { failures: input.failures } : {}) } }
    case 'pipeline_run.cancel': return { method: 'POST', path: `${projectPath}/pipeline-runs/${encoded(input.runId)}/cancel` }
  }
}

export async function runFlow(ctx: BridgeContext, input: FlowInput): Promise<unknown> {
  const projectPath = workspacePath(ctx, `/projects/${encoded(ctx.projectId)}`)
  try {
    if (input.action === 'inspect') {
      const [flowView, control, workspaceControl] = await Promise.all([
        request<{ health?: unknown }>(ctx, 'GET', `${projectPath}/flow-view?timezone=${encoded(input.timezone)}`),
        request(ctx, 'GET', `${projectPath}/flow-control`),
        request(ctx, 'GET', workspacePath(ctx, '/flow-control')).then(value => ({ value })).catch((error: unknown) => ({ error })),
      ])
      const { health, ...view } = flowView ?? {}
      const projection = { view: flowView == null ? flowView : view, ...(health !== undefined ? { health } : {}) }
      if ('error' in workspaceControl) {
        const error = workspaceControl.error
        const workspaceControlError = error instanceof BridgeApiError
          ? { status: error.status, body: error.body }
          : { message: error instanceof Error ? error.message : 'Workspace control request failed' }
        return redactFlowResponse({ ...projection, control, workspaceControlError })
      }
      return redactFlowResponse({ ...projection, control, workspaceControl: workspaceControl.value })
    }
    if (input.action === 'request_arm') return redactFlowResponse(await request(ctx, 'POST', `${projectPath}/flow-control/arm-requests`, {scope:input.scope, reason:input.reason}))
    if (input.action === 'stop_all') {
      const results = await Promise.allSettled([
        request(ctx, 'POST', `${projectPath}/flow-control/stop`),
        request(ctx, 'POST', workspacePath(ctx, '/flow-control/stop')),
      ])
      if (results[0].status === 'rejected') throw results[0].reason
      if (results[1].status === 'rejected') throw results[1].reason
      return redactFlowResponse({ project: results[0].value, workspace: results[1].value })
    }
    if (input.action === 'audit') {
      const [project, workspace] = await Promise.all([
        request(ctx, 'GET', `${projectPath}/flow-control/actions${input.cursor ? `?cursor=${encoded(input.cursor)}` : ''}`),
        request(ctx, 'GET', workspacePath(ctx, `/flow-control/actions${input.workspaceCursor ? `?cursor=${encoded(input.workspaceCursor)}` : ''}`)),
      ])
      return redactFlowResponse({ project, workspace })
    }
    if (input.request.op === 'trigger.create') {
      const { source, config } = input.request
      if ((source === 'generic_webhook' && !('authMode' in config)) || (source === 'github_workflow_run' && !('repo' in config))) throw new Error('invalid_trigger_config')
    }
    if (input.request.op === 'guardrail.set' && input.request.guardrailMode === 'custom' && !input.request.guardrailText) throw new Error('guardrail_text_required')
    const mapped = flowRequest(input.request, ctx.projectId)
    return redactFlowResponse(await request(ctx, mapped.method, workspacePath(ctx, mapped.path), mapped.body,
      mapped.expectedVersion === undefined ? undefined : { headers: { 'If-Match': `"${mapped.expectedVersion}"` } }))
  } catch (error) {
    if (error instanceof BridgeApiError) throw new BridgeApiError(error.status, redactFlowResponse(error.body))
    throw error
  }
}

export function registerFlowTools(server: McpServer, ctx: BridgeContext): void {
  server.registerTool('bridge_flow', {
    description: 'Inspect Flow, apply one typed Flow operation, stop all agent-created Flow automations, or read the audit. Only project orchestrators may apply when the owner has armed full control in browser settings; stop_all remains available. Armed pipeline ops: pipeline_policy.put, pipeline_policy.arm, pipeline_run.start, pipeline_run.attest_live, pipeline_run.cancel. Attested criteria are all evaluated criteria; candidate_failed requires failures with criterion and evidence, while passed and infra_failed require none. Use single-line failure evidence without control characters and keep the serialized failures array within 8192 characters. Never echo secrets. On fullControl: not_armed, request_arm asks the owner to arm project or workspace scope. Refusals include already_armed, arm_request_pending, arm_request_cooldown and arm_request_rate_limited. Report once, wait for the owner, re-inspect before relying on it.',
    inputSchema: FlowWireSchema,
  }, input => safeTool(() => runFlow(ctx, FlowSchema.parse(input))))
}
