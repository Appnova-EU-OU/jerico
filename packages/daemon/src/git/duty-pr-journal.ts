import { constants } from 'node:fs'
import { link, mkdir, open, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

export type DutyPrMutation = 'push_candidate' | 'ensure_pr'
export type DutyPrJournalState = 'started' | 'observed_success' | 'observed_failure'
export interface DutyPrJournalRecord { version: 1; operationId: string; action: DutyPrMutation; payloadDigest: string; state: DutyPrJournalState }
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const DIGEST = /^[a-f0-9]{64}$/
function filename(root: string, operationId: string, action: DutyPrMutation, observed = false): string {
  if (!UUID.test(operationId) || (action !== 'push_candidate' && action !== 'ensure_pr')) throw new Error('invalid_journal_key')
  return join(root, `${operationId}-${action}${observed ? '-observed' : ''}.json`)
}
async function syncDirectory(root: string): Promise<void> {
  const dir = await open(root, constants.O_RDONLY)
  try { await dir.sync() } finally { await dir.close() }
}
/** Publish a fully written immutable record with a single exclusive link. */
async function publish(root: string, path: string, record: object): Promise<boolean> {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const temporary = join(root, `.duty-pr-${randomUUID()}.tmp`)
  const file = await open(temporary, 'wx', 0o600)
  try { await file.writeFile(JSON.stringify(record), 'utf8'); await file.sync() } finally { await file.close() }
  try {
    try { await link(temporary, path) } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw err
    }
    await syncDirectory(root)
    return true
  } finally { await unlink(temporary).catch(() => undefined) }
}

/** Record a process group before its fixed-command gate is opened. */
export async function recordDutyPrExecutorPid(root: string, operationId: string, action: DutyPrMutation, payloadDigest: string, pid: number): Promise<void> {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('invalid_executor_pid')
  const start = await readDutyPrOperation(root, operationId, action)
  if (!start || start.state !== 'started' || start.payloadDigest !== payloadDigest) throw new Error('journal_binding_mismatch')
  const path = `${filename(root, operationId, action)}.pid`
  if (!await publish(root, path, { version: 1, operationId, action, payloadDigest, pid })) throw new Error('executor_already_recorded')
}

/** Missing or corrupt executor identity is unknown, never assumed stopped. */
export async function dutyPrExecutorQuiescent(root: string, operationId: string, action: DutyPrMutation, alive: (pid: number) => boolean): Promise<boolean> {
  try {
    const start = await readDutyPrOperation(root, operationId, action)
    if (!start) return false
    const text = await readFile(`${filename(root, operationId, action)}.pid`, 'utf8')
    if (Buffer.byteLength(text) > 4096) return false
    const value: unknown = JSON.parse(text)
    if (!value || typeof value !== 'object') return false
    const pid = value as Record<string, unknown>
    if (pid.version !== 1 || pid.operationId !== operationId || pid.action !== action || pid.payloadDigest !== start.payloadDigest || !Number.isSafeInteger(pid.pid) || (pid.pid as number) <= 0) return false
    return !alive(pid.pid as number)
  } catch { return false }
}
function validRecord(v: unknown, operationId: string, action: DutyPrMutation): v is DutyPrJournalRecord {
  if (!v || typeof v !== 'object') return false
  const r = v as Record<string, unknown>
  return r.version === 1 && r.operationId === operationId && r.action === action && typeof r.payloadDigest === 'string' && DIGEST.test(r.payloadDigest) && (r.state === 'started' || r.state === 'observed_success' || r.state === 'observed_failure')
}
async function readRecord(path: string, operationId: string, action: DutyPrMutation): Promise<DutyPrJournalRecord | null> {
  let data: string
  try { data = await readFile(path, 'utf8') } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  if (Buffer.byteLength(data) > 4096) throw new Error('corrupt_journal')
  let value: unknown
  try { value = JSON.parse(data) } catch { throw new Error('corrupt_journal') }
  if (!validRecord(value, operationId, action)) throw new Error('corrupt_journal')
  return value
}
export async function readDutyPrOperation(root: string, operationId: string, action: DutyPrMutation): Promise<DutyPrJournalRecord | null> {
  const start = await readRecord(filename(root, operationId, action), operationId, action)
  if (!start) return null
  if (start.state !== 'started') throw new Error('corrupt_journal')
  const result = await readRecord(filename(root, operationId, action, true), operationId, action)
  if (result && (result.state === 'started' || result.payloadDigest !== start.payloadDigest)) throw new Error('corrupt_journal')
  return result ?? start
}
/** A previously claimed intent is never retried, even after restart or timeout. */
export async function claimDutyPrOperation(root: string, operationId: string, action: DutyPrMutation, payloadDigest: string): Promise<'claimed' | 'already_claimed' | 'conflict'> {
  if (!DIGEST.test(payloadDigest)) throw new Error('invalid_journal_digest')
  const path = filename(root, operationId, action)
  const record: DutyPrJournalRecord = { version: 1, operationId, action, payloadDigest, state: 'started' }
  if (await publish(root, path, record)) return 'claimed'
  const prior = await readDutyPrOperation(root, operationId, action)
  if (!prior) throw new Error('corrupt_journal')
  return prior.payloadDigest === payloadDigest ? 'already_claimed' : 'conflict'
}
export async function recordDutyPrObservation(root: string, operationId: string, action: DutyPrMutation, payloadDigest: string, state: 'observed_success' | 'observed_failure'): Promise<void> {
  const prior = await readDutyPrOperation(root, operationId, action)
  if (!prior || prior.payloadDigest !== payloadDigest) throw new Error('journal_binding_mismatch')
  if (prior.state !== 'started') {
    if (prior.state !== state) throw new Error('journal_observation_conflict')
    return
  }
  const result: DutyPrJournalRecord = { version: 1, operationId, action, payloadDigest, state }
  if (!await publish(root, filename(root, operationId, action, true), result)) {
    const existing = await readDutyPrOperation(root, operationId, action)
    if (!existing || existing.payloadDigest !== payloadDigest || existing.state !== state) throw new Error('journal_observation_conflict')
  }
}
