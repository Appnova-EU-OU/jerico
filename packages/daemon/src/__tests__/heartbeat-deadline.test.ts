import { describe, expect, test } from 'bun:test'
import { decideHeartbeatDeadline } from '../ws/heartbeat-deadline.js'

const base = { now: 15_000, pingSentAt: 0, hardCapMs: 30_000, bufferedAmount: 0, bufferedAmountAtPing: 0, highWatermark: 131_072, inboundAfterPing: false }

describe('decideHeartbeatDeadline', () => {
  test('terminates with no evidence', () => expect(decideHeartbeatDeadline(base)).toBe('terminate'))
  test('defers for inbound after the ping', () => expect(decideHeartbeatDeadline({ ...base, inboundAfterPing: true })).toBe('defer'))
  test('does not count inbound before the ping', () => expect(decideHeartbeatDeadline(base)).toBe('terminate'))
  test('defers for a draining high backlog', () => expect(decideHeartbeatDeadline({ ...base, bufferedAmountAtPing: 200_000, bufferedAmount: 100_000 })).toBe('defer'))
  test('terminates for a growing backlog', () => expect(decideHeartbeatDeadline({ ...base, bufferedAmountAtPing: 200_000, bufferedAmount: 210_000 })).toBe('terminate'))
  test('terminates at the cap regardless of evidence', () => expect(decideHeartbeatDeadline({ ...base, now: 30_000, inboundAfterPing: true })).toBe('terminate'))
})
