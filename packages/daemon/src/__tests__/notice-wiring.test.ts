// Reachability: the queue is only useful when the production callers feed it.
import { afterEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { handleAgentHookRequest } from '../hooks/receiver.js'
import { HEADER_AGENT_ID, HEADER_INSTANCE_ID, HEADER_PROTOCOL, HEADER_PROTOCOL_VERSION, HEADER_TOKEN, HOOK_PROTOCOL, HOOK_PROTOCOL_VERSION } from '../hooks/protocol.js'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').split('\n').filter(line => !line.trim().startsWith('//')).join('\n')
let server: Server | null = null
afterEach(async () => { const current = server; server = null; if (current) await new Promise<void>(resolve => current.close(() => resolve())) })

async function post(ws: unknown, event: Record<string, unknown>, token = 't'.repeat(32)) {
  const events: unknown[] = []
  server = createServer((req, res) => void handleAgentHookRequest(req, res, {
    manager: { getLiveHookTarget: () => ({ agentId: 'orch', instanceId: 4, agentKey: 'codex' }) } as never,
    expectedToken: 't'.repeat(32), ws: ws as never,
    onTurnEvent: (...args) => events.push(args),
  }))
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
  const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/`, {
    method: 'POST', body: JSON.stringify(event),
    headers: { 'content-type': 'application/json', [HEADER_TOKEN]: token, [HEADER_PROTOCOL]: HOOK_PROTOCOL, [HEADER_PROTOCOL_VERSION]: String(HOOK_PROTOCOL_VERSION), [HEADER_AGENT_ID]: 'orch', [HEADER_INSTANCE_ID]: '4' },
  })
  return { status: response.status, events }
}
const open = { readyState: 1, send: (_data: string, cb: () => void) => cb() }

describe('turn events reach the notice queue', () => {
  test('a turn end is reported although the server is unreachable and the hook gets 503', async () => {
    expect(await post(null, { hook_event_name: 'Stop' })).toEqual({ status: 503, events: [['orch', 4, 'turn_ended']] })
  })
  test('with a live socket it is reported once', async () => {
    expect(await post(open, { hook_event_name: 'Stop' })).toEqual({ status: 202, events: [['orch', 4, 'turn_ended']] })
  })
  test('an error in the payload is a failed turn', async () => {
    expect((await post(open, { hook_event_name: 'Stop', error: 'provider overloaded' })).events).toEqual([['orch', 4, 'turn_failed']])
  })
  test('an unauthenticated request reports nothing', async () => {
    expect(await post(open, { hook_event_name: 'Stop' }, 'x'.repeat(32))).toEqual({ status: 403, events: [] })
  })
})

describe('production callers', () => {
  const client = read('../ws/client.ts')
  test('the daemon passes the turn listener to the hook receiver', () => {
    expect(read('../commands/start.ts')).toMatch(/handleAgentHookRequest\(hookReq, hookRes, \{[\s\S]{0,200}onTurnEvent: noteNoticeTurnEvent/)
  })
  test('the PTY output callback feeds the screen next to the idle state, dropped chunks included', () => {
    const at = client.indexOf('noteNoticeOutput(msg.agentId')
    expect(at).toBeGreaterThan(-1)
    expect(client.slice(Math.max(0, at - 400), at)).toContain('recordOutput(msg.agentId')
  })
  test('a notice is never replayed as ordinary input, and only notices enter the queue', () => {
    expect(client).not.toContain('notice: false')
    expect(client.match(/\.queue\.add\(/g)).toHaveLength(1)
    const at = client.indexOf('.queue.add(')
    expect(client.slice(at - 300, at)).toContain('msg.notice === true')
  })
  test('the daemon advertises that it understands the read mark', () => {
    expect(client).toContain('noticeObservedV1: true')
    expect(client).toContain("case 'notice_observed'")
  })
})
