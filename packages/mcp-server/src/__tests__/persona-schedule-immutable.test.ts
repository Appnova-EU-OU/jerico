// bridge_persona_schedule update must refuse immutable schedule identity
// (daemonId/personaId/projectId) explicitly. It used to drop daemonId from the
// PATCH body, so "move this duty to machine B" silently left it on machine A.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { IMMUTABLE_UPDATE_ARGUMENTS, PersonaScheduleSchema, registerPersonaScheduleTools } from '../tools/persona-schedules.js'

const ctx = { serverUrl: 'http://localhost:3000', token: 'test-token', workspaceId: 'ws-test', projectId: 'proj-test', agentId: 'panel-1', spawnAttemptId: 'spawn-1' }

async function withTool(run: (call: (args: Record<string, unknown>) => Promise<{ isError?: boolean; text: string }>, requests: Array<{ method: string; body: unknown }>) => Promise<void>, description?: (text: string) => void): Promise<void> {
  const requests: Array<{ method: string; body: unknown }> = []
  const previous = globalThis.fetch
  globalThis.fetch = async (_input, init) => {
    requests.push({ method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null })
    return Response.json({ schedule: { id: 's1' } }, { status: 200 })
  }
  const server = new McpServer({ name: 'test', version: '1' })
  const client = new Client({ name: 'test-client', version: '1' })
  registerPersonaScheduleTools(server, ctx)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  try {
    if (description) {
      const tools = await client.listTools()
      description(tools.tools.find(tool => tool.name === 'bridge_persona_schedule')?.description ?? '')
    }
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

describe('bridge_persona_schedule update immutable identity', () => {
  for (const field of IMMUTABLE_UPDATE_ARGUMENTS) {
    it(`update with ${field} is refused before any request`, async () => {
      await withTool(async (call, requests) => {
        const result = await call({ action: 'update', scheduleId: 's1', duty: 'New text', [field]: 'other' })
        assert.equal(requests.length, 0, `${field} update must not make a request`)
        assert.equal(result.isError, true)
        assert.match(result.text, /immutable_field/)
        assert.match(result.text, new RegExp(field))
        assert.deepEqual(requests, [])
      })
    })
  }

  it('an ordinary update is still forwarded without identity fields', async () => {
    await withTool(async (call, requests) => {
      const result = await call({ action: 'update', scheduleId: 's1', duty: 'New text' })
      assert.equal(result.isError, undefined)
      assert.deepEqual(requests, [{ method: 'PATCH', body: { duty: 'New text' } }])
    })
  })

  it('create still requires and forwards daemonId', async () => {
    await withTool(async (call, requests) => {
      await call({ action: 'create', personaId: 'p', projectId: 'proj-test', daemonId: 'd', duty: 'x', kind: 'daily', atTime: '09:00', timezone: 'UTC' })
      assert.equal((requests[0]!.body as Record<string, unknown>).daemonId, 'd')
    })
  })

  it('the tool and argument descriptions state the contract', async () => {
    assert.match(PersonaScheduleSchema.shape.daemonId.description ?? '', /Immutable: update with daemonId, personaId or projectId is refused \(immutable_field\)/)
    await withTool(async () => {}, text => assert.match(text, /Update never changes daemonId\/personaId\/projectId/))
  })
})
