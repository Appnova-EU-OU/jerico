import type { BridgeContext } from './api.js'
import { latestRulesStamp } from './rules-stamp.js'

export const TODO_RUN_WORKFLOW_WARNING =
  '[BRIDGE-ORCH] You have not read the todo/run workflow this session — call bridge_get_todo_run_instructions({}) first.'

export interface TodoRunSessionState {
  workflowPulled: boolean
  /**
   * Context epoch (from the server's rules stamp) at which the workflow was
   * pulled. Any other epoch means the context was compacted/reset since, or
   * the server forgot the panel (epochs restart), so the pulled text may be
   * gone and the flag no longer proves anything.
   */
  pulledAtEpoch: number | null
  /** The stamp's server incarnation at the pull; epochs compare only within one (review C7). */
  pulledAtIncarnation: string | null
}

let workflowPullsTotal = 0
let missingPullWarningsTotal = 0

export function createTodoRunSessionState(): TodoRunSessionState {
  return { workflowPulled: false, pulledAtEpoch: null, pulledAtIncarnation: null }
}

export function noteTodoRunWorkflowPulled(state: TodoRunSessionState, ctx: BridgeContext): void {
  const stamp = latestRulesStamp(ctx)
  state.workflowPulled = true
  state.pulledAtEpoch = stamp?.epoch ?? null
  state.pulledAtIncarnation = stamp?.incarnation ?? null
  workflowPullsTotal++
  console.error('[mcp] todo_run.workflow.pulled', {
    agentId: ctx.agentId ?? null,
    workspaceId: ctx.workspaceId,
    projectId: ctx.projectId,
    pulls_total: workflowPullsTotal,
  })
}

export function todoRunWorkflowWarning(
  state: TodoRunSessionState,
  ctx: BridgeContext,
  tool: 'bridge_add_todo' | 'bridge_assign_task' | 'bridge_cancel_run',
): string | undefined {
  const stamp = latestRulesStamp(ctx)
  // A pull made before any stamp has nothing to compare against and stands.
  if (state.workflowPulled && stamp && state.pulledAtEpoch !== null
    && (stamp.epoch !== state.pulledAtEpoch || (stamp.incarnation ?? null) !== state.pulledAtIncarnation)) {
    state.workflowPulled = false
    console.warn('[mcp] todo_run.workflow.epoch_reset', {
      tool,
      agentId: ctx.agentId ?? null,
      pulledAtEpoch: state.pulledAtEpoch,
      epoch: stamp.epoch,
      pulledAtIncarnation: state.pulledAtIncarnation,
      incarnation: stamp.incarnation ?? null,
    })
  }
  if (state.workflowPulled) return undefined

  missingPullWarningsTotal++
  console.warn('[mcp] todo_run.workflow.not_pulled', {
    tool,
    agentId: ctx.agentId ?? null,
    workspaceId: ctx.workspaceId,
    projectId: ctx.projectId,
    warnings_total: missingPullWarningsTotal,
  })
  return TODO_RUN_WORKFLOW_WARNING
}

export function prependTodoRunWarning<T>(warning: string | undefined, result: T): T | Record<string, unknown> {
  if (!warning) return result
  if (result !== null && typeof result === 'object' && !Array.isArray(result)) {
    return { warning, ...(result as Record<string, unknown>) }
  }
  return { warning, result }
}
