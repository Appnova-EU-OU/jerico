import type { PtyManager } from '../pty/manager.js'
import { getDutyNativeRuntime } from './duty-native-runtime.js'
import type { LeaseEvent, NativeBinding } from './duty-channel.js'

type Socket = { readyState: number; send(data: string): void }
type NativeHint = { type: 'duty_inbox_hint'; version: 1; transport: 'native_channel_v1'; evidence: 'channel_nonce_roundtrip_v1'; agentId: string; daemonId: string; workspaceId: string; projectId: string; panelInstanceId: number; spawnAttemptId: string; consumerEpoch: string; offerId: string; fingerprint: string; unreadCount: number }
const safe = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(v)
const fields = ['type','version','transport','evidence','agentId','daemonId','workspaceId','projectId','panelInstanceId','spawnAttemptId','consumerEpoch','offerId','fingerprint','unreadCount'].sort().join(',')
export function parseNativeDutyHint(value: unknown): NativeHint | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const m = value as Record<string, unknown>
  if (Object.keys(m).sort().join(',') !== fields || m.type !== 'duty_inbox_hint' || m.version !== 1 || m.transport !== 'native_channel_v1' || m.evidence !== 'channel_nonce_roundtrip_v1' || ![m.agentId,m.daemonId,m.workspaceId,m.projectId,m.spawnAttemptId,m.consumerEpoch,m.offerId].every(safe) || !Number.isSafeInteger(m.panelInstanceId) || (m.panelInstanceId as number) < 0 || !Number.isSafeInteger(m.unreadCount) || (m.unreadCount as number) < 1 || typeof m.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(m.fingerprint)) return null
  return m as NativeHint
}
const streamKey = (agent: string, instance: number, spawn: string) => JSON.stringify([agent, instance, spawn])
const tag = { transport: 'native_channel_v1' as const, evidence: 'channel_nonce_roundtrip_v1' as const }
type Tracked = { epoch: string; fingerprint: string; offers: Map<string, { socket: Socket; terminal: boolean }> }
/** One router per daemon manager; current socket negotiation never creates proof. */
export class DutyNativeWsRouter {
  private socket?: Socket
  private enabled = false
  private readonly runtime
  private readonly announced = new Map<string, string>()
  private readonly streams = new Map<string, Tracked>()
  private readonly replacing = new Map<string, Tracked>()
  private readonly refusals = new Map<string, { epoch: string; fingerprint: string; offers: Set<string> }>()
  constructor(private readonly manager: PtyManager, private readonly daemonId: string) {
    this.runtime = getDutyNativeRuntime(manager)
    this.runtime.setSink(event => this.forward(event))
  }
  private active(socket = this.socket): socket is Socket { return !!socket && socket === this.socket && this.enabled && socket.readyState === 1 && this.manager.getCurrentWs() === socket }
  bind(socket: Socket, enabled: boolean): void { this.socket = socket; this.enabled = enabled; this.announced.clear() }
  disconnect(socket: Socket): void { if (this.socket === socket) { this.enabled = false; this.socket = undefined; this.announced.clear() } }
  private send(frame: unknown): void { if (this.active()) { try { this.socket!.send(JSON.stringify(frame)) } catch { /* publication is advisory; preserve the local lease */ } } }
  private state(binding: NativeBinding, epoch: string, cooldown: number): void {
    if (!this.active()) return
    const key = streamKey(binding.agentId, binding.panelInstanceId, binding.spawnAttemptId)
    this.announced.set(key, epoch)
    this.send({ type: 'duty_inbox_consumer_state', version: 1, ...tag, agentId: binding.agentId, workspaceId: binding.workspaceId, projectId: binding.projectId, panelInstanceId: binding.panelInstanceId, spawnAttemptId: binding.spawnAttemptId, consumerEpoch: epoch, qualified: true, startupCooldownMs: cooldown })
  }
  replay(): void { if (!this.active()) return; for (const item of this.runtime.replay()) this.state(item.binding, item.consumerEpoch, item.startupCooldownMs) }
  private forward(event: LeaseEvent): void {
    const b = event.binding; const key = streamKey(b.agentId, b.panelInstanceId, b.spawnAttemptId)
    if (event.type === 'removed') {
      const announced = this.announced.get(key) === event.consumerEpoch
      this.announced.delete(key); this.streams.delete(key); this.replacing.delete(key); this.refusals.delete(key)
      if (announced && this.active()) this.send({ type: 'duty_inbox_consumer_state', version: 1, ...tag, agentId: b.agentId, workspaceId: b.workspaceId, projectId: b.projectId, panelInstanceId: b.panelInstanceId, spawnAttemptId: b.spawnAttemptId, consumerEpoch: null, previousConsumerEpoch: event.consumerEpoch, qualified: false })
      return
    }
    if (!this.active()) return
    if (event.type === 'qualified') { this.state(b, event.consumerEpoch, event.startupCooldownMs); return }
    const o = event.offer; const current = this.streams.get(key); const prior = this.replacing.get(key)
    const s = current?.epoch === o.consumerEpoch && current.fingerprint === o.fingerprint ? current : prior
    const issued = s?.offers.get(o.offerId)
    if (!s || s.epoch !== o.consumerEpoch || s.fingerprint !== o.fingerprint || !issued || issued.socket !== this.socket) return
    if (event.type === 'result') { if (issued.terminal) return; issued.terminal = true }
    if (!this.runtime.replay().some(x => x.consumerEpoch === o.consumerEpoch && x.binding.agentId === b.agentId && x.binding.panelInstanceId === b.panelInstanceId && x.binding.spawnAttemptId === b.spawnAttemptId && x.binding.projectId === b.projectId && x.binding.workspaceId === b.workspaceId)) return
    const base = { version: 1, ...tag, agentId: b.agentId, workspaceId: b.workspaceId, projectId: b.projectId, panelInstanceId: b.panelInstanceId, spawnAttemptId: b.spawnAttemptId, consumerEpoch: o.consumerEpoch, offerId: o.offerId, fingerprint: o.fingerprint }
    if (event.type === 'result') this.send({ type: 'duty_inbox_hint_result', ...base, status: event.status })
    else this.send({ type: 'duty_inbox_hint_state_confirmed', ...base })
  }
  handle(socket: Socket, value: unknown): void {
    if (!this.active(socket)) return
    const hint = parseNativeDutyHint(value); if (!hint || hint.daemonId !== this.daemonId) return
    const key = streamKey(hint.agentId, hint.panelInstanceId, hint.spawnAttemptId)
    const current = this.streams.get(key)
    if (current?.epoch === hint.consumerEpoch && current.fingerprint === hint.fingerprint && current.offers.has(hint.offerId)) return
    const meta = this.manager.getPanelMetaForNative(hint.agentId, hint.spawnAttemptId)
    const live = this.manager.getPanelInstanceId(hint.agentId) === hint.panelInstanceId && this.manager.getSpawnAttemptId(hint.agentId) === hint.spawnAttemptId && meta?.projectId === hint.projectId && meta.workspaceId === hint.workspaceId && meta.role === 'orchestrator' && meta.agentKey === 'claude' && meta.credentialBound === true
    const lease = live && this.runtime.replay().find(x => x.consumerEpoch === hint.consumerEpoch && x.binding.agentId === hint.agentId && x.binding.panelInstanceId === hint.panelInstanceId && x.binding.spawnAttemptId === hint.spawnAttemptId && x.binding.projectId === hint.projectId && x.binding.workspaceId === hint.workspaceId)
    const emitRefusal = (status: 'stale_target' | 'no_subscriber' | 'unavailable') => {
      let seen = this.refusals.get(key)
      if (!seen || seen.epoch !== hint.consumerEpoch || seen.fingerprint !== hint.fingerprint) {
        if (!seen && this.refusals.size >= 10_000) return
        seen = { epoch: hint.consumerEpoch, fingerprint: hint.fingerprint, offers: new Set() }; this.refusals.set(key, seen)
      }
      if (seen.offers.has(hint.offerId) || seen.offers.size >= 3) return
      seen.offers.add(hint.offerId)
      this.send({ type: 'duty_inbox_hint_result', version: 1, ...tag, agentId: hint.agentId, workspaceId: hint.workspaceId, projectId: hint.projectId, panelInstanceId: hint.panelInstanceId, spawnAttemptId: hint.spawnAttemptId, consumerEpoch: hint.consumerEpoch, offerId: hint.offerId, fingerprint: hint.fingerprint, status })
    }
    if (!live || !lease || this.announced.get(key) !== hint.consumerEpoch) { emitRefusal(live ? 'no_subscriber' : 'stale_target'); return }
    let stream = current
    if (!stream || stream.epoch !== hint.consumerEpoch || stream.fingerprint !== hint.fingerprint) {
      if (!stream && this.streams.size >= 10_000) { emitRefusal('unavailable'); return }
      if (stream) this.replacing.set(key, stream)
      stream = { epoch: hint.consumerEpoch, fingerprint: hint.fingerprint, offers: new Map() }; this.streams.set(key, stream)
    }
    if (stream.offers.size >= 3) return
    stream.offers.set(hint.offerId, { socket, terminal: false })
    try {
      if (!this.runtime.leases.offer(lease.binding, { consumerEpoch: hint.consumerEpoch, fingerprint: hint.fingerprint, offerId: hint.offerId, unreadCount: hint.unreadCount })) {
        const issued = stream.offers.get(hint.offerId)!
        if (!issued.terminal) { issued.terminal = true; emitRefusal('unavailable') }
      }
    } finally { this.replacing.delete(key) }
  }
  close(): void { this.socket = undefined; this.enabled = false; this.announced.clear(); this.streams.clear(); this.replacing.clear(); this.refusals.clear(); this.runtime.close() }
}
