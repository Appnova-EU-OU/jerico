import { randomBytes, timingSafeEqual } from 'node:crypto'

/** This boundary is trusted; a later daemon lease authenticates and binds it. */
export type NativeBinding = Readonly<{ ownerId: string; workspaceId: string; projectId: string; agentId: string; panelInstanceId: number; spawnAttemptId: string; sessionId: string; adapterGeneration: string }>
export type NativeOffer = Readonly<{ consumerEpoch: string; fingerprint: string; offerId: string; unreadCount: number }>
export type NativeEvent =
  | { type: 'qualified'; binding: NativeBinding; startupCooldownMs: number }
  | { type: 'result'; binding: NativeBinding; offer: NativeOffer; status: 'accepted' | 'duplicate' | 'unconfirmed' | 'unavailable' | 'no_subscriber' }
  | { type: 'state_confirmed'; binding: NativeBinding; offer: NativeOffer }
export type ChannelParams = { content: string; meta: { nonce: string } }
export interface ChannelClock { now(): number; set(delay: number, fn: () => void): unknown; clear(timer: unknown): void }
const realClock: ChannelClock = { now: Date.now, set: (delay, fn) => setTimeout(fn, delay), clear: timer => clearTimeout(timer as ReturnType<typeof setTimeout>) }
type Pending = { nonce: string; offer?: NativeOffer; timer?: unknown; terminal: boolean; written: boolean; received: boolean; deadline: number }
const NONCE = /^[a-f0-9]{64}$/
const safeId = (s: unknown, max = 128): s is string => typeof s === 'string' && s.length > 0 && s.length <= max && /^[a-zA-Z0-9._:-]+$/.test(s)
const sameNonce = (a: string, b: string) => NONCE.test(b) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))

export class DutyChannelCore {
  private readonly binding: NativeBinding
  private readonly clock: ChannelClock
  private readonly random: () => string
  private closed = false
  private listed = false
  private qualified = false
  private settle?: unknown
  private probe?: Pending
  private lastWake: number | undefined
  private epoch?: string
  private fingerprint?: string
  private confirmed = false
  private attempts: Pending[] = []
  private issued = new Set<string>()
  private recentCalls: number[] = []
  constructor(binding: NativeBinding, private readonly publish: (params: ChannelParams) => Promise<void>, private readonly emit: (event: NativeEvent) => void, options: { clock?: ChannelClock; random?: () => string } = {}) {
    if (Object.keys(binding).sort().join(',') !== 'adapterGeneration,agentId,ownerId,panelInstanceId,projectId,sessionId,spawnAttemptId,workspaceId' || !Number.isSafeInteger(binding.panelInstanceId) || binding.panelInstanceId < 0 || ![binding.ownerId, binding.workspaceId, binding.projectId, binding.agentId, binding.spawnAttemptId, binding.sessionId, binding.adapterGeneration].every(v => safeId(v))) throw new Error('invalid_binding')
    this.binding = Object.freeze({ ...binding }); this.clock = options.clock ?? realClock
    this.random = options.random ?? (() => randomBytes(32).toString('hex'))
  }
  private nonce(): string { const value = this.random(); if (!NONCE.test(value)) throw new Error('invalid_nonce_source'); return value }
  private event(event: Omit<Extract<NativeEvent, {type:'qualified'}>, 'binding'> | Omit<Extract<NativeEvent, {type:'result'}>, 'binding'> | Omit<Extract<NativeEvent, {type:'state_confirmed'}>, 'binding'>): void { this.emit({ ...event, binding: this.binding } as NativeEvent) }
  private clear(p: Pending): void { if (p.timer !== undefined) this.clock.clear(p.timer); p.timer = undefined }
  private clearAttempts(): void { for (const p of this.attempts) this.clear(p); this.attempts = []; this.issued.clear() }
  toolsListed(): void {
    if (this.closed || this.listed) return
    this.listed = true
    this.settle = this.clock.set(5000, () => { this.settle = undefined; void this.sendProbe() })
  }
  private async sendProbe(): Promise<void> {
    if (this.closed) return
    let pending: Pending
    try { pending = { nonce: this.nonce(), terminal: false, written: false, received: false, deadline: this.clock.now() + 120_000 } } catch { return }
    this.probe = pending; this.lastWake = this.clock.now()
    pending.timer = this.clock.set(120_000, () => { if (this.probe === pending) { this.probe = undefined; this.clear(pending) } })
    try { await this.publish({ content: 'Duty channel readiness check. Call confirm_hint with the nonce in metadata.', meta: { nonce: pending.nonce } }); if (this.probe === pending && !this.closed) { pending.written = true; if (pending.received) this.acceptProbe(pending) } }
    catch { if (this.probe === pending) { this.clear(pending); this.probe = undefined } }
  }
  private acceptProbe(probe: Pending): void {
    if (this.probe !== probe || this.closed || this.clock.now() >= probe.deadline) return
    this.clear(probe); this.probe = undefined; this.qualified = true
    this.event({ type: 'qualified', startupCooldownMs: Math.max(0, 60_000 - (this.clock.now() - (this.lastWake ?? this.clock.now()))) })
  }
  private acceptOffer(pending: Pending): void {
    if (!this.attempts.includes(pending) || !pending.offer || this.closed) return
    if (!pending.terminal && this.clock.now() >= pending.deadline) { pending.terminal = true; this.clear(pending); this.event({ type: 'result', offer: pending.offer, status: 'unconfirmed' }) }
    this.clear(pending); this.attempts = this.attempts.filter(p => p !== pending)
    const alreadyConfirmed = this.confirmed
    this.confirmed = true
    if (!pending.terminal) this.event({ type: 'result', offer: pending.offer, status: 'accepted' })
    else if (!alreadyConfirmed) this.event({ type: 'state_confirmed', offer: pending.offer })
  }
  /** Fixed response independent of nonce correctness. */
  confirm(value: unknown): void {
    if (this.closed || typeof value !== 'string' || !NONCE.test(value)) return
    const now = this.clock.now(); this.recentCalls = this.recentCalls.filter(t => now - t < 1000)
    if (this.recentCalls.length >= 30) return
    this.recentCalls.push(now)
    const probe = this.probe
    if (probe && sameNonce(probe.nonce, value)) {
      if (now >= probe.deadline) { this.clear(probe); this.probe = undefined; return }
      if (probe.written) this.acceptProbe(probe); else probe.received = true
      return
    }
    const pending = this.attempts.find(p => sameNonce(p.nonce, value))
    if (!pending || !pending.offer) return
    if (pending.written) this.acceptOffer(pending); else pending.received = true
  }
  offer(offer: NativeOffer): void {
    if (!offer || Object.keys(offer).sort().join(',') !== 'consumerEpoch,fingerprint,offerId,unreadCount') throw new Error('invalid_offer')
    const input = Object.freeze({ ...offer })
    if (!safeId(input.consumerEpoch, 80) || !/^[a-f0-9]{64}$/.test(input.fingerprint) || !safeId(input.offerId, 128) || !Number.isSafeInteger(input.unreadCount) || input.unreadCount <= 0) throw new Error('invalid_offer')
    if (this.closed || !this.qualified) { this.event({ type: 'result', offer: input, status: 'no_subscriber' }); return }
    if (this.epoch !== undefined && this.epoch !== input.consumerEpoch) { this.event({ type: 'result', offer: input, status: 'no_subscriber' }); return }
    if (this.epoch === undefined || this.fingerprint !== input.fingerprint) { for (const p of this.attempts) if (!p.terminal && p.offer) this.event({ type: 'result', offer: p.offer, status: 'unavailable' }); this.clearAttempts(); this.epoch = input.consumerEpoch; this.fingerprint = input.fingerprint; this.confirmed = false }
    if (this.issued.has(input.offerId)) return
    if (this.issued.size >= 3) { this.event({ type: 'result', offer: input, status: 'unavailable' }); return }
    this.issued.add(input.offerId)
    if (this.confirmed) { this.event({ type: 'result', offer: input, status: 'duplicate' }); return }
    if (this.lastWake !== undefined && this.clock.now() - this.lastWake < 60_000) { this.event({ type: 'result', offer: input, status: 'unavailable' }); return }
    let pending: Pending
    try { pending = { nonce: this.nonce(), offer: input, terminal: false, written: false, received: false, deadline: this.clock.now() + 55_000 } } catch { this.event({ type: 'result', offer: input, status: 'unavailable' }); return }
    const params: ChannelParams = { content: `Duty inbox v1: project ${this.binding.projectId} has ${input.unreadCount} unread. Call bridge_duty_inbox to review. Call confirm_hint with the nonce in metadata.`, meta: { nonce: pending.nonce } }
    if (Buffer.byteLength(JSON.stringify(params), 'utf8') > 512) { this.event({ type: 'result', offer: input, status: 'unavailable' }); return }
    this.attempts.push(pending); this.lastWake = this.clock.now()
    pending.timer = this.clock.set(55_000, () => { if (!this.closed && this.attempts.includes(pending) && !pending.terminal) { pending.terminal = true; pending.timer = undefined; if (!pending.written) this.attempts = this.attempts.filter(p => p !== pending); this.event({ type: 'result', offer: input, status: pending.written ? 'unconfirmed' : 'unavailable' }) } })
    void this.publish(params).then(() => { if (this.attempts.includes(pending) && !this.closed) { pending.written = true; if (pending.received) this.acceptOffer(pending) } }).catch(() => {
      if (this.attempts.includes(pending) && !pending.terminal) { this.clear(pending); this.attempts = this.attempts.filter(p => p !== pending); this.event({ type: 'result', offer: input, status: 'unavailable' }) }
    })
  }
  close(): void { if (this.closed) return; for (const p of this.attempts) if (!p.terminal && p.offer) this.event({ type: 'result', offer: p.offer, status: 'unavailable' }); this.closed = true; this.qualified = false; if (this.settle !== undefined) this.clock.clear(this.settle); if (this.probe) this.clear(this.probe); this.probe = undefined; this.clearAttempts(); this.recentCalls = [] }
}
