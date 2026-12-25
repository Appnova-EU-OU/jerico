import { randomUUID } from 'node:crypto'
import { subscriberIdFor } from './route.js'
import { orchestratorPoller } from './instance.js'

export type Consumer = { agentId: string; panelInstanceId: number; projectId: string; spawnAttemptId: string; consumerEpoch: string }
export type DutyHint = Consumer & { type: 'duty_inbox_hint'; version: 1; offerId: string; fingerprint: string; unreadCount: number }
export type DutyHintStatus = 'accepted' | 'duplicate' | 'no_subscriber' | 'unsupported' | 'stale_target' | 'unavailable'
type ConsumerState = import('@jerico/shared').DutyInboxConsumerStateMessage

/** Broker registrations are metadata only. The broker alone can emit a line. */
export class DutyHintConsumers {
  private readonly current = new Map<string, Consumer>()
  constructor(private readonly emit: (state: ConsumerState) => void, private readonly publish = orchestratorPoller.publish.bind(orchestratorPoller)) {}
  register(value: Omit<Consumer, 'consumerEpoch'>): Consumer {
    const consumer = { ...value, consumerEpoch: randomUUID() }; this.current.set(subscriberIdFor(value.agentId, value.panelInstanceId), consumer)
    this.emit({ type: 'duty_inbox_consumer_state', ...consumer, qualified: true }); return consumer
  }
  remove(agentId: string, instanceId: number): void {
    const key = subscriberIdFor(agentId, instanceId); const consumer = this.current.get(key); if (!consumer) return
    this.current.delete(key); this.emit({ type: 'duty_inbox_consumer_state', ...consumer, consumerEpoch: null, previousConsumerEpoch: consumer.consumerEpoch, qualified: false })
  }
  replay(): void { for (const consumer of this.current.values()) this.emit({ type: 'duty_inbox_consumer_state', ...consumer, qualified: true }) }
  offer(hint: DutyHint, live: { panelInstanceId?: number; spawnAttemptId?: string; projectId?: string; role?: string; agentKey?: string }): DutyHintStatus {
    if (live.panelInstanceId !== hint.panelInstanceId || live.spawnAttemptId !== hint.spawnAttemptId || live.projectId !== hint.projectId || live.role !== 'orchestrator') return 'stale_target'
    if (live.agentKey !== 'claude') return 'unsupported'
    const subscriber = subscriberIdFor(hint.agentId, hint.panelInstanceId); const consumer = this.current.get(subscriber)
    if (!consumer || consumer.consumerEpoch !== hint.consumerEpoch || consumer.projectId !== hint.projectId || consumer.spawnAttemptId !== hint.spawnAttemptId) return 'no_subscriber'
    if (hint.version !== 1 || typeof hint.projectId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(hint.projectId) || !Number.isSafeInteger(hint.unreadCount) || hint.unreadCount < 1 || typeof hint.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(hint.fingerprint) || typeof hint.offerId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(hint.offerId)) return 'unavailable'
    const payload = `[Duty inbox v1] project=${hint.projectId} unread=${hint.unreadCount}. Call bridge_duty_inbox to list and review.`
    if (Buffer.byteLength(payload, 'utf8') > 512) return 'unavailable'
    const result = this.publish(subscriber, { watchId: 'duty-inbox', idempotencyKey: `duty-inbox:${hint.consumerEpoch}:${hint.fingerprint}`, kind: 'duty.inbox', payload })
    if (result.published) return 'accepted'
    if (result.reason === 'duplicate') return 'duplicate'
    return result.reason === 'no_subscriber' ? 'no_subscriber' : 'unavailable'
  }
}

let stateSink: ((state: ConsumerState) => void) | undefined
export const dutyHintConsumers = new DutyHintConsumers(state => stateSink?.(state))
export function setDutyHintStateSink(sink: typeof stateSink): void { stateSink = sink }
