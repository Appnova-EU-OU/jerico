import type { LiveObservation } from '@jerico/shared/live-recipe'
import { SmokeJournal, type SmokeJournalEntry } from './duty-smoke-journal.js'

type Execution = (signal: AbortSignal) => Promise<{ ok: boolean; receipt: unknown; cleanupVerified: boolean }>
/** Serializes starts within the daemon. Only the trusted executor supplies run. */
export class SmokeJobManager {
  private active = new Map<string, { abort: AbortController; completion: Promise<void> }>()
  private tail: Promise<void> = Promise.resolve()
  private blocked = false
  constructor(private readonly journal: SmokeJournal) {}
  start(id: string, binding: string, run: Execution): { created: boolean; entry: SmokeJournalEntry } {
    const admission = this.journal.start(id, binding)
    if (!admission.created) return admission
    const abort = new AbortController()
    // Schedule after durable intent and register the active execution before a callback can settle.
    const completion = this.tail.then(() => {
      if (abort.signal.aborted || this.blocked) return { ok: false, cleanupVerified: true, receipt: { reason: this.blocked ? 'prior_cleanup_uncertain' : 'cancelled_before_start' } }
      return run(abort.signal)
    }).then(result => {
      if (!result.cleanupVerified) { this.blocked = true; this.journal.markUncertain(id, binding, result.receipt) }
      else if (abort.signal.aborted) this.journal.finish(id, binding, 'cancelled', result.receipt)
      else this.journal.finish(id, binding, result.ok ? 'succeeded' : 'failed', result.receipt)
    }).catch(() => {
      this.blocked = true
      try { this.journal.markUncertain(id, binding) } catch { /* keep non-success journal state */ }
    }).finally(() => { this.active.delete(id) })
    this.tail = completion
    this.active.set(id, { abort, completion })
    return admission
  }
  status(id: string): SmokeJournalEntry | null { return this.journal.read(id) }
  attachHandle(id: string, binding: string, handleId: string): void { this.journal.attachHandle(id, binding, handleId) }
  cancel(id: string, binding: string): boolean {
    const entry = this.journal.read(id)
    const job = this.active.get(id)
    if (!entry || entry.bindingDigest !== binding || entry.state !== 'running' || !job) return false
    job.abort.abort()
    return true
  }
  async wait(id: string): Promise<void> { await this.active.get(id)?.completion }
  recover(): SmokeJournalEntry[] { const entries = this.journal.recoverInterrupted(new Set(this.active.keys())); this.blocked ||= entries.length > 0; return entries }
  /** A status/cancel for an absent write-ahead intent fences delayed starts too. */
  notStarted(id: string, binding: string): void {
    const admission = this.journal.start(id, binding)
    if (admission.created) this.journal.finish(id, binding, 'failed', { reason: 'not_started' })
  }
  async recoverOwned(recover: (handleId: string) => Promise<unknown>): Promise<SmokeJournalEntry[]> {
    const entries = this.journal.recoverInterrupted(new Set(this.active.keys()))
    for (const entry of entries) {
      let gone = true
      for (const handleId of entry.handleIds ?? (entry.handleId ? [entry.handleId] : [])) {
        try {
          const observations = await recover(handleId) as LiveObservation[]
          if (!Array.isArray(observations) || !observations.some(o => o.phase === 'gone' && o.ok === true)) gone = false
        } catch { gone = false }
      }
      if (gone) this.journal.finishRecovered(entry.executionId, entry.bindingDigest)
    }
    this.blocked = entries.some(e => this.journal.read(e.executionId)?.state === 'uncertain')
    return entries.map(e => this.journal.read(e.executionId)!)
  }
}
