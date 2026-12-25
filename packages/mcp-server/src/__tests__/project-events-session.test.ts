import { it } from 'node:test'
import assert from 'node:assert/strict'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createTodoRunSessionState } from '../todo-run-session.js'
import { registerOrchestrationTools } from '../tools/orchestration.js'

it('forwards the session filter through the registered event tool', async () => {
  const seen: string[] = []
  const previous = globalThis.fetch
  globalThis.fetch = async input => { seen.push(String(input)); return Response.json({ events: [] }) }
  const server = new McpServer({ name: 'test', version: '1' })
  const client = new Client({ name: 'test', version: '1' })
  registerOrchestrationTools(server, { serverUrl: 'http://localhost:3000', token: 'test', workspaceId: 'w', projectId: 'p', agentId: 'agent' }, createTodoRunSessionState())
  const [ct, st] = InMemoryTransport.createLinkedPair()
  await Promise.all([client.connect(ct), server.connect(st)])
  try {
    const result = await client.callTool({ name: 'bridge_get_project_events', arguments: { eventType: 'persona_duty_result', sessionId: 'run-id' } })
    assert.equal(result.isError, undefined)
    const url = new URL(seen[0]!)
    assert.equal(url.searchParams.get('sessionId'), 'run-id')
    assert.equal(url.searchParams.get('eventType'), 'persona_duty_result')
    assert.match(url.pathname, /\/projects\/p\/events$/)
  } finally { globalThis.fetch = previous; await client.close(); await server.close() }
})

it('reports oversized summaries before fetch using UTF-16 length', async () => {
  const seen: string[] = []
  const previous = globalThis.fetch
  globalThis.fetch = async input => { seen.push(String(input)); return Response.json({ id: 'event' }) }
  const server = new McpServer({ name: 'test', version: '1' })
  const client = new Client({ name: 'test', version: '1' })
  registerOrchestrationTools(server, { serverUrl: 'http://localhost:3000', token: 'test', workspaceId: 'w', projectId: 'p', agentId: 'agent' }, createTodoRunSessionState())
  const [ct, st] = InMemoryTransport.createLinkedPair()
  await Promise.all([client.connect(ct), server.connect(st)])
  try {
    for (const summary of ['x'.repeat(512), '😀'.repeat(256)]) {
      const result = await client.callTool({ name: 'bridge_record_event', arguments: { eventType: 'note', summary } })
      assert.equal(result.isError, undefined)
    }
    assert.equal(seen.length, 2)
    for (const summary of ['x'.repeat(513), '😀'.repeat(256) + 'x']) {
      const result = await client.callTool({ name: 'bridge_record_event', arguments: { eventType: 'note', summary } })
      assert.equal(result.isError, true)
      assert.match(JSON.stringify(result), /summary was 513 UTF-16 code units, maximum is 512 \(excess: 1\)/)
    }
    assert.equal(seen.length, 2)
  } finally { globalThis.fetch = previous; await client.close(); await server.close() }
})

it('advertises summary maxLength 512 in tools/list and still reports the actual length', async () => {
  const server = new McpServer({ name: 'test', version: '1' })
  const client = new Client({ name: 'test', version: '1' })
  registerOrchestrationTools(server, { serverUrl: 'http://localhost:3000', token: 'test', workspaceId: 'w', projectId: 'p', agentId: 'agent' }, createTodoRunSessionState())
  const [ct, st] = InMemoryTransport.createLinkedPair()
  await Promise.all([client.connect(ct), server.connect(st)])
  try {
    const { tools } = await client.listTools()
    const tool = tools.find(t => t.name === 'bridge_record_event')
    const summary = (tool?.inputSchema as unknown as { properties: { summary: { maxLength?: number } } }).properties.summary
    assert.equal(summary.maxLength, 512)
    const result = await client.callTool({ name: 'bridge_record_event', arguments: { eventType: 'note', summary: 'x'.repeat(600) } })
    assert.equal(result.isError, true)
    assert.match(JSON.stringify(result), /summary was 600 UTF-16 code units, maximum is 512 \(excess: 88\)/)
  } finally { await client.close(); await server.close() }
})
