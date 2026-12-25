export type DutyQuotaAuthorization = 'not_authorized' | 'authorized' | 'expired' | 'evicted:home_changed' | 'evicted:source_changed' | 'evicted:rejected' | 'evicted:disabled'
export interface DutyQuotaReadinessProbeV1 {
  type: 'duty_quota_readiness_probe'; version: 1; requestId: string; scheduleId: string; projectId: string; provider: 'claude'; model: string | null
}
export interface DutyQuotaReadinessResultV1 {
  type: 'duty_quota_readiness_result'; version: 1; requestId: string; scheduleId: string; provider: 'claude'; model: string | null
  authorization: DutyQuotaAuthorization; sampleAgeMs: number | null; sampleAvailable: boolean
}
