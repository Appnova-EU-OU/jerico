import { createServer, type Server, type Socket } from 'node:net'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmodSync, lstatSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs'
import path from 'node:path'

/** The caller is responsible for obtaining this identity from the actual allocated panel. */
export type NativeBinding = Readonly<{ ownerId: string; workspaceId: string; projectId: string; agentId: string; panelInstanceId: number; spawnAttemptId: string; sessionId: string; adapterGeneration: string }>
export type NativeOffer = Readonly<{ consumerEpoch: string; fingerprint: string; offerId: string; unreadCount: number }>
export type LeaseEvent =
  | { type: 'qualified'; binding: NativeBinding; consumerEpoch: string; startupCooldownMs: number }
  | { type: 'removed'; binding: NativeBinding; consumerEpoch: string }
  | { type: 'result'; binding: NativeBinding; offer: NativeOffer; status: 'accepted' | 'duplicate' | 'unconfirmed' | 'unavailable' | 'no_subscriber' }
  | { type: 'state_confirmed'; binding: NativeBinding; offer: NativeOffer }
const MAX_FRAME = 4096
const MAX_QUEUE = 8192
const safeId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(v)
const exact = (v: unknown, keys: string[]): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join(',') === keys.sort().join(',')
const sameOffer = (a: NativeOffer, b: NativeOffer) => a.consumerEpoch === b.consumerEpoch && a.fingerprint === b.fingerprint && a.offerId === b.offerId && a.unreadCount === b.unreadCount
const validOffer = (v: unknown): v is NativeOffer => exact(v, ['consumerEpoch', 'fingerprint', 'offerId', 'unreadCount']) && safeId(v.consumerEpoch) && typeof v.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(v.fingerprint) && safeId(v.offerId) && Number.isSafeInteger(v.unreadCount) && (v.unreadCount as number) > 0
const sameBinding = (a: NativeBinding, b: NativeBinding) => a.ownerId === b.ownerId && a.workspaceId === b.workspaceId && a.projectId === b.projectId && a.agentId === b.agentId && a.panelInstanceId === b.panelInstanceId && a.spawnAttemptId === b.spawnAttemptId && a.sessionId === b.sessionId && a.adapterGeneration === b.adapterGeneration
const key = (b: NativeBinding) => JSON.stringify([b.agentId, b.panelInstanceId, b.spawnAttemptId])
export interface LeaseClock { now(): number; set(delay: number, callback: () => void): unknown; clear(timer: unknown): void }
const realClock: LeaseClock = { now: () => performance.now(), set: (delay, callback) => { const t = setTimeout(callback, delay); t.unref(); return t }, clear: timer => clearTimeout(timer as ReturnType<typeof setTimeout>) }
type Issued = { offer: NativeOffer; terminal: boolean; status?: string; deadline: number; timer?: unknown; timedOut?: boolean }
type RecordState = { binding: NativeBinding; token: Buffer | undefined; directory: string; socketPath: string; server: Server; sockets: Set<Socket>; lease?: Socket; epoch?: string; cooldownUntil?: number; fingerprint?: string; confirmed: boolean; issued: Map<string, Issued>; closing: boolean; invalidated: boolean }
export class DutyChannelLeases {
  private records = new Map<string, RecordState>()
  private readonly capacity: number
  private readonly maxConnections: number
  private readonly authTimeoutMs: number
  private readonly clock: LeaseClock
  private readonly canPrepare: (binding: NativeBinding) => boolean
  constructor(private readonly live: (binding: NativeBinding) => boolean, private readonly emitSink: (event: LeaseEvent) => void, options: { capacity?: number; maxConnections?: number; authTimeoutMs?: number; clock?: LeaseClock; canPrepare?: (binding: NativeBinding) => boolean } = {}) {
    this.clock = options.clock ?? realClock
    this.canPrepare = options.canPrepare ?? live
    this.capacity = options.capacity ?? 10_000; this.maxConnections = options.maxConnections ?? 8; this.authTimeoutMs = options.authTimeoutMs ?? 5000
    if (!Number.isSafeInteger(this.capacity) || this.capacity < 1 || this.capacity > 10_000 || !Number.isSafeInteger(this.maxConnections) || this.maxConnections < 1 || this.maxConnections > 64 || !Number.isSafeInteger(this.authTimeoutMs) || this.authTimeoutMs < 1) throw new Error('invalid_limits')
  }
  // Event observers are outside local lease ownership. A throwing observer
  // must never interrupt timers, invalidation, or socket/config cleanup.
  private emit(event: LeaseEvent): void {
    try { this.emitSink(event) } catch { /* advisory publication failed */ }
  }
  async create(binding: NativeBinding): Promise<{ socketPath: string; credential: string }> {
    if (process.platform === 'win32') throw new Error('unix_socket_unavailable')
    if (!binding || !exact(binding, ['ownerId','workspaceId','projectId','agentId','panelInstanceId','spawnAttemptId','sessionId','adapterGeneration']) || ![binding.ownerId,binding.workspaceId,binding.projectId,binding.agentId,binding.spawnAttemptId,binding.sessionId,binding.adapterGeneration].every(safeId) || !Number.isSafeInteger(binding.panelInstanceId) || binding.panelInstanceId < 0) throw new Error('invalid_binding')
    const frozen = Object.freeze({ ...binding }); const id = key(frozen)
    if (this.records.has(id) || this.records.size >= this.capacity || !this.canPrepare(frozen)) throw new Error('lease_unavailable')
    const directory = mkdtempSync('/tmp/jd-'); chmodSync(directory, 0o700)
    const stat = lstatSync(directory)
    if (!stat.isDirectory() || stat.isSymbolicLink() || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) { rmdirSync(directory); throw new Error('unsafe_directory') }
    const socketPath = path.join(directory, 's')
    if (Buffer.byteLength(socketPath) > 100) { rmdirSync(directory); throw new Error('socket_path_too_long') }
    const token = randomBytes(32); const server = createServer()
    const record: RecordState = { binding: frozen, token, directory, socketPath, server, sockets: new Set(), confirmed: false, issued: new Map(), closing: false, invalidated: false }
    this.records.set(id, record)
    server.on('connection', socket => this.accept(record, socket))
    try {
      await new Promise<void>((resolve, reject) => { const fail = (err: Error) => reject(err); server.once('error', fail); server.listen(socketPath, () => { server.off('error', fail); resolve() }) })
      if (record.closing || !this.canPrepare(frozen)) throw new Error('stale_generation')
      chmodSync(socketPath, 0o600)
      server.on('error', () => this.retire(frozen))
      return { socketPath, credential: token.toString('hex') }
    } catch (error) { this.retire(frozen); throw error }
  }
  private send(socket: Socket, frame: unknown): boolean {
    const data = JSON.stringify(frame) + '\n'
    if (Buffer.byteLength(data) > MAX_FRAME || socket.destroyed || socket.writableLength + Buffer.byteLength(data) > MAX_QUEUE) { socket.destroy(); return false }
    socket.write(data); return true
  }
  private accept(record: RecordState, socket: Socket): void {
    if (record.closing || record.sockets.size >= this.maxConnections) { socket.destroy(); return }
    record.sockets.add(socket); let buffer = Buffer.alloc(0); let authenticated = false
    const timer = setTimeout(() => { if (!authenticated) socket.destroy() }, this.authTimeoutMs); timer.unref()
    socket.on('error', () => socket.destroy())
    socket.on('close', () => { clearTimeout(timer); record.sockets.delete(socket); if (record.lease === socket) this.invalidate(record) })
    socket.on('data', chunk => {
      if (buffer.length + chunk.length > MAX_FRAME) { socket.destroy(); return }; buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        const end = buffer.indexOf(10); if (end < 0) break
        const frameBytes = buffer.subarray(0, end); buffer = buffer.subarray(end + 1)
        let frame: unknown; try { frame = JSON.parse(frameBytes.toString('utf8')) } catch { socket.destroy(); return }
        if (!authenticated) {
          if (!exact(frame, ['v','type','credential','agentId','panelInstanceId','spawnAttemptId']) || frame.v !== 1 || frame.type !== 'attach' || typeof frame.credential !== 'string' || !/^[a-f0-9]{64}$/.test(frame.credential) || frame.agentId !== record.binding.agentId || frame.panelInstanceId !== record.binding.panelInstanceId || frame.spawnAttemptId !== record.binding.spawnAttemptId || !record.token || record.lease || !this.live(record.binding) || !timingSafeEqual(record.token, Buffer.from(frame.credential, 'hex'))) { socket.destroy(); return }
          record.token = undefined; record.lease = socket; authenticated = true; clearTimeout(timer)
          if (!this.send(socket, { v: 1, type: 'attached', binding: record.binding })) return
        } else if (record.lease !== socket || !this.live(record.binding)) { this.invalidate(record); return }
        else if (!this.onFrame(record, frame)) { socket.destroy(); return }
      }
    })
  }
  private finishUnavailable(record: RecordState, item: Issued): void {
    if (item.terminal || record.invalidated || record.issued.get(item.offer.offerId) !== item) return
    if (!this.live(record.binding)) { this.invalidate(record); return }
    item.terminal = true; item.status = 'unavailable'; item.timedOut = true
    if (item.timer !== undefined) this.clock.clear(item.timer)
    item.timer = undefined
    this.emit({ type: 'result', binding: record.binding, offer: item.offer, status: 'unavailable' })
  }
  private onFrame(record: RecordState, frame: unknown): boolean {
    if (exact(frame, ['v','type','startupCooldownMs']) && frame.v === 1 && frame.type === 'qualified' && Number.isSafeInteger(frame.startupCooldownMs) && (frame.startupCooldownMs as number) >= 0 && (frame.startupCooldownMs as number) <= 60_000 && !record.epoch) {
      record.epoch = randomUUID(); record.cooldownUntil = this.clock.now() + (frame.startupCooldownMs as number); this.emit({ type: 'qualified', binding: record.binding, consumerEpoch: record.epoch, startupCooldownMs: frame.startupCooldownMs as number }); return true
    }
    if (!exact(frame, ['v','type','offer','status']) || frame.v !== 1 || (frame.type !== 'result' && frame.type !== 'state_confirmed') || !record.epoch || !validOffer(frame.offer)) return false
    const offer = frame.offer; const item = record.issued.get(offer.offerId)
    if (!item || !sameOffer(item.offer, offer) || offer.consumerEpoch !== record.epoch || offer.fingerprint !== record.fingerprint) return true
    if (frame.type === 'result') {
      if (typeof frame.status !== 'string' || !['accepted','duplicate','unconfirmed','unavailable','no_subscriber'].includes(frame.status)) return false
      if (!item.terminal && this.clock.now() >= item.deadline) this.finishUnavailable(record, item)
      if (item.terminal) {
        // A timely adapter receipt can cross IPC after our independent cutoff.
        // Preserve the timeout outcome, but retain its correlated proof for
        // suppression and for the adapter's later confirmed-state duplicate.
        if (item.timedOut && frame.status === 'accepted' && !record.confirmed) {
          record.confirmed = true
          this.emit({ type: 'state_confirmed', binding: record.binding, offer: item.offer })
        }
        return true
      }
      if (frame.status === 'duplicate' && !record.confirmed) return false
      if (item.timer !== undefined) this.clock.clear(item.timer); item.timer = undefined
      item.terminal = true; item.status = frame.status
      if (frame.status === 'accepted') record.confirmed = true
      this.emit({ type: 'result', binding: record.binding, offer: item.offer, status: frame.status as Extract<LeaseEvent,{type:'result'}>['status'] }); return true
    }
    if (frame.status !== 'confirmed' || !item.terminal || (item.status !== 'unconfirmed' && !item.timedOut)) return false
    if (record.confirmed) return true
    record.confirmed = true; this.emit({ type: 'state_confirmed', binding: record.binding, offer: item.offer }); return true
  }
  offer(binding: NativeBinding, offer: NativeOffer): boolean {
    const record = this.records.get(key(binding))
    if (!record || !sameBinding(record.binding, binding) || !record.lease || !record.epoch || !validOffer(offer) || offer.consumerEpoch !== record.epoch) return false
    if (!this.live(record.binding)) { this.invalidate(record); return false }
    if (record.fingerprint !== offer.fingerprint) {
      for (const item of record.issued.values()) if (!item.terminal) this.finishUnavailable(record, item)
      record.issued.clear(); record.fingerprint = offer.fingerprint; record.confirmed = false
    }
    if (record.invalidated || !record.lease || !this.live(record.binding)) { this.invalidate(record); return false }
    if (record.issued.size >= 3 || record.issued.has(offer.offerId)) return false
    const copied = Object.freeze({ ...offer }); const item: Issued = { offer: copied, terminal: false, deadline: this.clock.now() + 58_000 }; record.issued.set(copied.offerId, item)
    item.timer = this.clock.set(58_000, () => this.finishUnavailable(record, item))
    if (!this.send(record.lease, { v: 1, type: 'offer', offer: copied })) { this.invalidate(record); return false }
    return true
  }
  replay(): Array<{ binding: NativeBinding; consumerEpoch: string; startupCooldownMs: number }> {
    const result: Array<{ binding: NativeBinding; consumerEpoch: string; startupCooldownMs: number }> = []
    for (const r of this.records.values()) { if (r.lease && !this.live(r.binding)) this.invalidate(r); else if (r.lease && r.epoch) result.push({ binding: r.binding, consumerEpoch: r.epoch, startupCooldownMs: Math.max(0, Math.ceil((r.cooldownUntil ?? 0) - this.clock.now())) }) }
    return result
  }
  private invalidate(r: RecordState): void {
    if (r.invalidated) return
    r.invalidated = true; r.token = undefined
    for (const item of r.issued.values()) { if (item.timer !== undefined) this.clock.clear(item.timer); item.timer = undefined; if (!item.terminal) { item.terminal = true; this.emit({ type: 'result', binding: r.binding, offer: item.offer, status: 'unavailable' }) } }
    r.issued.clear()
    if (r.epoch) this.emit({ type: 'removed', binding: r.binding, consumerEpoch: r.epoch })
    r.epoch = undefined; r.lease = undefined
    for (const socket of r.sockets) socket.destroy()
    r.server.close(() => { try { const st = lstatSync(r.socketPath); if (st.isSocket()) unlinkSync(r.socketPath) } catch {} try { rmdirSync(r.directory) } catch {} })
  }
  retire(binding: NativeBinding): void {
    const id = key(binding); const r = this.records.get(id)
    if (!r || !sameBinding(r.binding, binding)) return
    r.closing = true; this.invalidate(r)
    // Keep the consumed-generation tombstone while the authoritative resolver
    // still considers it live; explicit retirement cannot rearm that generation.
    if (!this.live(r.binding)) this.records.delete(id)
  }
  close(): void { for (const r of this.records.values()) this.invalidate(r); this.records.clear() }
}
