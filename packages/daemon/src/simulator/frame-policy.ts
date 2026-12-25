/** Simulator frame sizing policy under credit flow control (pure). */
import { SIM_FRAME_MAX_BYTES } from '../ws/credit-window.js'

/**
 * sips -Z/-s formatOptions rungs, tried in order until the JPEG fits its
 * target. The last two keep a detailed 1179x2556 screen under the 16 KiB
 * floor (measured ~10.4 KB and ~3.9 KB where 480/25 is ~19.7 KB).
 */
export const SIM_JPEG_LADDER = [
  { max: 1280, quality: 60 },
  { max: 900, quality: 60 },
  { max: 640, quality: 40 },
  { max: 480, quality: 25 },
  { max: 360, quality: 20 },
  { max: 240, quality: 15 },
]

/** A session with no frame for this long may send its smallest rung over target. */
export const SIM_FALLBACK_AFTER_MS = 5_000

/**
 * A frame that fits its target is sent. One that no rung could fit is a
 * counted skip, except that a session silent for SIM_FALLBACK_AFTER_MS sends
 * its smallest rung if that is still within the 64 KiB wire bound the fixed
 * stall rule assumes; the stream never freezes permanently on content.
 */
export function simFrameDecision(input: { fits: boolean; wireBytes: number; now: number; lastSentAt: number }): 'send' | 'fallback' | 'skip' {
  if (input.fits) return 'send'
  if (input.wireBytes <= SIM_FRAME_MAX_BYTES && input.now - input.lastSentAt >= SIM_FALLBACK_AFTER_MS) return 'fallback'
  return 'skip'
}

/** Per-session frame timing for the fallback and the skip log, on the
 *  monotonic clock: a wall-clock step must not postpone the fallback. */
export class SimFrameGate {
  private lastSentAt: number
  private lastSkipLogAt = Number.NEGATIVE_INFINITY
  framesSkipped = 0

  constructor(private readonly clock: () => number = () => performance.now()) {
    this.lastSentAt = clock()
  }

  decide(input: { fits: boolean; wireBytes: number }): 'send' | 'fallback' | 'skip' {
    const decision = simFrameDecision({ ...input, now: this.clock(), lastSentAt: this.lastSentAt })
    if (decision === 'skip') this.framesSkipped++
    return decision
  }
  onSent(): void { this.lastSentAt = this.clock() }
  sinceLastSentMs(): number { return this.clock() - this.lastSentAt }
  /** True at most once per `intervalMs`, for rate-limited skip logging. */
  shouldLogSkip(intervalMs: number): boolean {
    const now = this.clock()
    if (now - this.lastSkipLogAt < intervalMs) return false
    this.lastSkipLogAt = now
    return true
  }
}
