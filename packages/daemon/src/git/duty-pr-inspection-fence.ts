import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, open, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { DUTY_PR_PATH_MANIFEST_MAX_BYTES, type DutyPrDaemonResult, type DutyPrWireBinding } from '@jerico/shared'

// Immutable, exclusive start/cancel record: even an as-yet undelivered request
// must acquire this same record before touching the worktree or scratch export.
function identity(b: DutyPrWireBinding): string {
  return createHash('sha256').update(JSON.stringify([b.daemonId, b.workspaceId, b.projectId, b.scheduleId, b.runId, b.operationId, b.policyGeneration, b.policyDigest, b.candidateRevision])).digest('hex')
}
async function publish(root: string, path: string, value: unknown): Promise<boolean> {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const tmp = join(root, `.inspection-${randomUUID()}`)
  const file = await open(tmp, 'wx', 0o600)
  try { await file.writeFile(JSON.stringify(value)); await file.sync() } finally { await file.close() }
  try {
    try { await link(tmp, path) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false; throw e }
    const dir = await open(root, 'r'); try { await dir.sync() } finally { await dir.close() }
    return true
  } finally { await unlink(tmp).catch(() => undefined) }
}
// A completion record can carry the changed-path manifest (bounded by
// DUTY_PR_PATH_MANIFEST_MAX_BYTES); claims stay small.
const MAX_RECORD_BYTES = DUTY_PR_PATH_MANIFEST_MAX_BYTES * 2 + 8192
async function read(path: string): Promise<any> {
  try { const s = await readFile(path, 'utf8'); if (Buffer.byteLength(s) > MAX_RECORD_BYTES) throw new Error('invalid_inspection_record'); return JSON.parse(s) }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e }
}
export async function dutyPrInspectionFence(root: string, b: DutyPrWireBinding, action: 'start' | 'cancel'): Promise<{ state: 'start' | 'cancelled' | 'running' } | { state: 'complete'; result: DutyPrDaemonResult['result'] }> {
  const id = identity(b), base = join(root, `${b.operationId}-${b.candidateRevision}`)
  if (await publish(root, `${base}.claim`, { version: 1, id, action })) return { state: action === 'start' ? 'start' : 'cancelled' }
  const claim = await read(`${base}.claim`)
  if (!claim || claim.version !== 1 || claim.id !== id || !['start', 'cancel'].includes(claim.action)) throw new Error('invalid_inspection_claim')
  if (claim.action === 'cancel') return { state: 'cancelled' }
  const done = await read(`${base}.complete`)
  if (!done) return { state: 'running' }
  if (done.version !== 1 || done.id !== id || !done.result || !['ok', 'blocked'].includes(done.result.status)) throw new Error('invalid_inspection_completion')
  return { state: 'complete', result: done.result }
}
export async function completeDutyPrInspection(root: string, b: DutyPrWireBinding, result: DutyPrDaemonResult['result']): Promise<void> {
  const id = identity(b), base = join(root, `${b.operationId}-${b.candidateRevision}`)
  const claim = await read(`${base}.claim`)
  if (!claim || claim.version !== 1 || claim.id !== id || claim.action !== 'start') throw new Error('invalid_inspection_claim')
  if (!await publish(root, `${base}.complete`, { version: 1, id, result })) throw new Error('duplicate_inspection_completion')
}
