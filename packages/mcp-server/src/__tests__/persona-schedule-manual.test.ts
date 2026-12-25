// bridge_persona_schedule with kind='manual' (clockless duties, spec
// 2026-11-04-duty-trigger-model.md §1.4): the tool requires atTime only for
// daily/weekly, forwards a manual create with no clock, and passes a clock a
// caller did send through unchanged so the server refuses it (400
// clock_fields_forbidden_for_manual) rather than the tool dropping it silently.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { PersonaScheduleSchema, registerPersonaScheduleTools } from '../tools/persona-schedules.js'

const ctx = { serverUrl: 'http://localhost:3000', token: 'test-token', workspaceId: 'ws-test', projectId: 'proj-test', agentId: 'panel-1', spawnAttemptId: 'spawn-1' }
const TARGET = { personaId: 'p', projectId: 'proj-test', daemonId: 'd', duty: 'Summarise open PRs.', timezone: 'UTC' }

async function withTool(run: (call: (args: Record<string, unknown>) => Promise<{ isError?: boolean; text: string }>, bodies: Array<{ method: string; body: unknown }>) => Promise<void>): Promise<void> {
  const bodies: Array<{ method: string; body: unknown }> = []
  const previous = globalThis.fetch
  globalThis.fetch = async (_input, init) => {
    bodies.push({ method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null })
    return Response.json({ created: true, schedule: { id: 's1', kind: 'manual', atTime: null, nextFireAt: null } }, { status: 201 })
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
    }, bodies)
  } finally {
    globalThis.fetch = previous
    await client.close()
    await server.close()
  }
}

describe('bridge_persona_schedule kind=manual', () => {
  it('the schema accepts manual and its description says it has no clock', () => {
    assert.equal(PersonaScheduleSchema.shape.kind.safeParse('manual').success, true)
    assert.equal(PersonaScheduleSchema.shape.kind.safeParse('hourly').success, false)
    assert.match(PersonaScheduleSchema.shape.kind.description ?? '', /manual means no clock; fire it with run_now, hooks or events/)
  })

  it('a manual create needs no atTime and is forwarded with none', async () => {
    await withTool(async (call, bodies) => {
      const result = await call({ action: 'create', kind: 'manual', ...TARGET })
      assert.equal(result.isError, undefined)
      assert.deepEqual(bodies, [{ method: 'POST', body: { ...TARGET, kind: 'manual' } }])
    })
  })

  it('a manual create that carries a clock is forwarded unchanged, for the server to refuse', async () => {
    await withTool(async (call, bodies) => {
      await call({ action: 'create', kind: 'manual', atTime: '09:00', weekdays: [1], retryOnDaemonOffline: true, ...TARGET })
      assert.deepEqual(bodies[0]!.body, { ...TARGET, kind: 'manual', atTime: '09:00', weekdays: [1], retryOnDaemonOffline: true })
    })
  })

  it('daily and weekly still require atTime before any request is made', async () => {
    await withTool(async (call, bodies) => {
      for (const kind of ['daily', 'weekly']) {
        const result = await call({ action: 'create', kind, ...TARGET })
        assert.equal(result.isError, true)
        assert.match(result.text, /missing required argument: atTime/)
      }
      assert.equal(bodies.length, 0)
    })
  })

  it('an update can convert to manual by sending kind only', async () => {
    await withTool(async (call, bodies) => {
      await call({ action: 'update', scheduleId: 's1', kind: 'manual' })
      assert.deepEqual(bodies, [{ method: 'PATCH', body: { kind: 'manual' } }])
    })
  })
})
