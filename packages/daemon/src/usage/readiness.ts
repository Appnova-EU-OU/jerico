import type { DutyQuotaAuthorization } from '@jerico/shared'
import { backgroundAuthStatus, backgroundSampleAge } from './background-auth.js'
import { usageForHealth } from './refresher.js'

const allowed = new Set<string>(['not_authorized', 'authorized', 'expired', 'evicted:home_changed', 'evicted:source_changed', 'evicted:rejected', 'evicted:disabled'])
/** Read-only diagnostic. It never obtains credentials, refreshes, or binds a launch scope. */
export function quotaReadiness(): { authorization: DutyQuotaAuthorization; sampleAgeMs: number | null; sampleAvailable: boolean } | null {
  const state = backgroundAuthStatus()
  if (!allowed.has(state)) return null
  const age = backgroundSampleAge()
  const entry = usageForHealth().find(item => item.agent === 'claude')
  return { authorization: state as DutyQuotaAuthorization, sampleAgeMs: age !== null && Number.isFinite(age) && age >= 0 && age <= 8640000000000000 ? age : null, sampleAvailable: entry?.fetchedAt != null }
}
