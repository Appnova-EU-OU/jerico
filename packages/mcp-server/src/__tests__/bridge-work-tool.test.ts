import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createTodoRunSessionState } from '../todo-run-session.js'
import { registerOrchestrationTools } from '../tools/orchestration.js'
import type { ZodTypeAny } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>

function fixture() {
  const handlers = new Map<string, Handler>()
  const schemas = new Map<string, Record<string, ZodTypeAny>>()
  registerOrchestrationTools({
    registerTool(name: string, config: { inputSchema: { shape: Record<string, ZodTypeAny> } }, handler: Handler) {
      handlers.set(name, handler)
      schemas.set(name, config.inputSchema.shape)
    },
    tool(name: string, ...args: unknown[]) {
      handlers.set(name, args.at(-1) as Handler)
      schemas.set(name, args.at(-2) as Record<string, ZodTypeAny>)
    },
  } as never, {
    serverUrl: 'http://bridge.test', token: 'test', projectId: 'project-1', workspaceId: 'workspace-1', agentId: 'orch-1',
  }, createTodoRunSessionState())
  return { handlers, schemas }
}

async function capture(run: () => Promise<unknown>, reply: unknown): Promise<Array<{ method: string; url: string; body: unknown }>> {
  const calls: Array<{ method: string; url: string; body: unknown }> = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    calls.push({ method: init?.method ?? 'GET', url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return Response.json(reply)
  }
  try { await run() } finally { globalThis.fetch = originalFetch }
  return calls
}

describe('bridge_work', () => {
  it('presents the result schema through the actual MCP SDK', async () => {
    const server = new McpServer({ name: 'test', version: '1' })
    registerOrchestrationTools(server, { serverUrl: 'http://bridge.test', token: 'test', projectId: 'p', workspaceId: 'w', agentId: 'a' }, createTodoRunSessionState())
    const client = new Client({ name: 'test-client', version: '1' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    try {
      const { tools } = await client.listTools()
      const tool = tools.find(item => item.name === 'bridge_complete_free_task')
      assert.ok(tool)
      const schema = JSON.stringify(tool.inputSchema)
      assert.match(schema, /recommendedAction/)
      assert.match(schema, /480/)
      assert.match(schema, /findings must be empty/)
      const response = await client.callTool({ name: 'bridge_complete_free_task', arguments: {
        receiptId: '00000000-0000-4000-8000-000000000000', outcome: 'complete',
        result: { status: 'no_findings', summary: 's', findings: [{ title: 't', severity: 'info', evidence: 'e' }] },
      } })
      assert.equal(response.isError, true)
    } finally {
      await client.close()
      await server.close()
    }
  })
  it('validates scheduled result severities and every text boundary', () => {
    const schema = fixture().schemas.get('bridge_complete_free_task')!['result']!
    const finding = { title: 't', severity: 'info', evidence: 'e', location: 'l' }
    const base = { status: 'findings', summary: 's', findings: [finding] }
    for (const severity of ['info', 'low', 'medium', 'high', 'critical']) {
      assert.equal(schema.safeParse({ ...base, findings: [{ ...finding, severity }] }).success, true)
    }
    for (const [field, limit] of [['summary', 480], ['recommendedAction', 480], ['limitations', 480]] as const) {
      assert.equal(schema.safeParse({ ...base, [field]: 'x'.repeat(limit) }).success, true)
      assert.equal(schema.safeParse({ ...base, [field]: 'x'.repeat(limit + 1) }).success, false)
    }
    for (const [field, limit] of [['title', 200], ['evidence', 1000], ['location', 300]] as const) {
      assert.equal(schema.safeParse({ ...base, findings: [{ ...finding, [field]: 'x'.repeat(limit) }] }).success, true)
      assert.equal(schema.safeParse({ ...base, findings: [{ ...finding, [field]: 'x'.repeat(limit + 1) }] }).success, false)
    }
    assert.equal(schema.safeParse({ ...base, status: 'no_findings' }).success, false)
    assert.equal(schema.safeParse({ ...base, status: 'no_findings', findings: [] }).success, true)
    assert.equal(schema.safeParse({ ...base, findings: Array(21).fill(finding) }).success, false)
    assert.equal(schema.safeParse({ ...base, extra: true }).success, false)
    assert.equal(schema.safeParse({ ...base, findings: [{ ...finding, extra: true }] }).success, false)
  })
  it('maps each action onto its project ledger route, and confirm has no MCP path', async () => {
    const { handlers, schemas } = fixture()
    const tool = handlers.get('bridge_work')!
    assert.deepEqual(schemas.get('bridge_work')!['action']!.parse('get'), 'get')
    assert.throws(() => schemas.get('bridge_work')!['action']!.parse('confirm'))
    const base = 'http://bridge.test/api/workspaces/workspace-1/projects/project-1'
    const create = await capture(() => tool({ action: 'create', label: 'review', declaredQuorum: 2, attributes: { scope: 'api' } }), { ok: true, workId: 'w1' })
    assert.deepEqual(create, [{ method: 'POST', url: `${base}/free-works`, body: { label: 'review', declaredQuorum: 2, attributes: { scope: 'api' } } }])
    const propose = await capture(() => tool({ action: 'propose_quorum', quorum: 3 }), { ok: true, proposalId: 'p1', status: 'pending_browser_confirmation' })
    assert.deepEqual(propose, [{ method: 'POST', url: `${base}/free-work-quorum/proposal`, body: { quorum: 3 } }])
    const get = await capture(() => tool({ action: 'get', workId: 'w 1' }), { ok: true })
    assert.deepEqual(get, [{ method: 'GET', url: `${base}/free-works/w%201`, body: undefined }])
  })

  it('bridge_dispatch_brief forwards the seatBinding a work was created for', async () => {
    const { handlers } = fixture()
    const seatBinding = { workId: 'w1', seat: 'reviewer', reportArtifact: 'docs/review.md' }
    const calls = await capture(() => handlers.get('bridge_dispatch_brief')!({ agentId: 'worker-1', text: 'Review', seatBinding }), { ok: true })
    assert.deepEqual(calls, [{ method: 'POST', url: 'http://bridge.test/api/workspaces/workspace-1/agents/worker-1/dispatch-brief', body: { text: 'Review', seatBinding } }])
  })

  it('bridge_dispatch_free_task takes no seatBinding: its panels have no project', () => {
    const { schemas } = fixture()
    assert.equal('seatBinding' in schemas.get('bridge_dispatch_free_task')!, false)
    assert.equal('seatBinding' in schemas.get('bridge_dispatch_brief')!, true)
  })
})

describe('FIX15 F2: the seating recipe is in the tool text, in the source and in both selectable bundles', () => {
  const PHRASES = ['review_judges_required', 'review_judges_mismatch', 'Night fields are NOT the remedy', 'derives judges from the one assigned PR chain you own']
  it('is served through the actual MCP SDK from the source', async () => {
    const server = new McpServer({ name: 'test', version: '1' })
    registerOrchestrationTools(server, { serverUrl: 'http://bridge.test', token: 'test', projectId: 'p', workspaceId: 'w', agentId: 'a' }, createTodoRunSessionState())
    const { registerPersonaScheduleTools } = await import('../tools/persona-schedules.js')
    registerPersonaScheduleTools(server, { serverUrl: 'http://bridge.test', token: 'test', projectId: 'p', workspaceId: 'w', agentId: 'a' } as never)
    const client = new Client({ name: 'test-client', version: '1' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    try {
      const { tools } = await client.listTools()
      const dispatch = tools.find(item => item.name === 'bridge_dispatch_brief')!
      const judges = (dispatch.inputSchema as unknown as { properties: { seatBinding: { properties: { judges: { description?: string } } } } }).properties.seatBinding.properties.judges
      assert.match(judges.description ?? '', /review_judges_required/)
      assert.match(judges.description ?? '', /review_judges_mismatch/)
      assert.match(judges.description ?? '', /Night fields are NOT the remedy/)
      const inbox = tools.find(item => item.name === 'bridge_duty_inbox')!
      assert.match(inbox.description ?? '', /an interactive orchestrator needs NO night fields/)
    } finally { await client.close(); await server.close() }
  })
  for (const bundle of ['packages/mcp-server/dist/index.cjs', 'packages/daemon/dist/bridge-mcp.cjs']) {
    it(`${bundle} carries the same text (a stale bundle hands a worker the old recipe)`, async () => {
      const { readFileSync } = await import('node:fs')
      const { resolve } = await import('node:path')
      const text = readFileSync(resolve(__dirname, '../../../..', bundle), 'utf8')
      for (const phrase of PHRASES) assert.ok(text.includes(phrase), `${bundle} lacks: ${phrase}`)
    })
  }
})
