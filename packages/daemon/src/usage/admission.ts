/** Loss-preserving, bounded provider evidence for admission. Never contains raw payloads. */
export interface AdmissionWindow {
  id: string
  scope: 'account' | 'model' | 'feature' | 'unknown'
  percent: number | null
  resetsAt: number | null
  valid: boolean
}
export interface AdmissionEvidence { complete: boolean; windows: AdmissionWindow[] }
const record = (v: unknown): Record<string, unknown> | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
const finitePercent = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
const absent = (v: unknown) => v === null || v === undefined

export function claudeAdmission(payload: unknown): AdmissionEvidence {
  const limits = record(payload)?.limits
  if (!Array.isArray(limits)) return { complete: false, windows: [] }
  const windows: AdmissionWindow[] = []
  let complete = limits.length <= 32
  for (const [i, value] of limits.slice(0, 32).entries()) {
    const r = record(value)
    if (!r) { complete = false; continue }
    const kind = r.kind
    const account = (kind === 'session' && r.group === 'session' || kind === 'weekly_all' && r.group === 'weekly') && absent(r.scope)
    const model = kind === 'weekly_scoped' && r.group === 'weekly' && record(record(r.scope)?.model) !== null
    const scope = account ? 'account' : model ? 'model' : 'unknown'
    const percent = finitePercent(r.percent)
    const rawReset = r.resets_at
    const reset = absent(rawReset) ? null : typeof rawReset === 'string' ? Date.parse(rawReset) : NaN
    windows.push({ id: `claude:${i}`, scope, percent, resetsAt: reset !== null && Number.isFinite(reset) ? reset : null, valid: typeof kind === 'string' && typeof r.group === 'string' && percent !== null && (reset === null || Number.isFinite(reset)) })
  }
  return { complete, windows }
}

export function codexAdmission(payload: unknown, now: number): AdmissionEvidence {
  const root = record(payload), account = record(root?.rate_limit)
  if (!root || !account) return { complete: false, windows: [] }
  const windows: AdmissionWindow[] = []
  let complete = true
  function readLane(raw: unknown, scope: AdmissionWindow['scope']): void {
    const lane = record(raw)
    if (!lane) { complete = false; return }
    let observed = false
    for (const key of ['primary_window', 'secondary_window']) {
      const value = lane[key]
      if (absent(value)) continue
      observed = true
      const win = record(value)
      if (!win) { complete = false; continue }
      if (windows.length >= 32) { complete = false; continue }
      const percent = finitePercent(win.used_percent)
      const at = win.reset_at, after = win.reset_after_seconds
      let reset: number | null = null, resetValid = true
      if (!absent(at)) {
        if (typeof at === 'number' && Number.isFinite(at) && at > 1e9 && at < 1e11) reset = at * 1000
        else resetValid = false
      } else if (!absent(after)) {
        if (typeof after === 'number' && Number.isFinite(after) && after >= 0 && Number.isFinite(now + after * 1000)) reset = now + after * 1000
        else resetValid = false
      }
      windows.push({ id: `codex:${windows.length}`, scope, percent, resetsAt: reset, valid: percent !== null && resetValid })
    }
    // An empty additional lane has unknown applicability, not proven absence.
    if (scope === 'unknown' && !observed) complete = false
  }
  readLane(account, 'account')
  if (!absent(root.additional_rate_limits)) {
    if (!Array.isArray(root.additional_rate_limits)) complete = false
    else for (const value of root.additional_rate_limits.slice(0, 33)) {
      const r = record(value)
      if (!r || !record(r.rate_limit) || typeof r.limit_name !== 'string' || !r.limit_name) { complete = false; continue }
      readLane(r.rate_limit, 'unknown')
    }
    if (Array.isArray(root.additional_rate_limits) && root.additional_rate_limits.length > 32) complete = false
  }
  if (!absent(root.code_review_rate_limit)) readLane(root.code_review_rate_limit, 'feature')
  return { complete, windows }
}
