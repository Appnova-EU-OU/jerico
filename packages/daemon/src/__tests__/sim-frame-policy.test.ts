import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CreditWindow, SIM_FRAME_MAX_BYTES } from '../ws/credit-window'
import { SIM_FALLBACK_AFTER_MS, SIM_JPEG_LADDER, SimFrameGate, simFrameDecision } from '../simulator/frame-policy'

describe('simulator frame policy at the lowest supported rate', () => {
  test('at a learned 8 KiB/s the frame target floor is 16 KiB and pacing admits a frame within 5 s', () => {
    const credit = new CreditWindow(128 * 1024)
    credit.acknowledge(0, 0)
    let t = 0
    for (let s = 1; s <= 20; s++) { credit.sent(8 * 1024, t); t += 1_000; credit.acknowledge(s, t) }
    expect(credit.rateBytesPerSecond).toBeLessThanOrEqual(8 * 1024)
    const target = credit.simulatorFrameTarget()
    expect(target).toBe(16 * 1024)
    credit.sent(target, t, true)
    credit.acknowledge(21, t + 2_000)
    expect(credit.admitSimulator(t + 5_000)).toBe(true)
  })

  test('a frame that fits its target is sent', () => {
    expect(simFrameDecision({ fits: true, wireBytes: 12_000, now: 10_000, lastSentAt: 9_000 })).toBe('send')
  })

  test('no rung fits: counted skip until the session has gone SIM_FALLBACK_AFTER_MS without a frame, then a bounded fallback', () => {
    expect(simFrameDecision({ fits: false, wireBytes: 20_000, now: 10_000, lastSentAt: 10_000 - SIM_FALLBACK_AFTER_MS + 1 })).toBe('skip')
    expect(simFrameDecision({ fits: false, wireBytes: 20_000, now: 10_000, lastSentAt: 10_000 - SIM_FALLBACK_AFTER_MS })).toBe('fallback')
  })

  test('the fallback never sends a frame above the 64 KiB wire bound', () => {
    expect(simFrameDecision({ fits: false, wireBytes: SIM_FRAME_MAX_BYTES + 1, now: 60_000, lastSentAt: 0 })).toBe('skip')
    expect(simFrameDecision({ fits: false, wireBytes: SIM_FRAME_MAX_BYTES, now: 60_000, lastSentAt: 0 })).toBe('fallback')
  })

  // Real sips on a photographic-like 1179x2556 screen (harness fixture, amp 220,
  // grain 10: the 1280/900/640/480 rungs measure about 409/204/57/20 KB, harder
  // than the review's 447/232/60/16 KB screen): the last rung must fit a
  // 16 KiB wire target with header room.
  test('the last ladder rung lands under the 16 KiB floor on a detailed screen', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-sim-ladder-'))
    try {
      const png = path.join(dir, 'screen.png'), jpg = path.join(dir, 'rung.jpg')
      const fixture = path.join(__dirname, '../../scripts/ws-liveness-harness/fixture.mjs')
      expect(spawnSync(process.execPath.includes('bun') ? 'node' : process.execPath, [fixture, png, '1179', '2556', '220', '720', '10']).status).toBe(0)
      const sizes: number[] = []
      for (const rung of SIM_JPEG_LADDER) {
        expect(spawnSync('/usr/bin/sips', ['-Z', String(rung.max), '-s', 'format', 'jpeg', '-s', 'formatOptions', String(rung.quality), png, '--out', jpg]).status).toBe(0)
        sizes.push(fs.statSync(jpg).size)
      }
      expect(sizes[3]).toBeGreaterThan(16 * 1024 - 64)
      expect(sizes.at(-1)!).toBeLessThanOrEqual(16 * 1024 - 64)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // R6 F11 (review R2 SOL6 R2-3): fallback timing must not follow the wall clock.
  test('a backward wall-clock jump does not postpone the fallback', () => {
    const realDateNow = Date.now
    const realPerfNow = performance.now
    let wall = 1_800_000_000_000
    let mono = 1_000
    Date.now = () => wall
    performance.now = () => mono
    try {
      const gate = new SimFrameGate()
      gate.onSent()
      wall -= 3_600_000
      mono += SIM_FALLBACK_AFTER_MS
      expect(gate.decide({ fits: false, wireBytes: 20_000 })).toBe('fallback')
      expect(gate.sinceLastSentMs()).toBe(SIM_FALLBACK_AFTER_MS)
    } finally {
      Date.now = realDateNow
      performance.now = realPerfNow
    }
  })
})
