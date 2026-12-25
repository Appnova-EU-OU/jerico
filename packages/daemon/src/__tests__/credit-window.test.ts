import { describe, expect, test } from 'bun:test'
import {
  CREDIT_IDLE_RESET_MS,
  CREDIT_STALL_BASE_MS,
  CREDIT_STALL_CAP_MS,
  CREDIT_WINDOW_MAX_BYTES,
  CREDIT_WINDOW_START_BYTES,
  CreditWindow,
  creditWindowBytes,
  wireBytes,
} from '../ws/credit-window'

describe('CreditWindow', () => {
  test('is inactive until the peer establishes a sequence baseline', () => {
    const credit = new CreditWindow(100)
    expect(credit.sent(50)).toBe(1)
    expect(credit.acknowledge(1, 100)).toBe(true)
    expect(credit.active).toBe(true)
    expect(credit.sent(101)).toBe(2)
    expect(credit.inflight).toBe(101)
    expect(credit.shouldPause).toBe(true)
  })

  test('releases daemon-side byte sizes only on cumulative progress', () => {
    const credit = new CreditWindow(100)
    credit.acknowledge(0, 0)
    credit.sent(60); credit.sent(60)
    expect(credit.shouldPause).toBe(true)
    expect(credit.acknowledge(1, 10)).toBe(true)
    expect(credit.inflight).toBe(60)
    expect(credit.shouldResume).toBe(false)
    expect(credit.acknowledge(2, 20)).toBe(true)
    expect(credit.inflight).toBe(0)
    expect(credit.shouldResume).toBe(true)
  })

  test('does not rebase first ACK over messages already sent from socket open', () => {
    const credit = new CreditWindow(100)
    for (let n = 0; n < 5; n++) credit.sent(10)
    expect(credit.acknowledge(2, 10)).toBe(true)
    for (let n = 0; n < 3; n++) credit.sent(10)
    expect(credit.acknowledge(5, 20)).toBe(true)
    expect(credit.inflight).toBe(30)
  })

  test('detects a stalled acknowledged stream without trusting kernel drain', () => {
    const credit = new CreditWindow(100)
    credit.acknowledge(0, 0); credit.sent(1, 0)
    expect(credit.stalled(9_999, 10_000)).toBe(false)
    expect(credit.stalled(10_000, 10_000)).toBe(true)
  })

  test('starts the stall clock at the oldest unacknowledged send after idle ACK progress', () => {
    const credit = new CreditWindow(1_000)
    credit.sent(500, 0)
    credit.acknowledge(1, 150)
    credit.sent(300, 10_100)

    expect(credit.stalled(10_200, 10_000)).toBe(false)
  })

  test('does not stall a slow-moving queue while cumulative ACKs keep advancing', () => {
    const credit = new CreditWindow(262_144)
    credit.acknowledge(0, 0)
    credit.sent(16_384, 0)
    credit.sent(16_384, 1_000)
    credit.acknowledge(1, 15_800)

    // The oldest outstanding send is 16 s old, but the server consumed a
    // message 200 ms ago. A slow link must not be judged as a stalled peer.
    expect(credit.stalled(16_000, 10_000)).toBe(false)
  })

  test('still stalls an unacknowledged send and a stream whose ACKs stop', () => {
    const noAck = new CreditWindow(1_000)
    noAck.acknowledge(0, 0)
    noAck.sent(300, 0)
    expect(noAck.stalled(10_000, 10_000)).toBe(true)

    const stoppedAcks = new CreditWindow(1_000)
    stoppedAcks.acknowledge(0, 0)
    stoppedAcks.sent(300, 0)
    stoppedAcks.acknowledge(1, 100)
    stoppedAcks.sent(300, 1_000)
    stoppedAcks.sent(300, 9_000)
    expect(stoppedAcks.stalled(10_999, 10_000)).toBe(false)
    expect(stoppedAcks.stalled(11_000, 10_000)).toBe(true)
  })

  test('drops retained accounting while preserving socket-open sequence for an old or silent server', () => {
    const credit = new CreditWindow(100)
    credit.sent(60, 0)
    credit.setAccountingEnabled(false)
    credit.sent(60, 1)
    expect(credit.inflight).toBe(0)
    expect(credit.active).toBe(false)

    credit.setAccountingEnabled(true)
    credit.sent(60, 2)
    expect(credit.acknowledge(3, 3)).toBe(true)
    expect(credit.inflight).toBe(0)
  })

  test('admits one oversized simulator frame from idle, then blocks the next frame until ACK progress', () => {
    const credit = new CreditWindow(100)
    credit.acknowledge(0, 0)
    expect(credit.shouldAdmitFrame).toBe(true)

    credit.sent(405 * 1024, 1, true)
    expect(credit.shouldAdmitFrame).toBe(false)
    credit.acknowledge(1, 2)
    expect(credit.shouldAdmitFrame).toBe(true)
  })

  test('uses UTF-8 bytes only locally and keeps zero/unset flag off', () => {
    expect(wireBytes('é')).toBe(2)
    expect(creditWindowBytes(undefined)).toBe(0)
    expect(creditWindowBytes('0')).toBe(0)
    expect(creditWindowBytes('262144')).toBe(CREDIT_WINDOW_MAX_BYTES)
  })

  test('excludes a simulator frame from PTY pause arithmetic while retaining it for ACK accounting', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    credit.sent(64 * 1024, 1, true)
    credit.sent(32 * 1024, 2)
    expect(credit.inflight).toBe(96 * 1024)
    expect(credit.simInflight).toBe(64 * 1024)
    expect(credit.ptyInflight).toBe(32 * 1024)
    expect(credit.shouldPause).toBe(false)
  })

  test('keeps exactly one simulator frame in flight and applies pacing after ACK progress', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    expect(credit.admitSimulator(0)).toBe(true)
    credit.sent(16 * 1024, 0, true)
    expect(credit.admitSimulator(1)).toBe(false)
    // Cold start: no measured rate when the frame left, so only the in-flight bound applies.
    credit.acknowledge(1, 2_000)
    expect(credit.rateBytesPerSecond).toBeGreaterThan(0)
    expect(credit.admitSimulator(2_000)).toBe(true)
    // With a measured rate R the next frame is paced to <= R/2.
    const rate = credit.rateBytesPerSecond
    credit.sent(16 * 1024, 2_000, true)
    credit.acknowledge(2, 3_000)
    const nextAt = 2_000 + 16 * 1024 / (rate * 0.5) * 1_000
    credit.sent(1_024, 3_001) // Competing PTY remains in flight through the pacing deadline.
    expect(credit.admitSimulator(nextAt - 1)).toBe(false)
    expect(credit.admitSimulator(nextAt)).toBe(true)
  })

  test('admits simulator work immediately when SIM traffic is the only traffic', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    credit.sent(16 * 1024, 0)
    credit.acknowledge(1, 2_000)
    credit.sent(16 * 1024, 2_000, true)
    credit.acknowledge(2, 2_001)

    // The measured-rate send sets a future pacing deadline. With no competition,
    // simulator work is still admitted before that deadline.
    expect(credit.admitSimulator(2_002)).toBe(true)
  })

  test('holds SIM pacing for 2 s after a competing 1 KiB PTY send, then releases at the boundary', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    credit.sent(16 * 1024, 0)
    credit.acknowledge(1, 2_000)
    credit.sent(16 * 1024, 2_000, true)
    credit.acknowledge(2, 2_001)
    const t = 2_100
    const competitor = credit.sent(1_024, t)!
    credit.acknowledge(competitor, t + 1)
    expect(credit.ptyInflight).toBe(0)
    expect(credit.admitSimulator(t + 2_000 - 1)).toBe(false)
    expect(credit.admitSimulator(t + 2_000)).toBe(true)
    expect(credit.admitSimulator(t + 2_000 + 1)).toBe(true)
  })

  test('does not pace after a sub-threshold non-simulator send', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    credit.sent(16 * 1024, 0)
    credit.acknowledge(1, 2_000)
    credit.sent(16 * 1024, 2_000, true)
    credit.acknowledge(2, 2_001)
    const small = credit.sent(100, 2_100)!
    credit.acknowledge(small, 2_101)

    expect(credit.ptyInflight).toBe(0)
    expect(credit.admitSimulator(2_101)).toBe(true)
  })

  test('engages competition at exactly 512 bytes but not at 511 bytes', () => {
    const makeCredit = (): CreditWindow => {
      const credit = new CreditWindow(128 * 1024)
      credit.acknowledge(0, 0)
      credit.sent(16 * 1024, 0, true)
      credit.acknowledge(1, 2_000)
      credit.sent(16 * 1024, 2_000, true)
      credit.acknowledge(2, 2_001)
      return credit
    }

    const atBoundary = makeCredit()
    const boundarySeq = atBoundary.sent(512, 2_100)!
    atBoundary.acknowledge(boundarySeq, 2_101)
    expect(atBoundary.admitSimulator(2_102)).toBe(false)

    const belowBoundary = makeCredit()
    const belowSeq = belowBoundary.sent(511, 2_100)!
    belowBoundary.acknowledge(belowSeq, 2_101)
    expect(belowBoundary.admitSimulator(2_102)).toBe(true)
  })

  test('continues pacing while PTY bytes remain in flight beyond the competition hold', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    credit.sent(16 * 1024, 0)
    credit.acknowledge(1, 2_000)
    credit.sent(16 * 1024, 2_000, true)
    credit.acknowledge(2, 2_001)
    credit.sent(1_024, 2_100)

    expect(credit.ptyInflight).toBe(1_024)
    expect(credit.admitSimulator(2_100 + 2_000 + 1)).toBe(false)
  })

  test('paces the next simulator frame after a competing PTY send arrives between frames', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    credit.sent(16 * 1024, 0)
    credit.acknowledge(1, 2_000)
    expect(credit.admitSimulator(2_000)).toBe(true)
    const competitor = credit.sent(1_024, 2_100)!
    credit.acknowledge(competitor, 2_101)
    credit.sent(16 * 1024, 2_200, true)

    expect(credit.admitSimulator(4_101)).toBe(false)
    credit.acknowledge(3, 4_102)
    expect(credit.admitSimulator(4_102)).toBe(true)
  })

  test('clears recent competition on disable while preserving competition after re-enable', () => {
    const cleared = new CreditWindow(128 * 1024)
    cleared.acknowledge(0, 0)
    const competitor = cleared.sent(1_024, 2_100)!
    cleared.acknowledge(competitor, 2_101)
    cleared.setAccountingEnabled(false)
    cleared.setAccountingEnabled(true)
    cleared.acknowledge(competitor, 2_102) // Re-enable accounting; the old ACK is intentionally a no-op.
    const firstSim = cleared.sent(16 * 1024, 2_102, true)!
    cleared.acknowledge(firstSim, 2_103) // Establish a measured rate after the reset.
    const freshSim = cleared.sent(16 * 1024, 2_103, true)!
    cleared.acknowledge(freshSim, 2_104)
    // The fresh simulator send set simNextAt in the future. Admission before it
    // is allowed only because disabling accounting cleared the old competition.
    expect(cleared.admitSimulator(2_105)).toBe(true)

    const competingAfterEnable = new CreditWindow(128 * 1024)
    competingAfterEnable.acknowledge(0, 0)
    const oldCompetitor = competingAfterEnable.sent(1_024, 2_100)!
    competingAfterEnable.acknowledge(oldCompetitor, 2_101)
    competingAfterEnable.setAccountingEnabled(false)
    competingAfterEnable.setAccountingEnabled(true)
    competingAfterEnable.acknowledge(oldCompetitor, 2_102)
    const newCompetitor = competingAfterEnable.sent(1_024, 2_102)!
    competingAfterEnable.acknowledge(newCompetitor, 2_103)
    const firstSimAfterEnable = competingAfterEnable.sent(16 * 1024, 2_103, true)!
    competingAfterEnable.acknowledge(firstSimAfterEnable, 2_104)
    const freshSimAfterCompetition = competingAfterEnable.sent(16 * 1024, 2_104, true)!
    competingAfterEnable.acknowledge(freshSimAfterCompetition, 2_105)
    expect(competingAfterEnable.admitSimulator(2_106)).toBe(false)
  })

  test('uses a fixed stall for small heads and a capped scaled stall for media heads', () => {
    const small = new CreditWindow(128 * 1024)
    small.acknowledge(0, 0); small.sent(64 * 1024, 0)
    expect(small.stallMs()).toBe(CREDIT_STALL_BASE_MS)

    const media = new CreditWindow(128 * 1024)
    media.acknowledge(0, 0)
    media.sent(32 * 1024, 0)
    media.acknowledge(1, 1_000)
    media.sent(500 * 1024, 1_000)
    expect(media.stallMs()).toBe(CREDIT_STALL_CAP_MS)
  })

  test('ramps upward no faster than 1.25x and resets an idle window', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    credit.sent(16 * 1024, 0)
    credit.acknowledge(1, 10)
    expect(credit.windowBytes).toBeLessThanOrEqual(CREDIT_WINDOW_START_BYTES * 1.25)
    credit.tickIdle(10 + CREDIT_IDLE_RESET_MS)
    expect(credit.windowBytes).toBeLessThanOrEqual(CREDIT_WINDOW_START_BYTES)
  })

  test('caps simulator and media producer budgets under the active credit flag', () => {
    const credit = new CreditWindow(128 * 1024)
    expect(credit.simulatorFrameTarget()).toBe(Infinity)
    expect(credit.mediaWireCap()).toBe(500 * 1024)
    credit.acknowledge(0, 0)
    expect(credit.simulatorFrameTarget()).toBe(16 * 1024)
    expect(credit.mediaWireCap()).toBe(64 * 1024)
  })

  // Drives saturated one-second samples at `rate` B/s (messages of at most
  // 16 KiB, all ACKed at the end of each second) until W converges.
  const lastSeq = new WeakMap<CreditWindow, number>()
  function saturate(credit: CreditWindow, rate: number, from: number, seconds: number): number {
    const size = Math.min(16 * 1024, rate)
    let t = from
    let seq = lastSeq.get(credit) ?? 0
    for (let s = 0; s < seconds; s++) {
      for (let sent = 0; sent < rate; sent += size) seq = credit.sent(size, t)!
      t += 1_000
      credit.acknowledge(seq, t)
    }
    lastSeq.set(credit, seq)
    return t
  }

  test('a 128 KiB media head at 8 KiB/s survives 15 s (only heads > 64 KiB scale the stall)', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    const t = saturate(credit, 8 * 1024, 0, 10)
    expect(credit.rateBytesPerSecond).toBeLessThanOrEqual(8 * 1024)
    credit.sent(128 * 1024, t)
    expect(credit.stallMs()).toBeGreaterThan(15_000)
    expect(credit.stalled(t + 15_000)).toBe(false)
  })

  test('a stopped reader with a 500 KiB head is detected within 18.2 s', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    const t = saturate(credit, 8 * 1024, 0, 10)
    credit.sent(500 * 1024, t)
    // The 200 ms drain tick checks stalled(); detection lands at the first tick >= stallMs.
    expect(credit.stalled(t + 18_000)).toBe(true)
    expect(Math.ceil(credit.stallMs() / 200) * 200).toBeLessThanOrEqual(18_200)
  })

  test('sparse PTY does not shrink W below 64 KiB at a true 256 KiB/s', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    let t = saturate(credit, 256 * 1024, 0, 30)
    expect(credit.windowBytes).toBe(128 * 1024)
    let seq = lastSeq.get(credit)!
    // App-limited trickle: 200 B per second, each ACKed by the 250 ms ACK timer.
    for (let n = 0; n < 20; n++) {
      seq = credit.sent(200, t)!
      credit.acknowledge(seq, t + 250)
      t += 1_000
    }
    expect(credit.windowBytes).toBeGreaterThanOrEqual(64 * 1024)
  })

  test('a single fast ACK cannot raise W by more than 1.25x per second', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    const t = saturate(credit, 8 * 1024, 0, 10)
    const before = credit.windowBytes
    expect(before).toBeLessThan(128 * 1024 / 1.25)
    const seq = credit.sent(16 * 1024, t)!
    credit.acknowledge(seq, t + 10)
    expect(credit.windowBytes).toBeLessThanOrEqual(before * 1.25 + 1)
  })

  test('a collapse to 8 KiB/s commits at most 16 s of data even with a larger flag', () => {
    const credit = new CreditWindow(1024 * 1024)
    credit.acknowledge(0, 0)
    saturate(credit, 1024 * 1024, 0, 40)
    expect(credit.windowBytes / (8 * 1024)).toBeLessThanOrEqual(16)
  })

  // R2 D3: W grows at most x1.25 per elapsed second, measured from activation
  // across consecutive updates, however many fast samples arrive in between.
  function ackTrain(spacingMs: number, count: number): Array<{ t: number; w: number }> {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    const out: Array<{ t: number; w: number }> = []
    for (let i = 0; i < count; i++) {
      credit.sent(16 * 1024, i * spacingMs)
      const t = (i + 1) * spacingMs
      credit.acknowledge(i + 1, t)
      out.push({ t, w: credit.windowBytes })
    }
    return out
  }
  const rampBound = (t: number): number => CREDIT_WINDOW_START_BYTES * Math.pow(1.25, t / 1_000) + 1

  test('seven 16 KiB ACKs 10 ms apart cannot ramp W faster than x1.25 per elapsed second', () => {
    for (const { t, w } of ackTrain(10, 7)) expect(w).toBeLessThanOrEqual(rampBound(t))
  })

  test('seven 16 KiB ACKs 250 ms apart cannot ramp W faster than x1.25 per elapsed second', () => {
    for (const { t, w } of ackTrain(250, 7)) expect(w).toBeLessThanOrEqual(rampBound(t))
  })

  test('an ACK train over 4 s still grows W as the budget allows', () => {
    const train = ackTrain(250, 16)
    const last = train.at(-1)!
    expect(last.t).toBe(4_000)
    expect(last.w).toBeLessThanOrEqual(rampBound(last.t))
    expect(last.w).toBeGreaterThanOrEqual(CREDIT_WINDOW_START_BYTES * Math.pow(1.25, 3))
  })

  test('disabling accounting resets the estimator, window and simulator pacing but keeps socket sequence numbers', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    credit.sent(16 * 1024, 0)
    credit.acknowledge(1, 2_000)
    expect(credit.rateBytesPerSecond).toBeGreaterThan(0)
    credit.sent(16 * 1024, 2_000, true)
    expect(credit.admitSimulator(2_100)).toBe(false)

    credit.setAccountingEnabled(false)
    expect(credit.rateBytesPerSecond).toBe(0)
    expect(credit.windowBytes).toBe(CREDIT_WINDOW_START_BYTES)
    expect(credit.admitSimulator(2_100)).toBe(true)

    credit.setAccountingEnabled(true)
    expect(credit.acknowledge(2, 2_100)).toBe(true)
    expect(credit.inflight).toBe(0)
    expect(credit.rateBytesPerSecond).toBe(0)
    expect(credit.windowBytes).toBe(CREDIT_WINDOW_START_BYTES)
    expect(credit.simulatorFrameTarget()).toBe(16 * 1024)
    expect(credit.admitSimulator(2_100)).toBe(true)
    // The sequence survives: the next send is #3 and a cumulative ACK of 3 releases it.
    expect(credit.sent(1_000, 2_200)).toBe(3)
    expect(credit.acknowledge(3, 2_300)).toBe(true)
    expect(credit.inflight).toBe(0)
  })

  test('#721: a simulator frame still in flight does not hold the PTY paused once PTY bytes drain below W/2', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    credit.sent(40 * 1024, 0)          // PTY, seq 1
    credit.sent(64 * 1024, 1, true)    // simulator frame, seq 2
    credit.sent(8 * 1024, 2)           // PTY, seq 3
    expect(credit.shouldPause).toBe(true)
    credit.acknowledge(1, 3)
    expect(credit.simInflight).toBe(64 * 1024)
    expect(credit.ptyInflight).toBe(8 * 1024)
    expect(credit.shouldResume).toBe(true)
  })

  // R6 F7 (review R2 SOL61 N1): an idle reset while the rate is still unknown
  // must not freeze learning at zero.
  test('an idle unknown-rate connection learns a rate again after traffic resumes', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.sent(500, 0)
    credit.acknowledge(1, 250)            // < 1 s and < 16 KiB: rate stays unknown
    expect(credit.rateBytesPerSecond).toBe(0)
    credit.tickIdle(30_250)
    for (let i = 0; i < 10; i++) {
      credit.sent(16 * 1024, 31_000 + i * 1_000)
      credit.acknowledge(i + 2, 31_250 + i * 1_000)
    }
    expect(credit.rateBytesPerSecond).toBeGreaterThan(0)
    expect(credit.windowBytes).toBeGreaterThan(CREDIT_WINDOW_START_BYTES)
    // ...but no faster than the growth budget from the reset (W_START at 30.25 s).
    expect(credit.windowBytes).toBeLessThanOrEqual(CREDIT_WINDOW_START_BYTES * Math.pow(1.25, (40_250 - 30_250) / 1_000) + 1)
  })

  test('an idle reset of a known rate still caps it and lets it regrow within the budget', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    let seq = 0, t = 0
    for (let s = 0; s < 30; s++) { for (let k = 0; k < 16; k++) seq = credit.sent(16 * 1024, t)!; t += 1_000; credit.acknowledge(seq, t) }
    expect(credit.windowBytes).toBe(128 * 1024)
    t += CREDIT_IDLE_RESET_MS
    credit.tickIdle(t)
    expect(credit.windowBytes).toBeLessThanOrEqual(CREDIT_WINDOW_START_BYTES)
    for (let s = 0; s < 5; s++) { for (let k = 0; k < 16; k++) seq = credit.sent(16 * 1024, t)!; t += 1_000; credit.acknowledge(seq, t) }
    expect(credit.windowBytes).toBeGreaterThan(CREDIT_WINDOW_START_BYTES)
    expect(credit.windowBytes).toBeLessThanOrEqual(CREDIT_WINDOW_START_BYTES * Math.pow(1.25, 5) + 1)
  })

  // R6 F8 (review R2 SOL6 R2-1): a downward update needs >= 8 KiB of released
  // bytes; one tiny delayed ACK must not collapse a saturated estimate.
  function warmAt(rate: number, seconds: number): { credit: CreditWindow; t: number; seq: number } {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    let t = 0, seq = 0
    const size = Math.min(16 * 1024, rate)
    for (let s = 0; s < seconds; s++) {
      for (let sent = 0; sent < rate; sent += size) seq = credit.sent(size, t)!
      t += 1_000
      credit.acknowledge(seq, t)
    }
    return { credit, t, seq }
  }

  test('the 1,238 B delayed ACK no longer drops the rate, and the following 64 KiB ACK leaves W at the cap', () => {
    const { credit, t, seq } = warmAt(256 * 1024, 30)
    const before = credit.rateBytesPerSecond
    expect(credit.windowBytes).toBe(128 * 1024)
    credit.sent(1_238, t)
    credit.sent(64 * 1024, t)
    credit.acknowledge(seq + 1, t + 1_000)
    expect(credit.rateBytesPerSecond).toBe(before)
    expect(credit.windowBytes).toBe(128 * 1024)
    credit.acknowledge(seq + 2, t + 2_000)
    expect(credit.windowBytes).toBe(128 * 1024)
  })

  for (const to of [16 * 1024, 8 * 1024]) {
    test(`a genuine collapse 256 KiB/s -> ${to / 1024} KiB/s still converges within two samples`, () => {
      const { credit, t: t0, seq: s0 } = warmAt(256 * 1024, 30)
      let t = t0, seq = s0
      // Queue a full window, then the link drains `to` bytes per second in `to`-sized messages.
      const first = seq + 1
      for (let sent = 0; sent < 256 * 1024; sent += to) seq = credit.sent(to, t)!
      let acked = first - 1
      for (let s = 1; s <= 2; s++) { t += 1_000; acked += 1; credit.acknowledge(acked, t) }
      expect(credit.rateBytesPerSecond).toBeLessThanOrEqual(to * 1.1)
      expect(credit.windowBytes).toBeLessThanOrEqual(Math.max(16 * 1024, to * 5 * 1.1))
    })
  }

  test('simulator pacing never assumes a link slower than the supported 8 KiB/s once a rate exists', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    // A genuine 4 KiB/s: 8 KiB released every 2 s.
    let t = 0
    for (let s = 1; s <= 10; s++) { credit.sent(8 * 1024, t); t += 2_000; credit.acknowledge(s, t) }
    expect(credit.rateBytesPerSecond).toBeLessThan(8 * 1024)
    credit.sent(16 * 1024, t, true)
    credit.acknowledge(11, t + 100)
    expect(credit.admitSimulator(t + 4_000)).toBe(true)
  })

  // R6 F12: a media request between credit negotiation and the first ACK.
  test('flag ON and credit negotiated but not yet ACKed: media uses the cold 64 KiB cap and the credit ladder', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.setAccountingEnabled(false)   // socket open, as the client does
    credit.setAccountingEnabled(true)    // server negotiated creditAckV1
    credit.sent(2_000, 0)                // traffic before the first rx_progress
    expect(credit.active).toBe(false)
    expect(credit.mediaPolicy()).toEqual({ maxWireBase64Bytes: 64 * 1024, creditActive: true })
  })

  test('flag ON with a server that never negotiated credit keeps the pre-credit media policy', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.setAccountingEnabled(false)
    expect(credit.mediaPolicy()).toEqual({ maxWireBase64Bytes: 500 * 1024, creditActive: false })
  })

  test('flag OFF keeps the pre-credit media policy whatever the accounting state', () => {
    const credit = new CreditWindow(0)
    expect(credit.mediaPolicy()).toEqual({ maxWireBase64Bytes: 500 * 1024, creditActive: false })
    credit.setAccountingEnabled(false)
    expect(credit.mediaPolicy()).toEqual({ maxWireBase64Bytes: 500 * 1024, creditActive: false })
  })

  // The saturated-only decrease guard, with samples that carry >= 8 KiB (the
  // 200 B trickle above no longer closes a sample since R6 F8): an app-limited
  // 9 KiB message per second whose ACK takes a second is not link evidence.
  test('app-limited 9 KiB samples do not shrink W below 64 KiB at a true 256 KiB/s', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    let t = saturate(credit, 256 * 1024, 0, 30)
    expect(credit.windowBytes).toBe(128 * 1024)
    let seq = lastSeq.get(credit)!
    for (let n = 0; n < 20; n++) {
      seq = credit.sent(9 * 1024, t)!
      credit.acknowledge(seq, t + 1_000)
      t += 1_000
    }
    expect(credit.windowBytes).toBeGreaterThanOrEqual(64 * 1024)
  })

  test('compounds the growth budget across a sparse ten second sample gap', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)

    let seq = credit.sent(16 * 1024, 0)!
    credit.acknowledge(seq, 1_000)
    const priorRate = credit.rateBytesPerSecond

    seq = credit.sent(1_000_000, 10_000)!
    credit.acknowledge(seq, 11_000)

    expect(credit.rateBytesPerSecond).toBeCloseTo(priorRate * 1.25 ** 10, 6)
  })

  test('every retained estimate respects the elapsed-time growth contract', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)

    // Seeded, irregular sample spans emulate sparse simulator ACKs while large
    // observations keep the upper-bound path active.
    let seed = 0x5eed1234
    let now = 0
    let seq = 0
    for (let n = 0; n < 80; n++) {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0
      const span = 1_000 + (seed % 7_001)
      const sentAt = now
      seq = credit.sent(1_000_000, sentAt)!
      now += span
      credit.acknowledge(seq, now)

      const history = (credit as unknown as { rateHistory: Array<{ at: number; rate: number }> }).rateHistory
      for (let i = 0; i < history.length; i++) {
        for (let j = i + 1; j < history.length; j++) {
          const elapsed = history[j]!.at - history[i]!.at
          if (elapsed >= 1_000) {
            expect(history[j]!.rate).toBeLessThanOrEqual(
              history[i]!.rate * 1.25 ** (elapsed / 1_000) + 1e-9,
            )
          }
        }
      }
    }
  })

  test('a later lower retained estimate remains a stricter growth bound', () => {
    const credit = new CreditWindow(128 * 1024)
    const internals = credit as unknown as {
      rateHistory: Array<{ at: number; rate: number }>
      growthLimit: (now: number) => number
    }
    internals.rateHistory = [{ at: 0, rate: 100 }, { at: 1_000, rate: 10 }]

    expect(internals.growthLimit(1_500)).toBeCloseTo(10 * 1.25 ** 0.5, 10)
  })

  test('uses the earliest retained estimate when now predates the whole history', () => {
    const credit = new CreditWindow(128 * 1024)
    const internals = credit as unknown as {
      rateHistory: Array<{ at: number; rate: number }>
      growthLimit: (now: number) => number
    }
    internals.rateHistory = [{ at: 1_000, rate: 10 }, { at: 2_000, rate: 20 }]

    expect(internals.growthLimit(500)).toBe(10)
    expect(internals.growthLimit(500)).not.toBe(Number.POSITIVE_INFINITY)
  })
})
