/** Connection-local adaptive server-read credit accounting. */
export const CREDIT_WINDOW_START_BYTES = 32 * 1024
export const CREDIT_WINDOW_MIN_BYTES = 16 * 1024
export const CREDIT_WINDOW_MAX_BYTES = 128 * 1024
export const CREDIT_WINDOW_TARGET_MS = 5_000
export const CREDIT_SAMPLE_MIN_MS = 1_000
export const CREDIT_SAMPLE_BIG_BYTES = 16 * 1024
export const CREDIT_WINDOW_RAMP_PER_SECOND = 1.25
export const CREDIT_IDLE_RESET_MS = 30_000
/** A downward rate update needs at least this many bytes actually released in
 *  its sample; a smaller one keeps accumulating busy time instead of closing. */
export const CREDIT_DECREASE_MIN_BYTES = 8 * 1024
/** The lowest supported link rate; simulator pacing never assumes less. */
export const SIM_PACING_MIN_RATE = 8 * 1024
export const SIM_COMPETE_HOLD_MS = 2_000
export const SIM_COMPETE_MIN_BYTES = 512
export const CREDIT_STALL_BASE_MS = 10_000
export const CREDIT_STALL_BIG_HEAD_BYTES = 64 * 1024
export const CREDIT_STALL_CAP_MS = 18_000
// At 8 KiB/s and <= 50% pacing a 16 KiB frame leaves every 4 s (SIM gate: >= 1 per 5 s).
export const SIM_FRAME_MIN_BYTES = 16 * 1024
export const SIM_FRAME_MAX_BYTES = 64 * 1024
export const MEDIA_WIRE_MAX_BASE64_BYTES = 500 * 1024

interface SentMessage { bytes: number; sentAt: number; simulator: boolean }
const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value))

export class CreditWindow {
  private sentSeq = 0
  private ackedSeq = 0
  private inflightBytes = 0
  private simInflightBytes = 0
  private readonly sizes = new Map<number, SentMessage>()
  private enabled = false
  private accountingEnabled = true
  private lastProgressAt = 0
  private lastActivityAt = 0
  private readonly windowCap: number
  private currentWindow: number
  private estimatedRate = 0
  private sampleBytes = 0
  private sampleMs = 0
  private sampleSaturated = false
  private sampleBig = false
  // Estimate history for the growth budget: the estimate may be at most x1.25
  // of what it was one second earlier (continuous within the first second).
  private rateHistory: Array<{ at: number; rate: number }> = []
  private simNextAt = 0
  private lastCompetingAt = -Infinity

  constructor(windowBytes: number) {
    this.windowCap = Math.min(Math.max(0, Math.floor(windowBytes)), CREDIT_WINDOW_MAX_BYTES)
    this.currentWindow = Math.min(CREDIT_WINDOW_START_BYTES, this.windowCap || CREDIT_WINDOW_START_BYTES)
  }

  get active(): boolean { return this.enabled }
  get inflight(): number { return this.inflightBytes }
  get simInflight(): number { return this.simInflightBytes }
  get ptyInflight(): number { return Math.max(0, this.inflightBytes - this.simInflightBytes) }
  get windowBytes(): number { return this.currentWindow }
  get rateBytesPerSecond(): number { return this.estimatedRate }
  get lastAckProgressAt(): number { return this.lastProgressAt }
  get shouldPause(): boolean { return this.enabled && this.ptyInflight > this.currentWindow }
  get shouldResume(): boolean { return this.enabled && this.ptyInflight < this.currentWindow / 2 }
  get shouldAdmitFrame(): boolean { return this.admitSimulator(performance.now()) }

  setAccountingEnabled(enabled: boolean): void {
    this.accountingEnabled = enabled
    if (!enabled) {
      // Everything adaptive starts over; only the socket-open sequence numbers
      // (sentSeq/ackedSeq) survive, because the peer's cumulative ACKs count them.
      this.sizes.clear(); this.inflightBytes = 0; this.simInflightBytes = 0
      this.enabled = false; this.sampleBytes = 0; this.sampleMs = 0
      this.sampleSaturated = false; this.sampleBig = false
      this.estimatedRate = 0; this.rateHistory = []; this.simNextAt = 0
      this.lastCompetingAt = -Infinity
      this.lastProgressAt = 0; this.lastActivityAt = 0
      this.currentWindow = Math.min(CREDIT_WINDOW_START_BYTES, this.windowCap || CREDIT_WINDOW_START_BYTES)
    }
  }

  acknowledge(seq: number, now: number): boolean {
    if (!this.accountingEnabled || !Number.isSafeInteger(seq) || seq < 0) return false
    if (!this.enabled) {
      this.enabled = true
      this.rateHistory = [{ at: now, rate: this.currentWindow / (CREDIT_WINDOW_TARGET_MS / 1_000) }]
    }
    if (seq <= this.ackedSeq) return false
    const finalSeq = Math.min(seq, this.sentSeq)
    if (finalSeq <= this.ackedSeq) return false
    const inflightBefore = this.inflightBytes
    const first = this.sizes.get(this.ackedSeq + 1)
    let released = 0; let releasedSimulator = 0; let releasedBig = false
    for (let n = this.ackedSeq + 1; n <= finalSeq; n++) {
      const entry = this.sizes.get(n)
      if (!entry) continue
      released += entry.bytes
      if (entry.simulator) releasedSimulator += entry.bytes
      if (entry.bytes >= CREDIT_SAMPLE_BIG_BYTES) releasedBig = true
      this.sizes.delete(n)
    }
    this.inflightBytes -= released; this.simInflightBytes -= releasedSimulator; this.ackedSeq = finalSeq
    const busyMs = Math.max(0, now - Math.max(this.lastProgressAt, first?.sentAt ?? now))
    if (released > 0 && busyMs > 0) {
      if (this.sampleBytes === 0) this.sampleSaturated = inflightBefore >= this.currentWindow / 2
      this.sampleBytes += released; this.sampleMs += busyMs; this.sampleBig ||= releasedBig
      if (this.sampleMs >= CREDIT_SAMPLE_MIN_MS || this.sampleBig) {
        const observed = this.sampleBytes * 1_000 / Math.max(this.sampleMs, 1)
        const smallDecrease = this.estimatedRate > 0 && observed < this.estimatedRate && this.sampleBytes < CREDIT_DECREASE_MIN_BYTES
        if (!smallDecrease) this.updateEstimate(now)
      }
    }
    this.lastProgressAt = now; this.lastActivityAt = now
    return true
  }

  sent(bytes: number, now = performance.now(), simulator = false): number | null {
    if (!Number.isFinite(bytes) || bytes < 0) return null
    const seq = ++this.sentSeq
    if (this.accountingEnabled) {
      this.sizes.set(seq, { bytes, sentAt: now, simulator })
      this.inflightBytes += bytes
      if (simulator) this.simInflightBytes += bytes
      this.lastActivityAt = now
      if (!simulator && bytes >= SIM_COMPETE_MIN_BYTES) this.lastCompetingAt = now
      // Pacing needs a measured rate; before the first sample the single
      // in-flight frame (and its 16 KiB cold target) is the only bound.
      if (simulator && this.enabled) this.simNextAt = this.estimatedRate > 0 ? now + bytes / (Math.max(this.estimatedRate, SIM_PACING_MIN_RATE) * 0.5) * 1_000 : now
    }
    return seq
  }

  /** One simulator frame is globally in flight; with other traffic, throughput is <= half R. */
  admitSimulator(now: number): boolean { return !this.enabled || (this.simInflightBytes === 0 && (now >= this.simNextAt || !this.competing(now))) }
  simulatorFrameTarget(): number {
    if (!this.enabled) return Number.POSITIVE_INFINITY
    return this.estimatedRate === 0 ? 16 * 1024 : clamp(this.estimatedRate, SIM_FRAME_MIN_BYTES, SIM_FRAME_MAX_BYTES)
  }
  mediaWireCap(): number {
    if (!this.enabled) return MEDIA_WIRE_MAX_BASE64_BYTES
    return this.estimatedRate === 0 ? 64 * 1024 : clamp(this.estimatedRate * 2, 64 * 1024, MEDIA_WIRE_MAX_BASE64_BYTES)
  }
  /** What a media preview may send: its base64 cap and whether the
   *  credit-only small ladder rungs may be used. Once the flag is on and the
   *  server negotiated credit, a preview sent before the first ACK already
   *  gets the cold policy: it will sit in the accounted queue the moment ACKs
   *  start, where a 500 KiB head with an unknown rate is only covered by the
   *  10 s stall. Flag off, or a server without credit, keeps 500 KiB. */
  mediaPolicy(): { maxWireBase64Bytes: number; creditActive: boolean } {
    if (this.enabled) return { maxWireBase64Bytes: this.mediaWireCap(), creditActive: true }
    if (this.windowCap > 0 && this.accountingEnabled) return { maxWireBase64Bytes: 64 * 1024, creditActive: true }
    return { maxWireBase64Bytes: MEDIA_WIRE_MAX_BASE64_BYTES, creditActive: false }
  }
  stallMs(): number {
    const oldest = this.sizes.values().next().value as SentMessage | undefined
    if (!oldest || oldest.bytes <= CREDIT_STALL_BIG_HEAD_BYTES || this.estimatedRate === 0) return CREDIT_STALL_BASE_MS
    return clamp(2_000 + 2 * oldest.bytes / this.estimatedRate * 1_000, CREDIT_STALL_BASE_MS, CREDIT_STALL_CAP_MS)
  }
  tickIdle(now: number): void {
    if (!this.enabled || this.inflightBytes !== 0 || now - this.lastActivityAt < CREDIT_IDLE_RESET_MS) return
    this.currentWindow = Math.min(this.currentWindow, Math.min(CREDIT_WINDOW_START_BYTES, this.windowCap))
    this.estimatedRate = Math.min(this.estimatedRate, CREDIT_WINDOW_START_BYTES / (CREDIT_WINDOW_TARGET_MS / 1_000))
    // Restart the growth budget from a positive base: an unknown rate (0) is
    // not a measured zero, and a zero entry would cap every later sample at 0.
    this.rateHistory = [{ at: now, rate: this.estimatedRate > 0 ? this.estimatedRate : this.currentWindow / (CREDIT_WINDOW_TARGET_MS / 1_000) }]
    this.lastActivityAt = now
  }
  stalled(now: number, stallMs = this.stallMs()): boolean {
    const oldest = this.sizes.values().next().value as SentMessage | undefined
    return this.enabled && this.inflightBytes > 0 && oldest !== undefined && now - Math.max(this.lastProgressAt, oldest.sentAt) >= stallMs
  }
  private competing(now: number): boolean { return this.ptyInflight > 0 || now - this.lastCompetingAt < SIM_COMPETE_HOLD_MS }
  private growthLimit(now: number): number {
    const first = this.rateHistory[0]
    if (!first) return 0

    // Apply the elapsed-time limit from each retained earlier estimate. This
    // preserves the within-first-second ramp and prevents a recent update from
    // jumping past a later low estimate even when an older point is mature.
    let limit = Number.POSITIVE_INFINITY
    for (const entry of this.rateHistory) {
      if (entry.at > now) break
      const elapsed = now - entry.at
      limit = Math.min(limit, entry.rate * Math.pow(CREDIT_WINDOW_RAMP_PER_SECOND, elapsed / 1_000))
    }
    return limit === Number.POSITIVE_INFINITY ? first.rate : limit
  }
  private recordRate(now: number): void {
    this.rateHistory.push({ at: now, rate: this.estimatedRate })
    // Keep the newest entry at or before now - 1 s and everything after it.
    const reference = now - 1_000
    let keepFrom = 0
    for (let i = 0; i < this.rateHistory.length; i++) if (this.rateHistory[i]!.at <= reference) keepFrom = i
    if (keepFrom > 0) this.rateHistory.splice(0, keepFrom)
  }
  private updateEstimate(now: number): void {
    const observed = this.sampleBytes * 1_000 / Math.max(this.sampleMs, 1)
    if (this.estimatedRate > 0 && observed < this.estimatedRate) {
      if (this.sampleSaturated || this.sampleBig) this.estimatedRate = observed
    } else {
      // Growth (including the cold first estimate) is bounded by elapsed time,
      // never by sample count: compressed or bursty ACKs cannot ramp W faster.
      this.estimatedRate = Math.max(this.estimatedRate, Math.min(observed, this.growthLimit(now)))
    }
    this.recordRate(now)
    const cap = this.windowCap || CREDIT_WINDOW_MAX_BYTES
    this.currentWindow = clamp(this.estimatedRate * CREDIT_WINDOW_TARGET_MS / 1_000, Math.min(CREDIT_WINDOW_MIN_BYTES, cap), cap)
    this.sampleBytes = 0; this.sampleMs = 0; this.sampleSaturated = false; this.sampleBig = false
  }
}

export function creditWindowBytes(raw: string | undefined): number {
  const value = Number(raw || 0)
  return Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), CREDIT_WINDOW_MAX_BYTES) : 0
}
export function wireBytes(data: unknown): number {
  if (typeof data === 'string') return Buffer.byteLength(data)
  if (Buffer.isBuffer(data)) return data.length
  if (data instanceof ArrayBuffer) return data.byteLength
  if (ArrayBuffer.isView(data)) return data.byteLength
  return Buffer.byteLength(String(data))
}
