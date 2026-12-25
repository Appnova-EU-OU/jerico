/**
 * Windows PTY identity capture (PR #773 follow-up item 2).
 *
 * The orphan reaper needs the EXACT creation FILETIME of each agent process, taken from the same .NET
 * source it later compares against (never CIM: its microsecond rounding differs). Capture runs off the
 * spawn path: pids are queued and read by ONE PowerShell per burst.
 */

const FILETIME_EPOCH_OFFSET_MS = 11_644_473_600_000n
/**
 * Secondary bound: a process created after we learned its pid cannot be it; allow this much clock/rounding slack.
 * It only covers delayed flushes; the live-handle check (`isLive`, `stampFileTime`) is the primary guard.
 */
const CREATION_SLACK_MS = 5_000

export function epochMsToFileTime(ms: number): string {
  return ((BigInt(Math.trunc(ms)) + FILETIME_EPOCH_OFFSET_MS) * 10_000n).toString()
}

/**
 * True when `creation` is not later than the moment the pid was learned (plus slack). A recycled pid
 * belongs to a process created AFTER the original exited, so a later creation is rejected rather than recorded.
 */
export function creationIsPlausible(creation: string, enqueuedAtMs: number): boolean {
  if (!/^[1-9][0-9]{0,18}$/.test(creation)) return false
  return BigInt(creation) <= BigInt(epochMsToFileTime(enqueuedAtMs + CREATION_SLACK_MS))
}

export interface FileTimeJob {
  agentId: string
  instanceId: number
  pid: number
  /** Wall-clock ms when the pid became known. */
  enqueuedAt: number
}

export interface FileTimeCaptureDeps {
  /** One PowerShell for all pids; resolves pid -> FILETIME for the ones it could read. */
  run: (pids: number[]) => Promise<Map<number, string>>
  /** Called per job with a plausible value; the caller re-checks the handle is still live. */
  apply: (job: FileTimeJob, creation: string) => void
  /**
   * Re-checked per job immediately before `apply`, AFTER the (slow) read resolved: false means the agent's
   * exit/replacement was observed meanwhile and the captured value must be dropped. This live-handle check is the
   * primary guard against stamping a recycled pid; the plausibility bound above only covers delayed flushes.
   */
  isLive?: (job: FileTimeJob) => boolean
  delayMs?: number
  now?: () => number
  setTimer?: (callback: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
}

export class FileTimeCaptureQueue {
  private pending: FileTimeJob[] = []
  private timer: unknown = null
  private inFlight: Promise<void> = Promise.resolve()
  private readonly delayMs: number
  private readonly setTimer: (callback: () => void, ms: number) => unknown
  private readonly clearTimer: (timer: unknown) => void

  constructor(private readonly deps: FileTimeCaptureDeps) {
    this.delayMs = deps.delayMs ?? 300
    this.setTimer = deps.setTimer ?? ((callback, ms) => {
      const timer = setTimeout(callback, ms)
      // Never keep the daemon alive for a bookkeeping read.
      ;(timer as { unref?: () => void }).unref?.()
      return timer
    })
    this.clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>))
  }

  enqueue(job: FileTimeJob): void {
    this.pending.push(job)
    if (this.timer === null) {
      this.timer = this.setTimer(() => {
        this.timer = null
        this.inFlight = this.inFlight.then(() => this.flush())
      }, this.delayMs)
    }
  }

  /** Resolves when every armed flush has finished (tests, shutdown). */
  idle(): Promise<void> { return this.inFlight }

  dispose(): void {
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = null
    this.pending = []
  }

  private async flush(): Promise<void> {
    const batch = this.pending.splice(0)
    if (batch.length === 0) return
    let found: Map<number, string>
    try { found = await this.deps.run([...new Set(batch.map((job) => job.pid))]) } catch { return }
    for (const job of batch) {
      const creation = found.get(job.pid)
      if (creation === undefined || !creationIsPlausible(creation, job.enqueuedAt)) continue
      try { if (this.deps.isLive && !this.deps.isLive(job)) continue } catch { continue }
      try { this.deps.apply(job, creation) } catch { /* one manifest failure must not lose the rest */ }
    }
  }
}
