export type DutyQuotaFault = 'no_credentials' | 'no_usage_token' | 'scope_insufficient' | 'unauthorized' | 'token_lapsed' | 'keychain_locked' | 'keychain_deferred' | 'interactive_deferred' | 'network' | 'malformed' | 'unsupported' | 'no_limits'

/** Cache-only quota admission protocol. Values are bounded before use on either side. */
export interface DutyQuotaWindowV1 {
  id: string
  scope: 'account' | 'model' | 'feature' | 'unknown'
  percent: number | null
  resetsAt: number | null
  valid: boolean
}
export interface DutyQuotaProbeV1 {
  type: 'duty_quota_probe'
  version: 1
  requestId: string
  runId: string
  daemonId: string
  projectId: string
  provider: 'claude' | 'codex'
  model: string | null
  /** Server-derived parent binding and planned relative worktree path. */
  projectPath: string
  worktreeRelativePath: string
}
export interface DutyQuotaResultV1 {
  type: 'duty_quota_result'
  version: 1
  requestId: string
  runId: string
  provider: 'claude' | 'codex'
  model: string | null
  source: 'anthropic_usage' | 'openai_wham'
  revision: number
  ageMs: number | null
  fault: DutyQuotaFault | null
  scopeVerified: boolean
  commitSha: string | null
  complete: boolean
  windows: DutyQuotaWindowV1[]
}

/** Sanitized, validated durable admission projection. */
export interface DutyQuotaAdmissionV1 {
  version: 1
  decision: 'allowed' | 'skipped' | 'disabled'
  reason: 'quota_over_limit' | 'quota_unavailable' | null
  detail: 'within_limit' | 'over_limit' | 'unavailable' | 'scope_unverified' | 'stale' | 'fault' | 'incomplete' | 'invalid' | 'mapping_unknown' | null
  threshold: 80
  checkedAt: string
  provider: 'claude' | 'codex'
  model: string | null
  source: 'anthropic_usage' | 'openai_wham' | null
  sampleTime: string | null
  sampleAgeMs: number | null
  windowId: string | null
  percent: number | null
  resetsAt: string | null
  fault: DutyQuotaFault | null
}
