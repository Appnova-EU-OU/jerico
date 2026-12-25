// The daemon's end of the control channel of one governed Pi process, and the
// list of texts that were handed to it. One object lives exactly as long as one
// process instance. A server socket has no influence on it.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {
  PI_LIMITS, PiControlDecoder, PiControlEncoder, PiControlFrameError,
  type PiControlBody, type PiControlFrame, type PiDeliveryReason, type PiDeliveryReport, type PiDeliveryState,
  type PiGovernedRosterV1, type PiProfile, type PiThinkingLevel, type RulesInjection,
} from '@jerico/shared'
import { piGovernedTools } from './pi-governed-paths.js'

/** Longest path that fits into a socket address on macOS (104) and Linux (108), with room for the end byte. */
const socketPathBytes = 100
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

/** Creates the private directory, or returns nothing if no socket path fits. */
export function createControlDirectory(tmp = os.tmpdir(), fallback = '/tmp'): string | undefined {
  for (const parent of [tmp, fallback]) {
    try {
      const real = fs.realpathSync(parent)
      if (Buffer.byteLength(path.join(real, 'jpi-XXXXXX', 'c')) > socketPathBytes) continue
      const dir = fs.mkdtempSync(path.join(real, 'jpi-'))
      fs.chmodSync(dir, 0o700)
      return dir
    } catch { /* try the next place */ }
  }
}

export interface PiGovernedStart {
  profile: PiProfile
  provider: string
  modelId: string
  effort?: PiThinkingLevel
  systemPrompt: string
  rules: RulesInjection
}

export interface PiDeliveryAnswer { verdict: 'delivered' | 'unsupported' | 'unconfirmed'; reason?: PiDeliveryReason }
export interface PiDeliveryInput {
  dispatchId: string
  kind: 'brief' | 'message' | 'user'
  text: string
}

export interface PiControlEvents {
  ready(): void
  /** The single verdict of a delivery from the server. Never called for a local text. */
  verdict(dispatchId: string, answer: PiDeliveryAnswer): void
  turn(state: 'started' | 'ended' | 'failed'): void
  /** The adapter has these rules in the prompt that the model gets next. */
  rulesInPrompt(source: 'startup' | 'resume', digest: string, textDigest: string): void
  /** The channel is gone or broke its rules. The panel has to end. */
  lost(reason: string): void
}

interface Delivery { sha256: string; state: PiDeliveryState; reason?: PiDeliveryReason; local: boolean; turns: number; kind: PiDeliveryInput['kind'] | 'notice' }

const startBody = (start: PiGovernedStart): PiControlBody<'daemonToSupervisor'> => ({
  t: 'start', profile: start.profile, provider: start.provider, modelId: start.modelId, effort: start.effort,
  systemPrompt: start.systemPrompt, rulesDigest: start.rules.digest, rulesText: start.rules.text,
})

/** A prompt within its own limit can still be too large as JSON. */
export function startFrameFits(start: PiGovernedStart): boolean {
  try { new PiControlEncoder('daemonToSupervisor').encode(startBody(start)); return true } catch { return false }
}

export class PiGovernedControl {
  private readonly secret = randomBytes(32).toString('hex')
  private readonly encoder = new PiControlEncoder('daemonToSupervisor')
  private readonly deliveries = new Map<string, Delivery>()
  /** Accepted texts whose turn has not started, the typed ones included. */
  private readonly waiting = new Set<string>()
  private server: Server | undefined
  private socket: Socket | undefined
  private readonly guests = new Set<Socket>()
  private events: PiControlEvents | undefined
  private timer: NodeJS.Timeout | undefined
  private turnOf: string | undefined
  private isReady = false
  private ended = false
  /** Rules that arrived before `ready`. */
  private heldRules: RulesInjection | undefined

  private constructor(private readonly dir: string, private readonly start: PiGovernedStart, private readonly limits: { helloMs: number; readyMs: number }) {}

  /** Listens before the process exists. Throws when no private socket can be made. */
  static async listen(start: PiGovernedStart, options: { dir?: string; helloMs?: number; readyMs?: number } = {}): Promise<PiGovernedControl> {
    const dir = options.dir ?? createControlDirectory()
    if (!dir) throw new Error('pi_governed_unavailable')
    const control = new PiGovernedControl(dir, start, { helloMs: options.helloMs ?? 10_000, readyMs: options.readyMs ?? 60_000 })
    const server = control.server = createServer(socket => control.connected(socket))
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(control.socketPath, resolve)
      })
    } catch (error) {
      control.closeListener()
      throw error
    }
    server.on('error', () => control.lose('listener_failed'))
    return control
  }

  private get socketPath(): string { return path.join(this.dir, 'c') }

  /** For the supervisor only. */
  get env(): { JERICO_PI_CONTROL: string; JERICO_PI_CONTROL_SECRET: string } {
    return { JERICO_PI_CONTROL: this.socketPath, JERICO_PI_CONTROL_SECRET: this.secret }
  }

  /** Call it directly after the process was started. */
  attach(events: PiControlEvents): void {
    this.events = events
    if (!this.socket) this.arm(this.limits.helloMs, 'hello_missing')
    else if (!this.isReady) this.arm(this.limits.readyMs, 'ready_missing')
  }

  get profile(): PiProfile { return this.start.profile }
  get ready(): boolean { return this.isReady && !this.ended }
  get busy(): boolean { return this.turnOf !== undefined || this.waiting.size > 0 || this.hasPending() }

  private hasPending(): boolean {
    for (const delivery of this.deliveries.values()) if (delivery.state === 'pending') return true
    return false
  }

  // ── Delivery ───────────────────────────────────────────────────────────────

  /**
   * Takes a text from the server. Synchronous: the id is in the list before the
   * caller can wait for anything. Returns the answer for a repeated or unusable
   * frame, which the caller sends itself. Undefined means that one verdict
   * follows through `events.verdict`, or that it is still open.
   */
  deliver(input: PiDeliveryInput): PiDeliveryAnswer | undefined {
    const digest = sha256(input.text)
    const known = this.deliveries.get(input.dispatchId)
    if (known) {
      if (known.sha256 !== digest) console.error('[daemon] pi.delivery.text_differs', { dispatchId: input.dispatchId })
      if (known.state === 'pending') return undefined
      return known.state === 'accepted' ? { verdict: 'delivered' } : { verdict: 'unsupported', reason: known.reason }
    }
    if (!uuid.test(input.dispatchId)) return { verdict: 'unsupported', reason: 'pi_dispatch_invalid' }
    if (this.deliveries.size >= PI_LIMITS.dispatchIds) return { verdict: 'unsupported', reason: 'pi_ledger_full' }
    this.submit(input.dispatchId, input.kind, input.text, digest, false)
    return undefined
  }

  /** A completion notice. It has an id of its own and no verdict. */
  notice(text: string): boolean {
    if (!this.ready || this.deliveries.size >= PI_LIMITS.dispatchIds) return false
    const id = randomUUID()
    this.submit(id, 'notice', text, sha256(text), true)
    return this.deliveries.get(id)?.state !== 'refused'
  }

  private submit(dispatchId: string, kind: Delivery['kind'], text: string, digest: string, local: boolean): void {
    const delivery: Delivery = { sha256: digest, state: 'pending', local, turns: 0, kind }
    this.deliveries.set(dispatchId, delivery)
    if (this.ended) return this.settle(dispatchId, 'refused', 'pi_ended')
    if (!this.isReady) return this.settle(dispatchId, 'refused', 'pi_not_ready')
    if (!text.trim()) return this.settle(dispatchId, 'refused', 'pi_dispatch_invalid')
    if (Buffer.byteLength(text) > PI_LIMITS.submitTextBytes) return this.settle(dispatchId, 'refused', 'pi_text_too_large')
    try {
      this.send({ t: 'submit', dispatchId, kind, text, sha256: digest })
    } catch (error) {
      if (!(error instanceof PiControlFrameError)) throw error
      this.settle(dispatchId, 'refused', 'pi_text_too_large')
    }
  }

  private settle(dispatchId: string, state: 'accepted' | 'refused', reason?: PiDeliveryReason): void {
    const delivery = this.deliveries.get(dispatchId)
    if (!delivery || delivery.state !== 'pending') return
    delivery.state = state
    if (reason) delivery.reason = reason
    if (delivery.local) {
      if (state === 'refused') console.warn('[daemon] pi.notice.refused', { reason })
      return
    }
    this.events?.verdict(dispatchId, state === 'accepted' ? { verdict: 'delivered' } : { verdict: 'unsupported', reason })
  }

  report(): PiGovernedRosterV1 {
    const open: PiDeliveryReport[] = []
    const settled: PiDeliveryReport[] = []
    for (const [dispatchId, { local, state, reason }] of this.deliveries) {
      if (!local) (state === 'pending' ? open : settled).push({ dispatchId, state, ...(reason ? { reason } : {}) })
    }
    const room = Math.max(0, PI_LIMITS.rosterDeliveries - open.length)
    return {
      v: 1, profile: this.start.profile, truncated: settled.length > room,
      deliveries: [...open, ...(room > 0 ? settled.slice(-room).reverse() : [])],
    }
  }

  /** Also for rules that did not change: the answer is the proof that a restarted server needs. */
  setRules(rules: RulesInjection): void {
    if (this.ended) return
    if (!this.isReady) { this.heldRules = rules; return }
    try {
      this.send({ t: 'rules', digest: rules.digest, text: rules.text })
    } catch (error) {
      if (!(error instanceof PiControlFrameError)) throw error
      console.error('[daemon] pi.rules.too_large', { digest: rules.digest.slice(0, 12) })
    }
  }

  // ── Channel ────────────────────────────────────────────────────────────────

  private send(body: PiControlBody<'daemonToSupervisor'>): void {
    this.socket?.write(this.encoder.encode(body))
  }

  private arm(ms: number, reason: string): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.lose(reason), ms)
    this.timer.unref?.()
  }

  private connected(socket: Socket): void {
    // The real supervisor connects once. A crowd on this socket is someone else.
    if (this.socket || this.ended || this.guests.size >= 8) { socket.destroy(); return }
    this.guests.add(socket)
    const decoder = new PiControlDecoder('supervisorToDaemon')
    socket.on('error', () => socket.destroy())
    socket.once('close', () => {
      this.guests.delete(socket)
      if (socket === this.socket) this.lose(decoder.end() ?? 'channel_closed')
    })
    socket.on('data', chunk => {
      const { frames, error } = decoder.push(chunk)
      for (const frame of frames) {
        if (this.ended) return
        if (socket === this.socket) this.receive(frame)
        else if (!this.admit(socket, frame)) { socket.destroy(); return }
      }
      if (!error) return
      if (socket === this.socket) this.lose(error)
      else socket.destroy()
    })
  }

  private admit(socket: Socket, frame: PiControlFrame<'supervisorToDaemon'>): boolean {
    if (this.socket || frame.t !== 'hello') return false
    const given = Buffer.from(sha256(frame.secret), 'hex')
    if (!timingSafeEqual(given, Buffer.from(sha256(this.secret), 'hex'))) {
      console.warn('[daemon] pi.control.wrong_secret')
      return false
    }
    this.socket = socket
    this.closeListener()
    this.arm(this.limits.readyMs, 'ready_missing')
    this.send(startBody(this.start))
    return true
  }

  private receive(frame: PiControlFrame<'supervisorToDaemon'>): void {
    if (frame.t === 'hello') return this.lose('hello_repeated')
    if (frame.t === 'fatal') return this.lose(`fatal:${frame.code.replace(/[^a-z0-9_]/gi, '').slice(0, 60)}`)
    if (frame.t === 'ready') return this.becomeReady(frame)
    if (!this.isReady) return this.lose('frame_before_ready')
    if (frame.t === 'rules_applied') return this.events?.rulesInPrompt('resume', frame.digest, frame.textDigest)
    const delivery = this.deliveries.get(frame.dispatchId)
    if (frame.t === 'refused') return this.settle(frame.dispatchId, 'refused', frame.reason)
    if (frame.t === 'accepted') {
      // A typed line has no entry here, but it still keeps the panel busy.
      if (delivery && delivery.state !== 'pending') return
      this.waiting.add(frame.dispatchId)
      return this.settle(frame.dispatchId, 'accepted')
    }
    if (frame.state === 'started') {
      // One turn for each text, and one more for the seal reminder of a brief.
      const allowed = delivery?.kind === 'brief' ? 2 : 1
      if (this.turnOf !== undefined || (delivery ? delivery.state !== 'accepted' || ++delivery.turns > allowed : !this.waiting.has(frame.dispatchId))) {
        return this.lose('turn_unexpected')
      }
      this.waiting.delete(frame.dispatchId)
      this.turnOf = frame.dispatchId
    } else {
      if (this.turnOf !== frame.dispatchId) return this.lose('turn_unexpected')
      this.turnOf = undefined
    }
    this.events?.turn(frame.state)
  }

  private becomeReady(frame: Extract<PiControlFrame<'supervisorToDaemon'>, { t: 'ready' }>): void {
    const { start } = this
    const tools = piGovernedTools(start.profile)
    if (this.isReady || frame.provider !== start.provider || frame.modelId !== start.modelId || frame.effort !== (start.effort ?? null)
      || frame.promptSha256 !== sha256(start.systemPrompt) || frame.rulesTextDigest !== sha256(start.rules.text)
      || frame.tools.length !== tools.length || tools.some(tool => !frame.tools.includes(tool))) return this.lose('ready_differs')
    clearTimeout(this.timer)
    this.isReady = true
    this.events?.ready()
    this.events?.rulesInPrompt('startup', start.rules.digest, frame.rulesTextDigest)
    if (this.heldRules) { this.setRules(this.heldRules); this.heldRules = undefined }
  }

  private lose(reason: string): void {
    if (this.ended) return
    const events = this.events
    this.end()
    events?.lost(reason)
  }

  /** The process ends or never started. Every open delivery gets its last verdict. */
  end(): void {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.timer)
    this.closeListener()
    for (const [dispatchId, delivery] of this.deliveries) {
      if (delivery.state !== 'pending') continue
      delivery.state = 'refused'
      delivery.reason = 'pi_ended'
      if (!delivery.local) this.events?.verdict(dispatchId, { verdict: 'unconfirmed', reason: 'pi_ended' })
    }
    const socket = this.socket
    if (socket && !socket.destroyed) {
      this.send({ t: 'stop' })
      socket.end()
      setTimeout(() => socket.destroy(), 2000).unref?.()
    }
  }

  private closeListener(): void {
    this.server?.close()
    this.server = undefined
    for (const guest of this.guests) if (guest !== this.socket) guest.destroy()
    fs.rmSync(this.dir, { recursive: true, force: true })
  }
}
