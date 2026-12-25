// bridge_persona_schedule forwards an optional expectedVersion so an agent can
// make its write conditional on the schedule it last read. Without it nothing
// is added to the request: bundles and prompts that predate the precondition
// keep working, and the server compares nothing for them.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { PersonaScheduleSchema, registerPersonaScheduleTools } from '../tools/persona-schedules.js'

const ctx = { serverUrl: 'http://localhost:3000', token: 'test-token', workspaceId: 'ws-test', projectId: 'proj-test', agentId: 'panel-1', spawnAttemptId: 'spawn-1' }
type Seen = { method: string; path: string; body: unknown }

async function withTool(reply: { status: number; body: unknown }, run: (call: (args: Record<string, unknown>) => Promise<{ isError?: boolean; text: string }>, requests: Seen[]) => Promise<void>): Promise<void> {
  const requests: Seen[] = []
  const previous = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    requests.push({ method: init?.method ?? 'GET', path: new URL(String(input)).pathname, body: init?.body ? JSON.parse(String(init.body)) : null })
    return Response.json(reply.body, { status: reply.status })
  }
  const server = new McpServer({ name: 'test', version: '1' })
  const client = new Client({ name: 'test-client', version: '1' })
  registerPersonaScheduleTools(server, ctx)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  try {
    await run(async (args) => {
      const result = await client.callTool({ name: 'bridge_persona_schedule', arguments: args })
      return { isError: result.isError as boolean | undefined, text: (result.content as Array<{ text: string }>)[0]!.text }
    }, requests)
  } finally {
    globalThis.fetch = previous
    await client.close()
    await server.close()
  }
}
const ok = { status: 200, body: { schedule: { id: 's1', version: 8 }, ok: true } }
const base = '/api/workspaces/ws-test/persona-schedules/s1'

describe('bridge_persona_schedule expectedVersion', () => {
  it('is sent in the body of update, enable, disable and delete when given', async () => {
    await withTool(ok, async (call, requests) => {
      await call({ action: 'update', scheduleId: 's1', duty: 'New text', expectedVersion: 7 })
      await call({ action: 'enable', scheduleId: 's1', expectedVersion: 7 })
      await call({ action: 'disable', scheduleId: 's1', expectedVersion: 7 })
      await call({ action: 'delete', scheduleId: 's1', expectedVersion: 7 })
      await call({ action: 'delete', scheduleId: 's1', expectedVersion: 7, discardUnread: true })
      assert.deepEqual(requests, [
        { method: 'PATCH', path: base, body: { duty: 'New text', expectedVersion: 7 } },
        { method: 'POST', path: `${base}/enable`, body: { expectedVersion: 7 } },
        { method: 'POST', path: `${base}/disable`, body: { expectedVersion: 7 } },
        { method: 'DELETE', path: base, body: { expectedVersion: 7 } },
        { method: 'DELETE', path: base, body: { discardUnread: true, expectedVersion: 7 } },
      ])
    })
  })

  it('adds nothing to the request when omitted', async () => {
    await withTool(ok, async (call, requests) => {
      await call({ action: 'update', scheduleId: 's1', duty: 'New text' })
      await call({ action: 'enable', scheduleId: 's1' })
      await call({ action: 'disable', scheduleId: 's1' })
      await call({ action: 'delete', scheduleId: 's1' })
      assert.deepEqual(requests.map(request => request.body), [{ duty: 'New text' }, null, null, null])
    })
  })

  it('surfaces a stale revision to the agent as an error naming the conflict', async () => {
    await withTool({ status: 409, body: { error: 'configuration_conflict', currentVersion: 9 } }, async (call) => {
      const result = await call({ action: 'enable', scheduleId: 's1', expectedVersion: 7 })
      assert.equal(result.isError, true)
      assert.match(result.text, /configuration_conflict/)
    })
  })

  it('rejects a non-positive or fractional revision before any request', async () => {
    for (const bad of [0, -1, 1.5]) assert.equal(PersonaScheduleSchema.safeParse({ action: 'enable', scheduleId: 's1', expectedVersion: bad }).success, false)
    assert.equal(PersonaScheduleSchema.safeParse({ action: 'enable', scheduleId: 's1', expectedVersion: 3 }).success, true)
    assert.match(PersonaScheduleSchema.shape.expectedVersion.description ?? '', /configuration_conflict/)
  })
})
