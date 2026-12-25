/**
 * Terminal-message outbox (Claude delivery fix round 1, B2/M1).
 *
 * Some daemon → server messages are the only record of a terminal outcome: a
 * Claude delivery verdict, or the `submit_failed` for orchestrator input the
 * daemon discarded. `ws.send` on a socket that is not OPEN drops them
 * silently, and a send on an OPEN socket is not proof the server applied it.
 *
 * - `every_reconnect`: kept until its TTL and sent again on every reconnect.
 *   Only for messages the server applies idempotently (delivery verdicts,
 *   `submit_failed` carrying a `reportId`).
 * - `until_sent`: kept only until it has been sent once on an OPEN socket.
 *   Only for messages whose loss is acceptable: an OPEN send is not receipt.
 *
 * The size bound never evicts an unsent entry inside its TTL (fix round 2,
 * R2): only already-sent `every_reconnect` entries may go early.
 *
 * In-memory: a daemon restart kills its PTYs, and the server's own panel-exit
 * handling covers attempts on panels that no longer exist.
 */
import WebSocket from 'ws'

export type OutboxReplay = 'every_reconnect' | 'until_sent'

interface Entry {
  key: string
  message: unknown
  replay: OutboxReplay
  createdAt: number
  sent: boolean
}

export const TERMINAL_OUTBOX_TTL_MS = 15 * 60_000
const TERMINAL_OUTBOX_MAX = 2_000

export class TerminalOutbox {
  private readonly entries = new Map<string, Entry>()

  constructor(
    private readonly ttlMs = TERMINAL_OUTBOX_TTL_MS,
    private readonly now: () => number = Date.now,
    private readonly max = TERMINAL_OUTBOX_MAX,
  ) {}

  /** Store, then send now if the socket is OPEN. A second push for a key is ignored and returns false. */
  push(key: string, message: unknown, replay: OutboxReplay, ws: WebSocket | null | undefined): boolean {
    this.prune()
    if (this.entries.has(key)) return false
    const entry: Entry = { key, message, replay, createdAt: this.now(), sent: false }
    this.entries.set(key, entry)
    this.send(entry, ws)
    this.enforceBound()
    return true
  }

  /** Call once the server has registered a new connection. */
  replay(ws: WebSocket | null | undefined): number {
    this.prune()
    let sent = 0
    for (const entry of [...this.entries.values()]) {
      if (entry.replay === 'until_sent' && entry.sent) continue
      if (this.send(entry, ws)) sent++
    }
    if (sent > 0) console.log('[daemon] terminal_outbox.replayed', { sent, held: this.entries.size })
    return sent
  }

  size(): number {
    this.prune()
    return this.entries.size
  }

  clear(): void {
    this.entries.clear()
  }

  private send(entry: Entry, ws: WebSocket | null | undefined): boolean {
    if (ws?.readyState !== WebSocket.OPEN) {
      console.warn('[daemon] terminal_outbox.held', { key: entry.key, reason: 'socket_not_open' })
      return false
    }
    ws.send(JSON.stringify(entry.message))
    entry.sent = true
    if (entry.replay === 'until_sent') this.entries.delete(entry.key)
    return true
  }

  /** Over the bound, drop the oldest entries that were already sent; never an unsent one. */
  private enforceBound(): void {
    for (const entry of this.entries.values()) {
      if (this.entries.size <= this.max) return
      if (!entry.sent) continue
      console.warn('[daemon] terminal_outbox.evicted_sent', { key: entry.key })
      this.entries.delete(entry.key)
    }
    if (this.entries.size > this.max) {
      console.warn('[daemon] terminal_outbox.over_bound_unsent', { held: this.entries.size, bound: this.max })
    }
  }

  private prune(): void {
    const cutoff = this.now() - this.ttlMs
    for (const entry of this.entries.values()) {
      if (entry.createdAt > cutoff) continue
      if (!entry.sent) console.warn('[daemon] terminal_outbox.expired_unsent', { key: entry.key })
      this.entries.delete(entry.key)
    }
  }
}

/** The daemon process's single outbox. */
export const terminalOutbox = new TerminalOutbox()
