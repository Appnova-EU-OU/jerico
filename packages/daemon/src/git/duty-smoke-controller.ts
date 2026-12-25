import { scrubSmokeDiagnostic } from '@jerico/shared/duty-smoke-protocol'
import { createHash } from 'node:crypto'
import type { ExecutionBackend, LiveCheck, LiveHandle, LiveObservation, LivePhase, LivePlan } from '@jerico/shared/live-recipe'

/** Execute and tear down a previously journalled head handle. */
export async function executePreparedLive(backend: ExecutionBackend, plan: LivePlan, handle: LiveHandle, readBlob: (check: LiveCheck) => Promise<Uint8Array>): Promise<{ ok: boolean; cleanupVerified: boolean; observations: LiveObservation[] }> {
  const observations: LiveObservation[] = [{ phase: 'port_free', ok: true, at: new Date().toISOString() }]
  let ok = false, terminated = false, gone = false
  let phase: LivePhase = 'started', currentCheck: string | undefined
  const add = (value: LiveObservation, phase: LivePhase, check?: string): boolean => {
    if (value.phase !== phase || typeof value.ok !== 'boolean' || (check !== undefined && value.check !== check)) return false
    observations.push(value)
    return value.ok
  }
  try {
    const started = add(await backend.startLive(handle), 'started')
    phase = 'ready'
    if (started && add(await backend.probe(handle), 'ready')) {
      let checksOk = true
      const deadline = Date.now() + plan.recipe.live.timeouts.checksMs
      for (const check of plan.recipe.live.checks) {
        phase = 'check'; currentCheck = check.name
        const blob = await readBlob(check)
        const remaining = deadline - Date.now()
        if (remaining <= 0) { observations.push({phase:'check',check:check.name,ok:false,at:new Date().toISOString(),timedOut:true,detail:'Live checks deadline exceeded'}); checksOk = false; break }
        if (createHash('sha256').update(blob).digest('hex') !== check.sha256) throw new Error('Pinned check digest mismatch')
        if (!add(await backend.check(handle, { ...check, timeoutMs: Math.min(check.timeoutMs, remaining) }, blob), 'check', check.name)) { checksOk = false; break }
        if (Date.now() >= deadline) { observations.push({phase:'check',check:check.name,ok:false,at:new Date().toISOString(),timedOut:true,detail:'Live checks deadline exceeded'}); checksOk = false; break }
      }
      ok = checksOk && plan.recipe.live.checks.length > 0
    }
  } catch (error) {
    ok = false
    observations.push({phase,ok:false,at:new Date().toISOString(),...(currentCheck ? {check:currentCheck} : {}),detail:scrubSmokeDiagnostic(error instanceof Error ? error.message : 'Live phase failed').slice(0, 1024)})
  } finally {
    try { terminated = add(await backend.terminateOwned(handle), 'terminated') } catch { terminated = false }
    try { gone = add(await backend.verifyGone(handle), 'gone') } catch { gone = false }
  }
  return { ok: ok && terminated && gone, cleanupVerified: terminated && gone, observations }
}
/** Execute the live portion only; callers must separately perform the differential. */
export async function executeLive(backend: ExecutionBackend, plan: LivePlan, headWorktree: string, readBlob: (check: LiveCheck) => Promise<Uint8Array>, recordHandle: (handle: LiveHandle) => Promise<void>): Promise<{ ok: boolean; cleanupVerified: boolean; observations: LiveObservation[] }> {
  let handle: LiveHandle | undefined
  try {
    handle = await backend.prepare(plan, headWorktree)
    await recordHandle(handle)
    return await executePreparedLive(backend, plan, handle, readBlob)
  } catch {
    let cleanupVerified = !handle
    if (handle) {
      try {
        const terminated = await backend.terminateOwned(handle), gone = await backend.verifyGone(handle)
        cleanupVerified = terminated.phase === 'terminated' && terminated.ok && gone.phase === 'gone' && gone.ok
      } catch { /* fail closed */ }
    }
    return { ok: false, cleanupVerified, observations: [] }
  }
}
