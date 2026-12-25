import type { MorningDigestFlowHealth } from './flow-health.js'

/** Read-only, bounded retained activity for one user's project. */
export type MorningDigestSourceState = 'available' | 'unavailable' | 'not_integrated'
export interface MorningDigestSource {
  state: MorningDigestSourceState
  reason: 'truncated' | 'content_unavailable' | 'schema_unavailable' | 'browser_unavailable' | 'producer_unavailable' | 'live_authority_unavailable' | null
  truncated: boolean
}
export type MorningDigestEvidenceKind = 'duty_run' | 'orch_todo' | 'work_seat' | 'free_outcome' | 'approval' | 'pull_request' | 'verification' | 'budget'
export type MorningDigestFactKind = 'scheduled' | 'finding' | 'no_findings' | 'blocked_result' | 'result_quality' | 'dispatch_attempt' | 'terminal' | 'seat_record' | 'accepted_outcome' | 'awaiting_approval'
export type MorningDigestTimeBasis = 'current_enrichment' | 'scheduled_at' | 'dispatch_attempt_recorded' | 'verdict_at' | 'closed_at_legacy' | 'scheduled_at_legacy' | 'started_at' | 'completed_at' | 'reservation_or_delivery_record' | 'accepted_at' | 'observed_now'
export type MorningDigestLifecycle = 'pending' | 'assigned' | 'running' | 'completed' | 'complete' | 'failed' | 'blocked' | 'paused' | 'awaiting_confirmation' | 'skipped' | 'timed_out' | 'cancelled' | 'reserved' | 'delivered'
export interface MorningDigestItem {
  sourceKind: MorningDigestEvidenceKind
  sourceId: string
  factKind: MorningDigestFactKind
  factAt: string
  timeBasis: MorningDigestTimeBasis
  label: string | null
  quality: 'present' | 'placeholder' | 'missing' | 'rejected' | 'unavailable' | null
  lifecycle: MorningDigestLifecycle | null
  reference: string
  relatedSeatId?: string
  timedFlags?: { scheduled: boolean; dispatchAttempt: boolean; terminal: boolean }
}
export interface MorningDigestSection {
  count: number | null
  countKind: 'exact' | 'at_least' | 'unknown'
  items: MorningDigestItem[]
  previewOmitted: number
}
export interface MorningDigest {
  version: 1
  scope: { workspaceId: string; projectId: string; ownerScope: 'self' }
  window: { date: string; timezone: string; start: string; end: string; resolution: { start: 'normal' | 'gap' | 'overlap'; end: 'normal' | 'gap' | 'overlap' } }
  asOf: string
  attentionObservedAt: string
  /** Current Flow health at composition time. Null indicates a failed read. */
  flowHealth?: MorningDigestFlowHealth | null
  wiringWarnings?: Array<{ scheduleId: string; warning: 'findings_no_subscriber' | 'responder_no_subscription' }> | null
  wiringWarningsTruncated?: boolean
  status: 'ready' | 'partial'
  sources: Record<'duties' | 'todos' | 'seats' | 'outcomes' | 'pullRequests' | 'verification' | 'budget' | 'attention', MorningDigestSource>
  sections: Record<'occurrences' | 'findings' | 'attempts' | 'failures' | 'pullRequests' | 'verification' | 'budget' | 'attention', MorningDigestSection>
}
