import type { PipelineSeatType } from './types.js'

export interface FlowPipelineRunSummary {
  id: string
  issueKey: string
  phase: string
  stage: string
  elapsedMs: number
  budgetMinutes: number
  factors: Record<string, number>
  liveVerification?: 'auto' | 'attended' | 'off'
  fence: number
  stop: { stage: string; code: string; nextAction: string } | null
  /** The run still holds its issue claim and its machine is retired: a cancel releases it. */
  retiredMachineClaim?: true
}
export interface FlowPipelineStage {
  stage: string
  state: 'pending' | 'active' | 'sealed' | 'parked' | 'stopped'
  elapsedMs: number
  budgetMinutes: number | null
  sealDigest: string | null
  seats: Array<{ seatType: PipelineSeatType; agentKey: string; model: string; fallbackIndex: number | null; state: string }>
}
export interface FlowPipelineRun extends FlowPipelineRunSummary {
  stages: FlowPipelineStage[]
  publicationId: string | null
}
export type FlowPipelineRunProjection =
  | { state: 'available'; runs: FlowPipelineRun[] }
  | { state: 'unavailable'; runs: [] }

/** Browser request to start an attended pipeline for a single issue. */
export interface StartPipelineRunRequest {
  issueNumber: number
  publish?: boolean
}

export interface StartPipelineRunResponse {
  kind: 'claimed' | 'deduplicated'
  runId: string
}
