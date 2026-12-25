import { randomUUID } from 'node:crypto'
import type { PtyManager } from '../pty/manager.js'

type Socket = { readyState: number; send(data: string): void }
type Generation = { agentId: string; workspaceId: string; projectId: string; panelInstanceId: number; spawnAttemptId: string; consumerEpoch: string; invalid: boolean }
const tag = { transport: 'protected_input_v1', evidence: 'protected_input_admission_v1' } as const
const safe = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(v)
const fields = ['type','version','transport','evidence','agentId','daemonId','workspaceId','projectId','panelInstanceId','spawnAttemptId','consumerEpoch','offerId','fingerprint','unreadCount'].sort().join(',')

/** INPUT registration only. No composer, write or model receipt is implied. */
export class DutyInputWsRouter {
  private socket?: Socket
  private negotiated = false
  private readonly generations = new Map<string, Generation>()
  private readonly invalidated = new Map<string, string>()
  constructor(private readonly manager: PtyManager, private readonly daemonId: string, private readonly selected: boolean) {}
  private active(socket = this.socket): socket is Socket { return !!socket && socket === this.socket && this.selected && this.negotiated && socket.readyState === 1 && this.manager.getCurrentWs() === socket }
  bind(socket: Socket, negotiated: boolean): void { this.socket = socket; this.negotiated = negotiated }
  disconnect(socket: Socket): void { if (socket === this.socket) { this.socket = undefined; this.negotiated = false } }
  private matches(g: Generation): boolean {
    const meta = this.manager.getPanelMetaForNative(g.agentId, g.spawnAttemptId)
    return this.manager.getPanelInstanceId(g.agentId) === g.panelInstanceId && this.manager.getSpawnAttemptId(g.agentId) === g.spawnAttemptId && meta?.agentKey === 'claude' && meta.role === 'orchestrator' && meta.credentialBound === true && meta.workspaceId === g.workspaceId && meta.projectId === g.projectId
  }
  private publish(g: Generation): void {
    if (!this.active() || g.invalid || !this.matches(g)) return
    try { this.socket!.send(JSON.stringify({ type: 'duty_inbox_consumer_state', version: 1, ...tag, agentId: g.agentId, workspaceId: g.workspaceId, projectId: g.projectId, panelInstanceId: g.panelInstanceId, spawnAttemptId: g.spawnAttemptId, consumerEpoch: g.consumerEpoch, qualified: true, startupCooldownMs: 0 })) } catch { /* replay on next current socket */ }
  }
  register(agentId: string): void {
    if (!this.selected) return
    const instanceId = this.manager.getPanelInstanceId(agentId), spawn = this.manager.getSpawnAttemptId(agentId)
    if (!Number.isSafeInteger(instanceId) || !safe(spawn)) return
    const currentKey = JSON.stringify([instanceId, spawn])
    const revoked = this.invalidated.get(agentId)
    if (revoked === currentKey) return
    if (revoked) this.invalidated.delete(agentId)
    const meta = this.manager.getPanelMetaForNative(agentId, spawn)
    if (!meta || meta.agentKey !== 'claude' || meta.role !== 'orchestrator' || meta.credentialBound !== true || !safe(meta.workspaceId) || !safe(meta.projectId)) return
    let g = this.generations.get(agentId)
    if (g && (g.panelInstanceId !== instanceId || g.spawnAttemptId !== spawn)) { this.generations.delete(agentId); g = undefined }
    if (!g) {
      if (this.generations.size >= 10_000) return
      g = { agentId, workspaceId: meta.workspaceId, projectId: meta.projectId, panelInstanceId: instanceId!, spawnAttemptId: spawn, consumerEpoch: randomUUID(), invalid: false }
      this.generations.set(agentId, g)
    }
    if (!this.matches(g)) { g.invalid = true; return }
    this.publish(g)
  }
  replay(): void {
    if (!this.active()) return
    for (const [agentId, g] of this.generations) if (this.manager.getPanelInstanceId(agentId) !== g.panelInstanceId || this.manager.getSpawnAttemptId(agentId) !== g.spawnAttemptId) this.generations.delete(agentId)
    for (const [agentId, generation] of this.invalidated) if (JSON.stringify([this.manager.getPanelInstanceId(agentId), this.manager.getSpawnAttemptId(agentId)]) !== generation) this.invalidated.delete(agentId)
    for (const panel of this.manager.getLivePanels()) this.register(panel.agentId)
  }
  invalidate(agentId: string): void {
    const g = this.generations.get(agentId); if (g) g.invalid = true
    const instance = this.manager.getPanelInstanceId(agentId), spawn = this.manager.getSpawnAttemptId(agentId)
    if (instance !== undefined && spawn !== undefined && (this.invalidated.has(agentId) || this.invalidated.size < 10_000)) this.invalidated.set(agentId, JSON.stringify([instance, spawn]))
    else if (instance !== undefined) this.negotiated = false // capacity exhaustion must fail closed
  }
  handle(socket: Socket, value: unknown): void {
    if (!this.active(socket) || !value || typeof value !== 'object' || Array.isArray(value)) return
    const m = value as Record<string, unknown>
    if (Object.keys(m).sort().join(',') !== fields || m.type !== 'duty_inbox_hint' || m.version !== 1 || m.transport !== tag.transport || m.evidence !== tag.evidence || ![m.agentId,m.daemonId,m.workspaceId,m.projectId,m.spawnAttemptId,m.consumerEpoch,m.offerId].every(safe) || m.daemonId !== this.daemonId || !Number.isSafeInteger(m.panelInstanceId) || !Number.isSafeInteger(m.unreadCount) || (m.unreadCount as number) < 1 || typeof m.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(m.fingerprint)) return
    const g = this.generations.get(m.agentId as string)
    if (!g || g.invalid || !this.matches(g) || g.panelInstanceId !== m.panelInstanceId || g.spawnAttemptId !== m.spawnAttemptId || g.workspaceId !== m.workspaceId || g.projectId !== m.projectId || g.consumerEpoch !== m.consumerEpoch) return
    try { socket.send(JSON.stringify({ type: 'duty_inbox_hint_result', version: 1, ...tag, agentId: g.agentId, workspaceId: g.workspaceId, projectId: g.projectId, panelInstanceId: g.panelInstanceId, spawnAttemptId: g.spawnAttemptId, consumerEpoch: g.consumerEpoch, offerId: m.offerId, fingerprint: m.fingerprint, status: 'unavailable', writeExtent: 'none' })) } catch { /* no bytes written; result may be lost */ }
  }
}
