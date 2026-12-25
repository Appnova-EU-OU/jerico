// Fix round 1, B2: terminal daemon → server messages survive a WS outage.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import WebSocket from 'ws'
import { TERMINAL_OUTBOX_TTL_MS, TerminalOutbox } from '../ws/terminal-outbox.js'

function socket(open = true) {
  const sent: unknown[] = []
  const ws = { readyState: open ? WebSocket.OPEN : WebSocket.CLOSED, send: (data: string) => sent.push(JSON.parse(data)) }
  return { ws: ws as unknown as WebSocket, sent, setOpen: (o: boolean) => { ws.readyState = o ? WebSocket.OPEN : WebSocket.CLOSED } }
}

describe('TerminalOutbox', () => {
  test('a message produced while disconnected is held, then sent after reconnect', () => {
    const outbox = new TerminalOutbox()
    const down = socket(false)
    outbox.push('v:1', { verdict: 'mismatch' }, 'every_reconnect', down.ws)
    outbox.push('v:2', { verdict: 'unconfirmed' }, 'every_reconnect', null)
    expect(down.sent).toEqual([])
    const up = socket(true)
    expect(outbox.replay(up.ws)).toBe(2)
    expect(up.sent).toEqual([{ verdict: 'mismatch' }, { verdict: 'unconfirmed' }])
  })

  test('every_reconnect entries are sent again on each reconnect within the TTL (send on OPEN is not proof of receipt)', () => {
    const outbox = new TerminalOutbox()
    const first = socket(true)
    outbox.push('v:1', { verdict: 'collision' }, 'every_reconnect', first.ws)
    expect(first.sent).toHaveLength(1)
    const second = socket(true)
    outbox.replay(second.ws)
    const third = socket(true)
    outbox.replay(third.ws)
    expect(second.sent).toEqual([{ verdict: 'collision' }])
    expect(third.sent).toEqual([{ verdict: 'collision' }])
  })

  test('entries older than the TTL are dropped, sent or not', () => {
    let now = 1_000_000
    const outbox = new TerminalOutbox(TERMINAL_OUTBOX_TTL_MS, () => now)
    outbox.push('old-unsent', { a: 1 }, 'every_reconnect', null)
    outbox.push('old-sent', { b: 1 }, 'every_reconnect', socket(true).ws)
    now += TERMINAL_OUTBOX_TTL_MS - 1
    outbox.push('fresh', { c: 1 }, 'every_reconnect', null)
    expect(outbox.size()).toBe(3)
    now += 1
    const up = socket(true)
    expect(outbox.replay(up.ws)).toBe(1)
    expect(up.sent).toEqual([{ c: 1 }])
    expect(outbox.size()).toBe(1)
    expect(TERMINAL_OUTBOX_TTL_MS).toBe(15 * 60_000)
  })

  test('until_sent entries go out exactly once, whenever a socket is first OPEN', () => {
    const outbox = new TerminalOutbox()
    outbox.push('sf:1', { type: 'submit_failed' }, 'until_sent', socket(false).ws)
    const up = socket(true)
    outbox.replay(up.ws)
    outbox.replay(up.ws)
    expect(up.sent).toEqual([{ type: 'submit_failed' }])
    const direct = socket(true)
    outbox.push('sf:2', { type: 'submit_failed', n: 2 }, 'until_sent', direct.ws)
    outbox.replay(direct.ws)
    expect(direct.sent).toEqual([{ type: 'submit_failed', n: 2 }])
    expect(outbox.size()).toBe(0)
  })

  test('a second push for the same key is ignored (exactly one record per dispatch)', () => {
    const outbox = new TerminalOutbox()
    const up = socket(true)
    outbox.push('v:1', { verdict: 'mismatch' }, 'every_reconnect', up.ws)
    outbox.push('v:1', { verdict: 'delivered' }, 'every_reconnect', up.ws)
    expect(up.sent).toEqual([{ verdict: 'mismatch' }])
  })

  test('the size bound drops only already-sent entries, oldest first', () => {
    const outbox = new TerminalOutbox(TERMINAL_OUTBOX_TTL_MS, Date.now, 2)
    const up = socket(true)
    outbox.push('a', { k: 'a' }, 'every_reconnect', up.ws) // sent
    outbox.push('b', { k: 'b' }, 'every_reconnect', null) // unsent
    outbox.push('c', { k: 'c' }, 'every_reconnect', null) // unsent → over bound: only 'a' may go
    const later = socket(true)
    outbox.replay(later.ws)
    expect(later.sent).toEqual([{ k: 'b' }, { k: 'c' }])
  })

  test('fix round 2, R2: 2,001 unsent verdicts with no socket are all replayed (the default bound never evicts unsent)', () => {
    const outbox = new TerminalOutbox()
    for (let i = 0; i < 2_001; i++) outbox.push(`v:${i}`, { i }, 'every_reconnect', null)
    const up = socket(true)
    expect(outbox.replay(up.ws)).toBe(2_001)
    expect(up.sent).toHaveLength(2_001)
    expect(up.sent[0]).toEqual({ i: 0 })
    expect(up.sent.at(-1)).toEqual({ i: 2_000 })
  })

  test('fix round 2, R3: a send swallowed by an OPEN socket that then dies is replayed on reconnect', () => {
    const outbox = new TerminalOutbox()
    let writes = 0
    const swallowing = { readyState: WebSocket.OPEN, send: () => { writes++ } } as unknown as WebSocket
    outbox.push('submit-failed:p:1', { type: 'submit_failed', reportId: 'submit-failed:p:1' }, 'every_reconnect', swallowing)
    expect(writes).toBe(1)
    const reconnect = socket(true)
    expect(outbox.replay(reconnect.ws)).toBe(1)
    expect(reconnect.sent).toEqual([{ type: 'submit_failed', reportId: 'submit-failed:p:1' }])
  })
})

describe('client wiring (the outbox is reachable from the production paths)', () => {
  const client = readFileSync(path.join(import.meta.dir, '..', 'ws', 'client.ts'), 'utf8')

  test('the registration handler replays the outbox after ready + daemon_resync', () => {
    const head = "      if (msg.type === 'daemon_registered') {"
    const at = client.indexOf(head)
    expect(at).toBeGreaterThan(-1)
    expect(client.indexOf(head, at + head.length)).toBe(-1)
    const end = client.indexOf('\n      }\n', at)
    expect(end).toBeGreaterThan(at)
    const block = client.slice(at, end)
    const ready = block.indexOf("currentWs.send(JSON.stringify({ type: 'ready'")
    const resync = block.indexOf("currentWs.send(JSON.stringify({ type: 'daemon_resync'")
    const replay = block.indexOf('terminalOutbox.replay(currentWs)')
    expect(ready).toBeGreaterThan(-1)
    expect(resync).toBeGreaterThan(ready)
    expect(replay).toBeGreaterThan(resync)
    expect([...block.matchAll(/^ {8}terminalOutbox\.replay\(currentWs\)$/gm)]).toHaveLength(1)
    expect([...client.matchAll(/terminalOutbox\.replay\(/g)]).toHaveLength(1)
    expect(block).toContain('capabilities: buildReadyCapabilities(')
    const capabilities = client.slice(client.indexOf('export function buildReadyCapabilities('), client.indexOf('\n}\n', client.indexOf('export function buildReadyCapabilities(')))
    expect(capabilities).toContain('claudeDeliveryV1: true')
  })

  test('verdicts and the exit submit_failed go through the outbox, not a bare OPEN-only send', () => {
    expect(client).toMatch(/terminalOutbox\.push\(`claude-verdict:\$\{verdict\.dispatchId\}`[\s\S]{0,200}'every_reconnect'/)
    expect(client).toMatch(/const reportId = `submit-failed:[^`]+`\s+terminalOutbox\.push\(reportId, \{ \.\.\.submitFailedPayload, reportId \}, 'every_reconnect', currentWs\)/)
    expect(client).not.toMatch(/currentWs\.send\(JSON\.stringify\(submitFailedPayload\)\)/)
  })
})
