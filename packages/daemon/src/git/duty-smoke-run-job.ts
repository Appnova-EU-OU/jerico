import { mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { smokeDigest, scrubSmokeDiagnostic, type DutySmokeCommand } from '@jerico/shared/duty-smoke-protocol'
import { loadSmokeCandidateExport } from './duty-pr-control.js'
import { prepareSmokePlan, type RecipeFunctions } from './duty-smoke-plan.js'
import { executePreparedSmoke } from './duty-smoke-executor.js'
import type { ExecutionBackend, LivePlan, ProdGuardProbe, SmokeManifestV2, SmokeRunObservations } from '@jerico/shared/live-recipe'
import type { SmokeJobManager } from './duty-smoke-job.js'

type StartCommand = Extract<DutySmokeCommand, { action: 'start' }>
export interface SmokeRunnerDependencies {
  recipe: RecipeFunctions & { buildManifestV2(plan: LivePlan, obs: SmokeRunObservations): SmokeManifestV2 }
  backend: ExecutionBackend
  guard: ProdGuardProbe
  executorDigest: string
}
/** Runs only against the previously sealed export and trusted BASE declarations. */
async function executeSmokeJob(command: StartCommand, signal: AbortSignal, root: string, manager: SmokeJobManager, deps: SmokeRunnerDependencies): Promise<{ ok: boolean; cleanupVerified: boolean; receipt: unknown }> {
  if (deps.backend.scope !== 'host_process_group' || !/^[a-f0-9]{64}$/.test(deps.executorDigest)) throw new Error('executor_unavailable')
  const rootReal = await realpath(root)
  const exportPath = await loadSmokeCandidateExport(rootReal, command.binding)
  const scratchRoot = join(rootReal, 'smoke-work')
  await mkdir(scratchRoot, { recursive: true, mode: 0o700 })
  if (await realpath(scratchRoot) !== scratchRoot) throw new Error('scratch_unavailable')
  const prepared = await prepareSmokePlan(exportPath, scratchRoot, command.binding, deps.recipe)
  let cleanupVerified = false
  try {
    const out = await executePreparedSmoke(deps.backend, prepared.plan, prepared.baseWorktree, prepared.headWorktree, deps.guard, prepared.readBlob,
      async handle => { manager.attachHandle(command.executionId, command.bindingDigest, handle.id) }, deps.recipe.buildManifestV2, signal)
    cleanupVerified = out.cleanupVerified
    if (!out.ok || !out.manifest || signal.aborted) return { ok: false, cleanupVerified, receipt: { reason: signal.aborted ? 'cancelled' : 'smoke_failed', failure: out.failure } }
    const manifest = out.manifest
    if (manifest.version !== 2 || manifest.baseSha !== command.binding.baseSha || manifest.headSha !== command.binding.headSha || manifest.recipeDigest !== command.binding.recipeDigest || manifest.live.stageDigest !== command.binding.stageDigest || manifest.live.runnerDigest !== command.binding.runnerDigest || !manifest.live.observedPass || !manifest.before.observedFailure || !manifest.after.observedPass || !manifest.smoke.observedPass || !manifest.prodGuard.unchanged) return { ok: false, cleanupVerified, receipt: { reason: 'invalid_manifest' } }
    const receipt = { version: 1, executionId: command.executionId, binding: command.binding, bindingDigest: command.bindingDigest, executorDigest: deps.executorDigest, manifest, manifestDigest: smokeDigest(manifest), outcome: 'succeeded', cleanup: 'verified_gone' }
    return { ok: true, cleanupVerified: true, receipt }
  } finally {
    // Uncertain processes may still depend on these files; retain them for recovery.
    if (cleanupVerified) await prepared.cleanup()
  }
}

/** Preparation refusals cannot leave processes: execution handles are attached
 * before the first backend spawn. Preserve uncertainty only once one exists. */
export async function runSmokeJob(command: StartCommand, signal: AbortSignal, root: string, manager: SmokeJobManager, deps: SmokeRunnerDependencies): Promise<{ ok: boolean; cleanupVerified: boolean; receipt: unknown }> {
  try { return await executeSmokeJob(command, signal, root, manager, deps) }
  catch (error) {
    const entry = manager.status(command.executionId)
    return { ok: false, cleanupVerified: !!entry && !entry.handleId && !entry.handleIds?.length, receipt: { reason: 'smoke_preparation_failed', failure: { version: 1, trust: 'untrusted_daemon_diagnostic', phase: 'execution/preparation', step: null, exitCode: null, timedOut: null, excerpt: scrubSmokeDiagnostic(error instanceof Error ? error.message : 'Smoke preparation failed') } } }
  }
}
