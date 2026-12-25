import { scrubSmokeDiagnostic, type SmokeFailureDiagnostic } from '@jerico/shared/duty-smoke-protocol'
import { executePreparedLive } from './duty-smoke-controller.js'
import type { ExecutionBackend, LiveCheck, LiveHandle, LivePlan, ProdGuardProbe, SmokeRunObservations, StepResult } from '@jerico/shared/live-recipe'

/** Captures only backend observations; manifest construction belongs to P1's pure module. */
export async function executeDifferential(backend: ExecutionBackend, plan: LivePlan, baseWorktree: string, headWorktree: string, guard: ProdGuardProbe, readBlob: (check: LiveCheck) => Promise<Uint8Array>, recordHandle: (handle: LiveHandle) => Promise<void>, signal?: AbortSignal): Promise<{ ok: boolean; cleanupVerified: boolean; observations: SmokeRunObservations; failure?: SmokeFailureDiagnostic }> {
  const observations: SmokeRunObservations = { base: [], head: [], live: [], guardBefore: '', guardAfter: '' }
  let base: LiveHandle | undefined, head: LiveHandle | undefined
  let active: LiveHandle | undefined, cancelFailed = false, cancelling = Promise.resolve()
  const cancel = () => { if (active) cancelling = backend.cancel(active).catch(() => { cancelFailed = true }) }
  signal?.addEventListener('abort', cancel, { once: true })
  const checkCancelled = () => { if (signal?.aborted) throw new Error('cancelled') }
  let baseGone = true, headStepsGone = true, liveGone = true, livePass = false
  let failure: SmokeFailureDiagnostic | undefined
  let phase = 'execution/preparation', currentStep: string | null = null
  let headPhase: 'steps' | 'live' = 'steps'
  const timeout = (plan.recipe.timeoutSeconds ?? 300) * 1000
  const run = async (handle: LiveHandle, target: StepResult[]) => {
    for (const step of plan.recipe.steps) {
      phase = `${target === observations.base ? 'before' : 'after'}/${step.name}`; currentStep = step.name
      checkCancelled()
      const result = await backend.runStep(handle, step, timeout)
      checkCancelled()
      if (result.name !== step.name || !['pass','fail','timeout'].includes(result.status) || !Number.isFinite(result.durationMs) || result.durationMs < 0 || (result.exitCode !== null && !Number.isSafeInteger(result.exitCode)) || !result.output || typeof result.output.excerpt !== 'string' || Buffer.byteLength(result.output.excerpt,'utf8') > 4096 || typeof result.output.truncated !== 'boolean' || !/^[a-f0-9]{64}$/.test(result.output.sha256)) throw new Error('invalid step observation')
      target.push(result)
    }
  }
  const cleanup = async (handle: LiveHandle): Promise<boolean> => {
    let terminated = false, gone = false
    try { const value = await backend.terminateOwned(handle); terminated = value.phase === 'terminated' && value.ok } catch { /* uncertain */ }
    try { const value = await backend.verifyGone(handle); gone = value.phase === 'gone' && value.ok } catch { /* uncertain */ }
    return terminated && gone
  }
  try {
    phase = 'execution/guard'
    observations.guardBefore = await guard.snapshot()
    phase = 'execution/preparation'
    checkCancelled()
    base = await backend.prepare({ ...plan, headSha: plan.baseSha }, baseWorktree)
    baseGone = false
    active = base
    await recordHandle(base)
    checkCancelled()
    await run(base, observations.base)
    phase = 'execution/cleanup'; currentStep = null
    baseGone = await cleanup(base)
    if (!baseGone) throw new Error('base cleanup uncertain')
    base = undefined
    active = undefined
    checkCancelled()
    phase = 'execution/preparation'; currentStep = null
    head = await backend.prepare(plan, headWorktree)
    headStepsGone = false
    active = head
    await recordHandle(head)
    checkCancelled()
    await run(head, observations.head)
    phase = 'execution/cleanup'; currentStep = null
    headStepsGone = await cleanup(head)
    if (!headStepsGone) throw new Error('head step cleanup uncertain')
    head = undefined
    active = undefined
    checkCancelled()
    if (observations.head.every(step => step.status === 'pass')) {
      headPhase = 'live'
      phase = 'execution/preparation'; currentStep = null
      head = await backend.prepare(plan, headWorktree)
      liveGone = false
      active = head
      await recordHandle(head)
      checkCancelled()
      const live = await executePreparedLive(backend, plan, head, readBlob)
      observations.live = live.observations
      livePass = live.ok
      liveGone = live.cleanupVerified
      head = undefined
      active = undefined
    } else liveGone = true
  } catch (error) {
    failure = {version:1,trust:'untrusted_daemon_diagnostic',phase,step:currentStep,exitCode:null,timedOut:null,excerpt:scrubSmokeDiagnostic(error instanceof Error ? error.message : 'Smoke execution failed')}
  }
  finally {
    await cancelling
    if (base) baseGone = await cleanup(base)
    if (head) {
      const gone = await cleanup(head)
      if (headPhase === 'steps') headStepsGone = gone
      else liveGone = gone
    }
    try { observations.guardAfter = await guard.snapshot() } catch { observations.guardAfter = '' }
    signal?.removeEventListener('abort', cancel)
  }
  const cleanupVerified = baseGone && headStepsGone && liveGone && !cancelFailed
  const ok = cleanupVerified && observations.base.length === plan.recipe.steps.length && observations.base.some(step => step.status === 'fail') && observations.base.every(step => step.status !== 'timeout') && observations.head.length === plan.recipe.steps.length && observations.head.every(step => step.status === 'pass') && livePass && !!observations.guardBefore && Buffer.byteLength(observations.guardBefore,'utf8') <= 2048 && !/[\x00-\x1f\x7f]/.test(observations.guardBefore) && observations.guardBefore === observations.guardAfter
  return { ok: ok && !signal?.aborted, cleanupVerified, observations, ...(failure ? { failure } : {}) }
}
