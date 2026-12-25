/**
 * Completion notices of one orchestrator panel instance, from arrival until the
 * moment they are written. A notice keeps its identity here the whole time, so
 * it can still be dropped when its outcome turns out to be handled.
 *
 * "Handled" means: the orchestrator read the accepted outcome, and the turn that
 * contained the read ended normally. A read alone only withholds the notice. A
 * failed or interrupted turn gives the wake-up back. An interrupted turn may send
 * no event at all, so submitted input ends it: that input starts another turn,
 * whose normal end says nothing about the reads before it.
 *
 * Pure: an injected clock, no PTY, no socket, no file system.
 */

/** No activity for this long means idle. Same threshold as the panel state. */
export const NOTICE_QUIET_MS = 3_000
/** After a turn end the panel counts as free even if a status line keeps ticking. */
export const NOTICE_TURN_SETTLE_MS = 3_000
/** Idle this long without a turn event: the turn was interrupted or has no hook. */
export const NOTICE_NO_TURN_EVENT_MS = 60_000
/** A panel that is never idle. Overrides "busy" only, never a draft or a menu. */
export const NOTICE_NEVER_IDLE_MS = 600_000
/** Completion ids and turn boundaries remembered per panel instance. */
export const NOTICE_REMEMBERED_IDS = 256

export interface QueuedNotice<T> {
  /** Completion id. Without one a notice is never a duplicate and never handled. */
  id?: string
  kind: string
  payload: T
  addedAt: number
}

export type NoticeHold = 'draft' | 'blocked' | 'menu' | 'busy' | 'observed' | 'turn'

export interface NoticeGate {
  /** A human has unsubmitted text in the composer. */
  draft: boolean
  /** Startup, another queued input or a pending submit owns the terminal. */
  blocked: boolean
  /** A menu or permission prompt is on screen. Evaluated last: it renders the screen. */
  menu: () => boolean
}

export type NoticeDecision<T> =
  | { action: 'empty' }
  | { action: 'write'; notice: QueuedNotice<T> }
  /** `retryMs` is null when only an event can change the answer. */
  | { action: 'hold'; reason: NoticeHold; retryMs: number | null }

export type ObserveResult = 'observed' | 'handled' | 'interrupted'

const EXTERNAL_RETRY_MS = 1_000

export class NoticeQueue<T> {
  private queue: QueuedNotice<T>[] = []
  /** Read outcomes whose turn has not ended yet: id to time of the read. */
  private readonly observed = new Map<string, number>()
  private readonly handled = new Set<string>()
  private readonly seen = new Set<string>()
  private lastActivityAt: number
  /** Start of the current stretch without a quiet moment. */
  private busySince: number
  /** Normal turn ends and submitted inputs in order, to place a mark that arrives late. */
  private readonly turns: Array<{ at: number; ended: boolean }> = []
  /** Time of the newest entry that no longer fits in `turns`. */
  private turnsForgottenAt = -Infinity
  private lastFailedAt: number | null = null
  private turnFreeAt: number | null = null
  /** Set by a write: the next notice waits for the turn this one starts. */
  private wroteAt: number | null = null

  constructor(private readonly now: () => number = Date.now) {
    this.lastActivityAt = this.busySince = now()
  }

  get size(): number { return this.queue.length }

  peek(): QueuedNotice<T> | undefined { return this.queue[0] }

  add(notice: { id?: string; kind: string; payload: T }): 'queued' | 'duplicate' | 'handled' {
    if (notice.id !== undefined) {
      if (this.handled.has(notice.id)) return 'handled'
      const key = `${notice.id}:${notice.kind}`
      if (this.seen.has(key)) return 'duplicate'
      remember(this.seen, key)
    }
    this.queue.push({ ...notice, addedAt: this.now() })
    return 'queued'
  }

  /** The owner read the accepted outcome `ageMs` ago. */
  observe(id: string, ageMs = 0): { result: ObserveResult; dropped: QueuedNotice<T>[] } {
    if (this.handled.has(id)) return { result: 'handled', dropped: [] }
    const at = this.now() - Math.max(0, ageMs)
    // The turn may have ended before this message arrived. After a failure the
    // order of later events is unknown, so the wake-up is kept.
    if (this.lastFailedAt !== null && this.lastFailedAt > at) return { result: 'interrupted', dropped: [] }
    if (at <= this.turnsForgottenAt) return { result: 'interrupted', dropped: [] }
    // What closed the turn of this read: its normal end, or the next input. In the
    // same millisecond the input wins, which can only cost a late notice.
    const closed = this.turns.find(turn => turn.ended ? turn.at > at : turn.at >= at)
    if (closed) return closed.ended ? { result: 'handled', dropped: this.settle([id]) } : { result: 'interrupted', dropped: [] }
    this.observed.delete(id)
    this.observed.set(id, at)
    if (this.observed.size > NOTICE_REMEMBERED_IDS) this.observed.delete(this.observed.keys().next().value!)
    return { result: 'observed', dropped: [] }
  }

  /** A turn ended normally: every outcome read in it is handled. */
  turnEnded(): QueuedNotice<T>[] {
    this.turnFreeAt = this.now()
    this.wroteAt = null
    this.noteTurn(true)
    return this.settle([...this.observed.keys()])
  }

  /** A turn failed: what was read in it may not have been used. */
  turnFailed(): void {
    this.lastFailedAt = this.turnFreeAt = this.now()
    this.wroteAt = null
    this.observed.clear()
  }

  /** Terminal output. */
  activity(): void {
    // Output after a quiet stretch is a new busy stretch. It may be the same turn
    // after a silent tool call, so the marks stay.
    if (this.now() - this.lastActivityAt >= NOTICE_QUIET_MS) this.busy()
    else this.lastActivityAt = this.now()
  }

  /** Submitted input, from a human or from Bridge. Voids the marks of a turn that did not end normally. */
  turnStarted(): void {
    this.busy()
    this.noteTurn(false)
    this.observed.clear()
  }

  next(gate: NoticeGate): NoticeDecision<T> {
    if (this.queue.length === 0) return { action: 'empty' }
    if (gate.draft) return { action: 'hold', reason: 'draft', retryMs: null }
    if (gate.blocked) return { action: 'hold', reason: 'blocked', retryMs: EXTERNAL_RETRY_MS }
    let soonest: { reason: NoticeHold; retryMs: number } | null = null
    for (const notice of this.queue) {
      const wait = this.waitFor(notice)
      if (wait === null) {
        if (gate.menu()) return { action: 'hold', reason: 'menu', retryMs: EXTERNAL_RETRY_MS }
        return { action: 'write', notice }
      }
      if (!soonest || wait.retryMs < soonest.retryMs) soonest = wait
    }
    return { action: 'hold', ...soonest! }
  }

  /** The notice left the queue: written to the terminal or published. */
  written(notice: QueuedNotice<T>): void {
    this.queue = this.queue.filter(item => item !== notice)
    this.turnStarted()
    this.wroteAt = this.now()
  }

  private busy(): void {
    this.lastActivityAt = this.busySince = this.now()
    this.turnFreeAt = null
  }

  private noteTurn(ended: boolean): void {
    this.turns.push({ at: this.now(), ended })
    if (this.turns.length > NOTICE_REMEMBERED_IDS) this.turnsForgottenAt = this.turns.shift()!.at
  }

  private waitFor(notice: QueuedNotice<T>): { reason: NoticeHold; retryMs: number } | null {
    const now = this.now()
    const readAt = notice.id === undefined ? undefined : this.observed.get(notice.id)
    // Counted from the start of the busy stretch: a notice that waited behind a
    // long draft must not be pushed into the turn the human just started.
    const bound = Math.max(notice.addedAt, this.busySince, readAt ?? 0) + NOTICE_NEVER_IDLE_MS
    if (now >= bound) return null

    let reason: NoticeHold = 'busy'
    let readyAt: number
    if (readAt !== undefined) {
      reason = 'observed'
      readyAt = Math.max(this.lastActivityAt, readAt) + NOTICE_NO_TURN_EVENT_MS
    } else if (this.wroteAt !== null) {
      reason = 'turn'
      readyAt = Math.max(this.lastActivityAt, this.wroteAt) + NOTICE_NO_TURN_EVENT_MS
    } else {
      readyAt = this.lastActivityAt + NOTICE_QUIET_MS
      if (this.turnFreeAt !== null) readyAt = Math.min(readyAt, this.turnFreeAt + NOTICE_TURN_SETTLE_MS)
    }
    return now >= readyAt ? null : { reason, retryMs: Math.min(readyAt, bound) - now }
  }

  private settle(ids: string[]): QueuedNotice<T>[] {
    const done = new Set(ids)
    for (const id of ids) { this.observed.delete(id); remember(this.handled, id) }
    const dropped = this.queue.filter(notice => notice.id !== undefined && done.has(notice.id))
    if (dropped.length > 0) this.queue = this.queue.filter(notice => !dropped.includes(notice))
    return dropped
  }
}

function remember(set: Set<string>, value: string): void {
  set.delete(value)
  set.add(value)
  if (set.size > NOTICE_REMEMBERED_IDS) set.delete(set.values().next().value!)
}
