import { dutyPrInspectionFence, completeDutyPrInspection } from './duty-pr-inspection-fence.js'
import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, open, readFile, realpath, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { canonicalDutyPrPathManifest, DUTY_PR_PATH_MANIFEST_VERSION, parseDutyPrPathManifest, type DutyPrChangedPathManifest, type DutyPrDaemonCommand, type DutyPrDaemonResult, type DutyPrWireBinding } from '@jerico/shared'
import { DutyPrTargetMismatch, DutyPrCandidateRefusal, DUTY_PR_DETERMINISTIC_REFUSALS, exportDutyPrCandidate, inspectDutyPrCandidate, inspectDutyPrTarget, inspectDutyPrRecipe, resolveRegisteredDutyWorktree, pushDutyPrCandidate, reconcileDutyPrPush, ensureDutyPr, reconcileDutyPr } from './duty-pr-publisher.js'

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const SHA = /^[a-f0-9]{40}$/
const DIGEST = /^[a-f0-9]{64}$/
const ID = /^[A-Za-z0-9._:-]{1,256}$/
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k))
function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  const obj = v as Record<string, unknown>
  return `{${Object.keys(obj).sort().map(k => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`
}
/** Stable replay binding; the per-connection request id is deliberately excluded. */
export function dutyPrCommandDigest(command: DutyPrDaemonCommand): string {
  const { requestId: _requestId, payloadDigest: _payloadDigest, ...binding } = command.binding
  return createHash('sha256').update(canonical({ ...command, binding })).digest('hex')
}
function bindingValid(v: unknown): v is DutyPrWireBinding {
  if (!object(v) || !exact(v, ['version','requestId','daemonId','workspaceId','projectId','scheduleId','runId','operationId','policyGeneration','policyDigest','candidateRevision','candidateSha','evidenceDigest','payloadDigest'])) return false
  return v.version === 1 && typeof v.requestId === 'string' && UUID.test(v.requestId) && typeof v.daemonId === 'string' && ID.test(v.daemonId)
    && typeof v.workspaceId === 'string' && ID.test(v.workspaceId) && typeof v.projectId === 'string' && ID.test(v.projectId)
    && typeof v.scheduleId === 'string' && UUID.test(v.scheduleId) && typeof v.runId === 'string' && UUID.test(v.runId)
    && typeof v.operationId === 'string' && UUID.test(v.operationId) && Number.isSafeInteger(v.policyGeneration) && (v.policyGeneration as number) >= 0
    && typeof v.policyDigest === 'string' && DIGEST.test(v.policyDigest) && Number.isSafeInteger(v.candidateRevision) && (v.candidateRevision as number) >= 0
    && typeof v.candidateSha === 'string' && (v.candidateSha === '' || SHA.test(v.candidateSha))
    && typeof v.evidenceDigest === 'string' && (v.evidenceDigest === '' || DIGEST.test(v.evidenceDigest))
    && typeof v.payloadDigest === 'string' && DIGEST.test(v.payloadDigest)
}
function validCommand(v: unknown): v is DutyPrDaemonCommand {
  if (!object(v) || v.type !== 'duty_pr_command' || !bindingValid(v.binding) || typeof v.action !== 'string') return false
  const common = ['type', 'binding', 'action']
  const keys = v.action === 'inspect_target' ? [...common, 'registeredProjectPath', 'repositoryName', 'baseRef']
    : (v.action === 'inspect_candidate' || v.action === 'inspect_prepare') ? [...common, 'registeredProjectPath', 'slotKey', 'baseSha', ...(Object.hasOwn(v, 'pathManifest') ? ['pathManifest'] : [])]
    : v.action === 'inspect_recipe' ? [...common, 'registeredProjectPath', 'baseSha', ...(Object.hasOwn(v, 'requireRunner') ? ['requireRunner'] : []), ...(Object.hasOwn(v, 'requireLiveStage') ? ['requireLiveStage'] : [])]
    : v.action === 'cancel_prepare' ? common
    : v.action === 'push_candidate' ? [...common, 'target', 'baseSha', 'targetBaseTip', 'treeSha']
    : v.action === 'ensure_pr' ? [...common, 'target', 'baseSha', 'targetBaseTip', 'diffDigest', 'evidence']
    : v.action === 'reconcile' ? [...common, 'target', 'baseSha', 'targetBaseTip', 'diffDigest', 'evidence', 'mutationDigest', 'mutationKind'] : []
  if (!keys.length || !exact(v, keys)) return false
  if (Buffer.byteLength(JSON.stringify(v)) > 65536) return false
  if (v.action === 'inspect_target' || v.action === 'inspect_candidate' || v.action === 'inspect_prepare' || v.action === 'inspect_recipe') {
    if (typeof v.registeredProjectPath !== 'string' || !isAbsolute(v.registeredProjectPath) || v.registeredProjectPath.length > 4096) return false
  }
  if (v.action === 'inspect_target') {
    if (typeof v.repositoryName !== 'string' || v.repositoryName.length > 201 || typeof v.baseRef !== 'string' || v.baseRef.length > 255 || v.binding.candidateRevision !== 0 || v.binding.candidateSha !== '' || v.binding.evidenceDigest !== '') return false
  } else if (v.action === 'inspect_candidate' || v.action === 'inspect_prepare') {
    if (Object.hasOwn(v, 'pathManifest') && v.pathManifest !== DUTY_PR_PATH_MANIFEST_VERSION) return false
    if (typeof v.slotKey !== 'string' || typeof v.baseSha !== 'string' || !SHA.test(v.baseSha) || v.binding.policyGeneration < 1 || v.binding.candidateRevision < 1 || v.binding.candidateSha !== '' || v.binding.evidenceDigest !== '') return false
  } else if (v.action === 'inspect_recipe') {
    if (Object.hasOwn(v, 'requireRunner') && v.requireRunner !== true) return false
    if (Object.hasOwn(v, 'requireLiveStage') && v.requireLiveStage !== true) return false
    if (typeof v.baseSha !== 'string' || !SHA.test(v.baseSha) || v.binding.policyGeneration < 1 || v.binding.candidateRevision < 1 || v.binding.candidateSha !== '' || v.binding.evidenceDigest !== '') return false
  } else if (v.action === 'cancel_prepare') {
    if (v.binding.policyGeneration < 1 || v.binding.candidateRevision < 1 || v.binding.candidateSha !== '' || v.binding.evidenceDigest !== '') return false
  } else {
    if (!object(v.target) || !exact(v.target, ['repositoryId','repositoryName','remoteUrl','baseRef']) || Object.values(v.target).some(x => typeof x !== 'string' || x.length > 4096)
      || typeof v.baseSha !== 'string' || !SHA.test(v.baseSha) || typeof v.targetBaseTip !== 'string' || !SHA.test(v.targetBaseTip)
      || v.binding.policyGeneration < 1 || v.binding.candidateRevision < 1 || !SHA.test(v.binding.candidateSha) || !DIGEST.test(v.binding.evidenceDigest)) return false
    if (v.action === 'push_candidate' && (typeof v.treeSha !== 'string' || !SHA.test(v.treeSha))) return false
    if ((v.action === 'ensure_pr' || v.action === 'reconcile') && (typeof v.diffDigest !== 'string' || !DIGEST.test(v.diffDigest) || !object(v.evidence) || !exact(v.evidence, ['scope','before','after','smoke','reviews','attestation']) || Object.values(v.evidence).some(x => typeof x !== 'string'))) return false
    if (v.action === 'reconcile' && (typeof v.mutationDigest !== 'string' || !DIGEST.test(v.mutationDigest) || (v.mutationKind !== 'push_candidate' && v.mutationKind !== 'ensure_pr'))) return false
  }
  try { return dutyPrCommandDigest(v as DutyPrDaemonCommand) === v.binding.payloadDigest } catch { return false }
}
interface Manifest {
  version: 1; operationId: string; workspaceId: string; projectId: string; scheduleId: string; runId: string
  policyGeneration: number; policyDigest: string; candidateRevision: number; candidateSha: string; baseSha: string; treeSha: string; diffDigest: string; scratchPath: string
}
type ManifestBinding = Pick<DutyPrWireBinding, 'operationId' | 'workspaceId' | 'projectId' | 'scheduleId' | 'runId' | 'policyGeneration' | 'policyDigest' | 'candidateRevision'>
function manifestPath(root: string, b: ManifestBinding): string { return join(root, 'manifests', `${b.operationId}-${b.candidateRevision}.json`) }
async function readManifest(root: string, b: ManifestBinding): Promise<Manifest | null> {
  try {
    const text = await readFile(manifestPath(root, b), 'utf8')
    if (Buffer.byteLength(text) > 8192) throw new Error('manifest_corrupt')
    const m = JSON.parse(text) as Manifest
    if (!m || m.version !== 1 || m.operationId !== b.operationId || m.workspaceId !== b.workspaceId || m.projectId !== b.projectId || m.scheduleId !== b.scheduleId || m.runId !== b.runId || m.policyGeneration !== b.policyGeneration || m.policyDigest !== b.policyDigest || m.candidateRevision !== b.candidateRevision || !SHA.test(m.candidateSha) || !SHA.test(m.baseSha) || !SHA.test(m.treeSha) || !DIGEST.test(m.diffDigest) || typeof m.scratchPath !== 'string' || !m.scratchPath.startsWith(join(root, 'exports') + '/')) throw new Error('manifest_corrupt')
    return m
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
}
/** Resolve only the prior daemon-sealed candidate export, with exact identity.
 * This path is daemon-internal and must never be sent to a panel. */
export async function loadSmokeCandidateExport(root: string, b: ManifestBinding & { headSha: string; baseSha: string; treeSha: string; diffDigest: string }): Promise<string> {
  if (!isAbsolute(root) || !UUID.test(b.operationId) || !UUID.test(b.scheduleId) || !UUID.test(b.runId) || !Number.isSafeInteger(b.candidateRevision) || b.candidateRevision < 1 || !SHA.test(b.headSha) || !SHA.test(b.baseSha) || !SHA.test(b.treeSha) || !DIGEST.test(b.diffDigest)) throw new Error('invalid_export_binding')
  const rootReal = await realpath(root)
  const m = await readManifest(rootReal, b)
  if (!m || m.candidateSha !== b.headSha || m.baseSha !== b.baseSha || m.treeSha !== b.treeSha || m.diffDigest !== b.diffDigest) throw new Error('export_binding_mismatch')
  const exportsRoot = await realpath(join(rootReal, 'exports'))
  const actual = await realpath(m.scratchPath)
  if (!actual.startsWith(exportsRoot + '/')) throw new Error('export_binding_mismatch')
  return actual
}
async function storeManifest(root: string, b: DutyPrWireBinding, manifest: Manifest): Promise<Manifest> {
  const directory = join(root, 'manifests'); await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(directory, `.manifest-${randomUUID()}`), final = manifestPath(root, b)
  const fd = await open(temporary, 'wx', 0o600)
  try { await fd.writeFile(JSON.stringify(manifest)); await fd.sync() } finally { await fd.close() }
  try {
    try { await link(temporary, final) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const prior = await readManifest(root, b)
      if (!prior || prior.candidateSha !== manifest.candidateSha || prior.baseSha !== manifest.baseSha || prior.treeSha !== manifest.treeSha || prior.diffDigest !== manifest.diffDigest) throw new Error('manifest_conflict')
      return prior
    }
    const dir = await open(directory, 'r'); try { await dir.sync() } finally { await dir.close() }
    return manifest
  } finally { await unlink(temporary).catch(() => undefined) }
}
const TARGET_REFUSALS = new Set(['invalid_target', 'project_mismatch', 'remote_mismatch', 'repository_identity_invalid', 'base_mismatch'])
export function dutyPrTargetRefusal(error: unknown): string | null {
  return error instanceof Error && TARGET_REFUSALS.has(error.message) ? error.message : null
}
/** A server-authenticated control only; filesystem roots are resolved by the daemon profile. */
export async function handleDutyPrControl(value: unknown, root: string, currentDaemonId: string): Promise<DutyPrDaemonResult | null> {
  if (!validCommand(value) || value.binding.daemonId !== currentDaemonId || !isAbsolute(root)) return null
  const b = value.binding
  const result = (status: 'ok' | 'blocked' | 'uncertain', reason?: string, data?: Record<string, string | number | boolean | null | DutyPrChangedPathManifest>): DutyPrDaemonResult => ({ type: 'duty_pr_result', action: value.action, binding: b, result: { status, ...(reason ? { reason } : {}), ...(data ? { value: data } : {}) } })
  try {
    // Readiness inspections must not create publisher state or even its directory.
    if (value.action === 'inspect_recipe') {
      const recipe = await inspectDutyPrRecipe(value.registeredProjectPath, value.baseSha, value.requireRunner, value.requireLiveStage)
      return recipe ? result('ok', undefined, { baseSha: recipe.baseSha, recipeDigest: recipe.recipeDigest, ...(value.requireLiveStage ? { stageDigest: recipe.stageDigest!, runnerDigest: recipe.runnerDigest! } : {}) }) : result('blocked', 'candidate_invalid')
    }
    if (value.action === 'inspect_target') {
      const observed = await inspectDutyPrTarget(value.registeredProjectPath, value.repositoryName, value.baseRef)
      return result('ok', undefined, { ...observed })
    }
    await mkdir(root, { recursive: true, mode: 0o700 })
    root = await realpath(root)
    if (value.action === 'inspect_prepare' || value.action === 'cancel_prepare') {
      const fenceRoot = join(root, 'inspection-fences')
      const fence = await dutyPrInspectionFence(fenceRoot, b, value.action === 'inspect_prepare' ? 'start' : 'cancel')
      if (value.action === 'cancel_prepare') {
        return fence.state === 'cancelled' || fence.state === 'complete' ? result('ok', undefined, { quiescent: true }) : result('uncertain', 'operation_uncertain')
      }
      if (fence.state === 'cancelled') return result('blocked', 'candidate_invalid')
      if (fence.state === 'running') return result('uncertain', 'operation_uncertain')
      if (fence.state === 'complete') return { type: 'duty_pr_result', action: value.action, binding: b, result: fence.result }
      const command: DutyPrDaemonCommand = { ...value, action: 'inspect_candidate', binding: { ...b, payloadDigest: '' } }
      command.binding.payloadDigest = dutyPrCommandDigest(command)
      const inspected = await handleDutyPrControl(command, root, currentDaemonId)
      // Only a completed inspection or deterministic refusal proves quiescence.
      if (!inspected || inspected.result.status === 'uncertain') return result('uncertain', 'operation_uncertain')
      await completeDutyPrInspection(fenceRoot, b, inspected.result)
      return { type: 'duty_pr_result', action: value.action, binding: b, result: inspected.result }
    }
    if (value.action === 'inspect_candidate') {
      const worktree = await resolveRegisteredDutyWorktree(value.registeredProjectPath, b.scheduleId, value.slotKey)
      let inspectedCandidate: Awaited<ReturnType<typeof inspectDutyPrCandidate>>
      try {
        inspectedCandidate = await inspectDutyPrCandidate({ worktreePath: worktree, expectedHead: `jerico/duty/${b.scheduleId}/${b.runId}`, baseSha: value.baseSha })
      } catch (error) {
        // A closed allowlist of typed refusals, each raised after the inspection's
        // git subprocesses completed; other failures may leave subprocesses running
        // and cannot certify quiescence.
        if (error instanceof DutyPrCandidateRefusal && (DUTY_PR_DETERMINISTIC_REFUSALS as readonly string[]).includes(error.code)) return result('blocked', 'candidate_invalid')
        return result('uncertain', 'operation_uncertain')
      }
      const { changedPaths, ...candidate } = inspectedCandidate
      // The manifest is added only on request, so an older server that requires
      // exactly the six candidate fields keeps working against this daemon.
      let reply: Record<string, string | number | boolean | null | DutyPrChangedPathManifest> = { ...candidate }
      if (value.pathManifest === DUTY_PR_PATH_MANIFEST_VERSION) {
        const manifest = parseDutyPrPathManifest({ version: DUTY_PR_PATH_MANIFEST_VERSION, baseSha: candidate.baseSha, candidateSha: candidate.candidateSha, treeSha: candidate.treeSha, diffDigest: candidate.diffDigest, entries: changedPaths ?? [] })
        if (!manifest || (candidate.kind === 'candidate' && manifest.entries.length === 0)) return result('blocked', 'candidate_invalid')
        reply = { ...candidate, pathManifest: manifest, pathManifestDigest: createHash('sha256').update(canonicalDutyPrPathManifest(manifest)).digest('hex') }
      }
      if (candidate.kind === 'no_changes') return result('ok', undefined, reply)
      const prior = await readManifest(root, b)
      if (prior) {
        if (prior.candidateSha !== candidate.candidateSha || prior.baseSha !== candidate.baseSha || prior.treeSha !== candidate.treeSha || prior.diffDigest !== candidate.diffDigest) return result('blocked', 'candidate_invalid')
        return result('ok', undefined, reply)
      }
      const scratchPath = await exportDutyPrCandidate(join(root, 'exports'), worktree, candidate.candidateSha, candidate.treeSha)
      await storeManifest(root, b, { version: 1, operationId: b.operationId, workspaceId: b.workspaceId, projectId: b.projectId, scheduleId: b.scheduleId, runId: b.runId, policyGeneration: b.policyGeneration, policyDigest: b.policyDigest, candidateRevision: b.candidateRevision, candidateSha: candidate.candidateSha, baseSha: candidate.baseSha, treeSha: candidate.treeSha, diffDigest: candidate.diffDigest, scratchPath })
      return result('ok', undefined, reply)
    }
    const manifest = await readManifest(root, b)
    if (!manifest || manifest.candidateSha !== b.candidateSha || manifest.baseSha !== value.baseSha || value.targetBaseTip !== manifest.baseSha) return result('blocked', 'candidate_invalid')
    const base = { operationId: b.operationId, payloadDigest: b.payloadDigest, target: value.target, headRef: `jerico/duty/${b.scheduleId}/${b.runId}`, candidateSha: b.candidateSha, targetBaseTip: value.targetBaseTip, scratchPath: manifest.scratchPath, journalRoot: join(root, 'journal') }
    if (value.action === 'push_candidate') {
      if (manifest.treeSha !== value.treeSha) return result('blocked', 'candidate_invalid')
      const out = await pushDutyPrCandidate(base)
      return out.status === 'pushed' ? result('ok', undefined, { observedSha: out.observedSha }) : result(out.status, out.reason)
    }
    if (value.diffDigest !== manifest.diffDigest) return result('blocked', 'candidate_invalid')
    if (value.action === 'reconcile' && value.mutationKind === 'push_candidate') {
      const out = await reconcileDutyPrPush({ ...base, payloadDigest: value.mutationDigest })
      return out.status === 'pushed' ? result('ok', undefined, { observedSha: out.observedSha }) : result(out.status, out.reason)
    }
    const ensure = { ...base, payloadDigest: value.action === 'reconcile' ? value.mutationDigest : base.payloadDigest, scheduleId: b.scheduleId, runId: b.runId, baseSha: value.baseSha, diffDigest: value.diffDigest, evidenceDigest: b.evidenceDigest, evidence: value.evidence }
    const out = value.action === 'ensure_pr' ? await ensureDutyPr(ensure) : await reconcileDutyPr(ensure)
    return out.status === 'opened' ? result('ok', undefined, { prUrl: out.prUrl }) : result(out.status, out.reason)
  } catch (error) {
    // Only the explicit inspection codes cross the trust boundary; filesystem
    // and subprocess errors can contain host paths and must never be returned.
    const targetReason = value.action === 'inspect_target' ? dutyPrTargetRefusal(error) : null
    if (targetReason) return result('blocked', targetReason, error instanceof DutyPrTargetMismatch ? error.details : undefined)
    return value.action === 'inspect_prepare' || value.action === 'cancel_prepare' || value.action === 'inspect_candidate' || value.action === 'inspect_recipe' ? result('uncertain', 'operation_uncertain') : result('blocked', 'candidate_invalid')
  }
}
