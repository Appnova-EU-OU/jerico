import { it } from 'node:test'
import assert from 'node:assert/strict'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { registerPersonaScheduleTools } from '../tools/persona-schedules.js'

it('registers the real digest tool and enforces discriminated inputs', async () => {
  const seen: string[] = []
  const previous = globalThis.fetch
  globalThis.fetch = async input => { seen.push(String(input)); return Response.json({ version: 1 }) }
  const server = new McpServer({ name: 'test', version: '1' })
  const client = new Client({ name: 'test', version: '1' })
  registerPersonaScheduleTools(server, { serverUrl: 'http://localhost:3000', token: 'test', workspaceId: 'w', projectId: 'p', agentId: 'orch', spawnAttemptId: 'spawn' })
  const [ct, st] = InMemoryTransport.createLinkedPair()
  await Promise.all([client.connect(ct), server.connect(st)])
  try {
    const list = await client.listTools()
    assert.ok(list.tools.some(t => t.name === 'bridge_morning_digest'))
    const good = await client.callTool({ name: 'bridge_morning_digest', arguments: { action: 'get', timezone: 'UTC', date: '2026-11-05' } })
    assert.equal(good.isError, undefined)
    assert.match(seen[0]!, /morning-digest\?timezone=UTC&date=2026-11-05/)
    const invalid = await client.callTool({ name: 'bridge_morning_digest', arguments: { action: 'get', timezone: 'UTC', id: 'unexpected' } })
    assert.equal(invalid.isError, true)
    assert.equal(seen.length, 1)
    const detail = await client.callTool({ name: 'bridge_morning_digest', arguments: { action: 'evidence', kind: 'duty_run', id: 'run1' } })
    assert.equal(detail.isError, undefined)
    assert.match(seen[1]!, /morning-digest\/evidence\/duty_run\/run1/)
  } finally { globalThis.fetch = previous; await client.close(); await server.close() }
})
