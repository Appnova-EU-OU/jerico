import { describe, expect, test } from 'bun:test'
import { Readable } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import { accountDisabledRetryMs, isAccountDisabledResponse, resumeDisconnectedAgents, stopDisabledWork } from './account-disabled.js'

function response(statusCode: number, body: string): IncomingMessage {
  return Object.assign(Readable.from([body]), { statusCode }) as IncomingMessage
}

describe('account disabled transport handling', () => {
  test('only the explicit 403 account_disabled body triggers the disabled policy', async () => {
    expect(await isAccountDisabledResponse(response(403, '{"error":"account_disabled"}'))).toBe(true)
    expect(await isAccountDisabledResponse(response(403, '{"error":"forbidden"}'))).toBe(false)
    expect(await isAccountDisabledResponse(response(503, '{"error":"account_disabled"}'))).toBe(false)
    expect(await isAccountDisabledResponse(response(403, 'invalid json'))).toBe(false)
    expect(await isAccountDisabledResponse(response(403, 'x'.repeat(4097)))).toBe(false)
  })
  test('disabled work is killed, never resumed, and retry is at least five minutes', () => {
    const calls: string[] = []
    stopDisabledWork({ killAll: () => calls.push('kill') }, () => calls.push('lifecycle.account_disabled'))
    const manager = { resume: (id: string) => calls.push(`resume:${id}`) }
    resumeDisconnectedAgents(true, manager, new Set(['a']), new Set(['b']))
    expect(calls).toEqual(['lifecycle.account_disabled', 'kill'])
    expect(accountDisabledRetryMs(() => 0)).toBe(300_000)
    expect(accountDisabledRetryMs(() => 0.999)).toBeGreaterThan(300_000)
    resumeDisconnectedAgents(false, manager, new Set(['a']))
    expect(calls.at(-1)).toBe('resume:a')
  })
})
