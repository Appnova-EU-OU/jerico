import { scrubSmokeDiagnostic, type SmokeFailureDiagnostic } from '@jerico/shared/duty-smoke-protocol'
import { executeDifferential } from './duty-smoke-differential.js'
import type { ExecutionBackend, LiveCheck, LiveHandle, LivePlan, ProdGuardProbe, SmokeRunObservations } from '@jerico/shared/live-recipe'
/** The builder is the P1 pure manifest function; candidate output is data only. */
export async function executePreparedSmoke<M>(backend: ExecutionBackend, plan: LivePlan, baseWorktree: string, headWorktree: string, guard: ProdGuardProbe, readBlob: (check: LiveCheck) => Promise<Uint8Array>, recordHandle: (handle: LiveHandle) => Promise<void>, buildManifest: (plan: LivePlan, observations: SmokeRunObservations) => M, signal?: AbortSignal): Promise<{ ok: boolean; cleanupVerified: boolean; manifest: M | null; failure?: SmokeFailureDiagnostic }> {
  const observed = await executeDifferential(backend, plan, baseWorktree, headWorktree, guard, readBlob, recordHandle, signal)
  if (!observed.ok || !observed.cleanupVerified) return { ok: false, cleanupVerified: observed.cleanupVerified, manifest: null, failure: observed.failure ?? failureDiagnostic(plan, observed.observations, observed.cleanupVerified, signal?.aborted === true) }
  return { ok: true, cleanupVerified: true, manifest: buildManifest(plan, observed.observations) }
}

function failureDiagnostic(plan: LivePlan, obs: SmokeRunObservations, cleanup: boolean, cancelled: boolean): SmokeFailureDiagnostic {
  const result = (phase: string, excerpt: string, step: string | null = null, exitCode: number | null = null, timedOut: boolean | null = null): SmokeFailureDiagnostic => ({ version: 1, trust: 'untrusted_daemon_diagnostic', phase, step, exitCode, timedOut, excerpt: scrubSmokeDiagnostic(excerpt) })
  if (cancelled) return result('execution/cancelled', 'Smoke cancelled')
  // A failing base assertion is expected. A timeout or a base that does not fail is not.
  const baseTimeout = obs.base.find(s => s.status === 'timeout')
  if (baseTimeout) return result(`before/${baseTimeout.name}`, baseTimeout.output.excerpt, baseTimeout.name, baseTimeout.exitCode, true)
  if (obs.base.length !== plan.recipe.steps.length || !obs.base.some(s => s.status === 'fail')) {
    const last = obs.base.at(-1), step = plan.recipe.steps[obs.base.length]?.name ?? last?.name ?? plan.recipe.steps[0]!.name
    return result(`before/${step}`, `Base differential incomplete or did not reproduce the defect: ${last?.output.excerpt ?? '(no output)'}`, step, last?.exitCode ?? null, false)
  }
  const head = obs.head.find(s => s.status !== 'pass')
  if (head) return result(`after/${head.name}`, head.output.excerpt, head.name, head.exitCode, head.status === 'timeout')
  const live = obs.live.find(o => !o.ok)
  if (live) return result(`live/${live.phase}`, live.detail ?? 'Live phase failed without output', live.check ?? null, live.exitCode ?? null, live.timedOut ?? null)
  if (!cleanup) return result('execution/cleanup', 'Owned-process cleanup was not verified')
  if (!obs.guardBefore || obs.guardBefore !== obs.guardAfter) return result('execution/guard', 'Production guard unavailable or changed')
  return result('execution/incomplete', 'Required smoke observations incomplete')
}
