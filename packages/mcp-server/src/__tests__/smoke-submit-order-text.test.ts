// The smoke step has the OPPOSITE order of the review step: a reviewer submits then seals, a smoke
// verifier seals then submits. The order is stated in the tool text (real MCP SDK listTools from source)
// and must be present in both committed bundles the daemon can select.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { registerPersonaScheduleTools } from '../tools/persona-schedules.js'
import { registerOrchestrationTools } from '../tools/orchestration.js'
import { createTodoRunSessionState } from '../todo-run-session.js'

const ctx = { serverUrl: 'http://localhost:3000', token: 'test-token', workspaceId: 'ws-test', projectId: 'proj-test', agentId: 'panel-1', spawnAttemptId: 'spawn-1' }
const repoRoot = resolve(__dirname, '../../../..')
const BUNDLES = ['packages/mcp-server/dist/index.cjs', 'packages/daemon/dist/bridge-mcp.cjs']
/** The order sentences, as they must appear verbatim in the tool text. */
const ORDER = [
  'failed status includes bounded UNTRUSTED daemon diagnostics',
  'approved round followed by a failed required smoke of that exact candidate',
  'Smoke order: trigger daemon execution, inspect its result and if it PASSES seal your own task complete',
  'then smoke_submit the daemon reference',
  'The two orders differ on purpose: a reviewer submits then seals, a smoke verifier seals then submits.',
  'next: seal_complete_then_resubmit',
  'never seal failed because a submit was early',
  'next: dispatch_fresh_verifier',
  'review_submit (runId, workId, seat, verdict, baseSha, headSha, report) is called by each REVIEWER to record its own candidate-bound verdict and report BEFORE it seals',
]
const DISPATCH_ORDER = 'Smoke order: a smoke-verifier seat seals complete and THEN calls smoke_submit (a reviewer calls review_submit and THEN seals)'

async function listed(): Promise<Record<string, string>> {
  const server = new McpServer({ name: 'test', version: '1' })
  const client = new Client({ name: 'test-client', version: '1' })
  registerPersonaScheduleTools(server, ctx)
  registerOrchestrationTools(server, ctx, createTodoRunSessionState())
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  try {
    const { tools } = await client.listTools()
    return Object.fromEntries(tools.map(tool => [tool.name, JSON.stringify(tool)]))
  } finally { await client.close(); await server.close() }
}

describe('smoke_submit order is stated in the tool text', () => {
  it('real listTools from source: bridge_duty_inbox and bridge_dispatch_brief carry the order', async () => {
    const tools = await listed()
    const inbox = JSON.parse(tools.bridge_duty_inbox!).description as string
    for (const sentence of ORDER) assert(inbox.includes(sentence), `bridge_duty_inbox lacks: ${sentence}`)
    assert(tools.bridge_dispatch_brief!.includes(DISPATCH_ORDER), 'bridge_dispatch_brief lacks the smoke order')
  })
  for (const bundle of BUNDLES) {
    it(`${bundle} carries the same order text`, () => {
      const text = readFileSync(resolve(repoRoot, bundle), 'utf8')
      // Bundled string literals are escaped (\' etc.); compare on the apostrophe-free sentences.
      for (const sentence of [...ORDER, DISPATCH_ORDER]) assert(text.includes(sentence), `${bundle} lacks: ${sentence}`)
    })
  }
})
