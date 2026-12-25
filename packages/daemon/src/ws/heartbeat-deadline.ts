export interface HeartbeatDeadlineInput {
  now: number
  pingSentAt: number
  hardCapMs: number
  bufferedAmount: number
  bufferedAmountAtPing: number
  highWatermark: number
  inboundAfterPing: boolean
}

export function decideHeartbeatDeadline(input: HeartbeatDeadlineInput): 'defer' | 'terminate' {
  if (input.now - input.pingSentAt >= input.hardCapMs) return 'terminate'
  const drainingBacklog = input.bufferedAmountAtPing > input.highWatermark
    && input.bufferedAmount < input.bufferedAmountAtPing
  return input.inboundAfterPing || drainingBacklog ? 'defer' : 'terminate'
}
