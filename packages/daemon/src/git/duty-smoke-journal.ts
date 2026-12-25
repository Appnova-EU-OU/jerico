import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

type State = 'running' | 'uncertain' | 'succeeded' | 'failed' | 'cancelled'
export interface SmokeJournalEntry {
  version: 1
  executionId: string
  bindingDigest: string
  state: State
  handleId?: string
  handleIds?: string[]
  receipt?: unknown
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const digest = /^[0-9a-f]{64}$/

/** Per-profile journal. The daemon owns this directory and serializes calls. */
export class SmokeJournal {
  constructor(private readonly directory: string) { mkdirSync(directory, { recursive: true, mode: 0o700 }) }
  private file(id: string): string {
    if (!uuid.test(id)) throw new Error('invalid execution id')
    return join(this.directory, `${id}.json`)
  }
  read(id: string): SmokeJournalEntry | null {
    const file = this.file(id)
    if (!existsSync(file)) return null
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid journal entry')
    const e = value as SmokeJournalEntry
    if (e.version !== 1 || e.executionId !== id || !digest.test(e.bindingDigest) || !['running', 'uncertain', 'succeeded', 'failed', 'cancelled'].includes(e.state) || (e.handleId !== undefined && (typeof e.handleId !== 'string' || e.handleId.length === 0 || e.handleId.length > 256)) || (e.handleIds !== undefined && (!Array.isArray(e.handleIds) || e.handleIds.length > 16 || e.handleIds.some(h => typeof h !== 'string' || !h || h.length > 256)))) throw new Error('invalid journal entry')
    return e
  }
  attachHandle(executionId: string, bindingDigest: string, handleId: string): void {
    const current = this.read(executionId)
    if (!current || current.bindingDigest !== bindingDigest || current.state !== 'running' || !handleId || handleId.length > 256) throw new Error('execution conflict')
    const handles = [...(current.handleIds ?? (current.handleId ? [current.handleId] : []))]
    if (handles.includes(handleId) || handles.length >= 16) throw new Error('execution conflict')
    this.write({ ...current, handleIds: [...handles, handleId] })
  }
  private write(entry: SmokeJournalEntry): void {
    const target = this.file(entry.executionId)
    const temporary = join(this.directory, `.${entry.executionId}.${randomUUID()}.tmp`)
    const fd = openSync(temporary, 'wx', 0o600)
    try { writeFileSync(fd, JSON.stringify(entry)); fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(temporary, target)
    const dir = openSync(this.directory, 'r')
    try { fsyncSync(dir) } finally { closeSync(dir) }
  }
  start(executionId: string, bindingDigest: string): { entry: SmokeJournalEntry; created: boolean } {
    if (!digest.test(bindingDigest)) throw new Error('invalid binding digest')
    const current = this.read(executionId)
    if (current) {
      if (current.bindingDigest !== bindingDigest || current.state === 'uncertain') throw new Error('execution conflict')
      return { entry: current, created: false }
    }
    const entry: SmokeJournalEntry = { version: 1, executionId, bindingDigest, state: 'running' }
    this.write(entry)
    return { entry, created: true }
  }
  finish(executionId: string, bindingDigest: string, state: 'succeeded' | 'failed' | 'cancelled', receipt: unknown): SmokeJournalEntry {
    const current = this.read(executionId)
    if (!current || current.bindingDigest !== bindingDigest || current.state !== 'running' || receipt === undefined) throw new Error('execution conflict')
    const entry: SmokeJournalEntry = { ...current, state, receipt }
    this.write(entry)
    return entry
  }
  finishRecovered(executionId: string, bindingDigest: string): void {
    const current = this.read(executionId)
    if (!current || current.bindingDigest !== bindingDigest || current.state !== 'uncertain') throw new Error('execution conflict')
    this.write({ ...current, state: 'failed', receipt: { ...(current.receipt as object), reason: 'recovered_after_interruption', cleanup: 'verified_gone' } })
  }
  markUncertain(executionId: string, bindingDigest: string, receipt?: unknown): void {
    const current = this.read(executionId)
    if (!current || current.bindingDigest !== bindingDigest || current.state !== 'running') throw new Error('execution conflict')
    this.write({ ...current, state: 'uncertain', ...(receipt !== undefined ? { receipt } : {}) })
  }
  recoverInterrupted(exclude: ReadonlySet<string> = new Set()): SmokeJournalEntry[] {
    const recovered: SmokeJournalEntry[] = []
    for (const name of readdirSync(this.directory)) {
      if (!name.endsWith('.json') || exclude.has(name.slice(0, -5))) continue
      const current = this.read(name.slice(0, -5))
      if (current?.state !== 'running' && current?.state !== 'uncertain') continue
      const entry: SmokeJournalEntry = { ...current, state: 'uncertain' }
      if (current.state === 'running') this.write(entry)
      recovered.push(entry)
    }
    return recovered
  }
}
