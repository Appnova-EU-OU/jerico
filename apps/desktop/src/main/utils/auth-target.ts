import { randomUUID } from 'node:crypto'
import * as http from 'node:http'
import * as https from 'node:https'

export type AuthFlow = 'manual' | 'legacy'
export type AuthTarget = Readonly<{ authServerUrl: string; connectPageUrl: string; wsUrl: string; warning: string | null }>
type Entry = { sender: number; flow: AuthFlow; expires: number; target: AuthTarget }

/** Each presentation invalidates earlier approvals for the same sender and flow. */
export class ApprovalStore {
  private entries = new Map<string, Entry>()
  private readonly clock: () => number
  constructor(clock: () => number = Date.now) { this.clock = clock }
  issue(sender: number, flow: AuthFlow, config: Omit<AuthTarget, 'warning'>, warning: string | null): { id: string; target: AuthTarget } {
    for (const [id, entry] of this.entries) {
      if (entry.expires <= this.clock() || (entry.sender === sender && entry.flow === flow)) this.entries.delete(id)
    }
    const target = Object.freeze({ authServerUrl: config.authServerUrl, connectPageUrl: config.connectPageUrl, wsUrl: config.wsUrl, warning })
    const id = randomUUID()
    this.entries.set(id, { sender, flow, expires: this.clock() + 10 * 60_000, target })
    return { id, target }
  }
  peek(id: unknown, sender: number, flow: AuthFlow): AuthTarget | null {
    if (typeof id !== 'string') return null
    const entry = this.entries.get(id)
    return entry && entry.sender === sender && entry.flow === flow && entry.expires > this.clock() ? entry.target : null
  }
  consume(id: unknown, sender: number, flow: AuthFlow): AuthTarget | null {
    if (typeof id !== 'string') return null
    const entry = this.entries.get(id)
    if (!entry || entry.sender !== sender || entry.flow !== flow) return null
    this.entries.delete(id)
    return entry.expires > this.clock() ? entry.target : null
  }
}

export function authArgs(target: AuthTarget): string[] {
  return ['auth', '--server', target.authServerUrl, '--daemon-server', target.wsUrl, '--connect-page', target.connectPageUrl, '--no-browser']
}

export type ValidateOutcome = { ok: true } | { ok: false; reason: 'rejected' | 'server-error' | 'unreachable' | 'timeout'; detail?: string }
export function validateTokenHttp(token: string, origin: string): Promise<ValidateOutcome> {
  const url = new URL('/api/tokens/validate', origin)
  const client = url.protocol === 'https:' ? https : http
  return new Promise((resolve) => {
    let settled = false
    const done = (r: ValidateOutcome): void => { if (!settled) { settled = true; resolve(r) } }
    const req = client.request(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, timeout: 8000 }, (res) => {
      res.resume()
      const code = res.statusCode ?? 0
      if (code === 200) return done({ ok: true })
      if (code === 401 || code === 403) return done({ ok: false, reason: 'rejected' })
      done({ ok: false, reason: 'server-error', detail: String(code) })
    })
    req.on('timeout', () => { req.destroy(); done({ ok: false, reason: 'timeout' }) })
    req.on('error', (err: Error) => done({ ok: false, reason: 'unreachable', detail: err.message }))
    req.end()
  })
}
