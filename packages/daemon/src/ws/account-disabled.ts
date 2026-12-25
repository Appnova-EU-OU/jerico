import type { IncomingMessage } from 'node:http'

/** A disabled refusal is distinct from arbitrary 403 proxies and bad tokens. */
export async function isAccountDisabledResponse(response: IncomingMessage): Promise<boolean> {
  if (response.statusCode !== 403) { response.resume(); return false }
  return await new Promise(resolve => {
    let body = ''
    let settled = false
    const finish = (value: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => { response.resume(); finish(false) }, 2000)
    response.setEncoding('utf8')
    response.on('data', (chunk: string) => {
      if (settled) return
      body += chunk
      if (body.length > 4096) { response.resume(); finish(false) }
    })
    response.on('end', () => {
      try { finish(JSON.parse(body)?.error === 'account_disabled') }
      catch { finish(false) }
    })
    response.on('error', () => finish(false))
    response.on('aborted', () => finish(false))
  })
}

export function accountDisabledRetryMs(random = Math.random): number {
  return 300_000 + Math.floor(random() * 30_000)
}

export function stopDisabledWork(manager: { killAll(): void }, log: () => void): void {
  try { log() } finally { manager.killAll() }
}

/** Never resume paused PTYs after disable, even while tearing the socket down. */
export function resumeDisconnectedAgents(disabled: boolean, manager: { resume(agentId: string): unknown }, ...groups: ReadonlySet<string>[]): void {
  if (disabled) return
  for (const group of groups) for (const agentId of group) manager.resume(agentId)
}
