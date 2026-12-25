// bridge_clash is shape-only forwarding to the clash lead routes.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { registerClashTools } from '../tools/clash.js'

const ctx = { serverUrl: 'http://localhost:3000', token: 'test-token', workspaceId: 'ws-test', projectId: 'proj-test', agentId: 'panel-1', spawnAttemptId: 'spawn-1' }
const P = '/api/workspaces/ws-test/projects/proj-test/clash-occurrences/occ-1'
const D = 'a'.repeat(64)
type Call = { method: string; url: string; body: unknown }

async function withTool(run: (call: (args: Record<string, unknown>) => Promise<{ isError?: boolean; text: string }>, calls: Call[]) => Promise<void>, projectId = ctx.projectId): Promise<void> {
  const calls: Call[] = []
  const previous = globalThis.fetch
  globalThis.fetch = async (input, init) => { calls.push({ method: init?.method ?? 'GET', url: new URL(String(input)).pathname, body: init?.body ? JSON.parse(String(init.body)) : null }); return Response.json({ ok: true }, { status: 200 }) }
  const server = new McpServer({ name: 'test', version: '1' })
  const client = new Client({ name: 'test-client', version: '1' })
  registerClashTools(server, { ...ctx, projectId })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(b), client.connect(a)])
  try {
    await run(async args => { const r = await client.callTool({ name: 'bridge_clash', arguments: args }); return { isError: r.isError as boolean | undefined, text: (r.content as Array<{ text: string }>)[0]!.text } }, calls)
  } finally { globalThis.fetch = previous; await client.close(); await server.close() }
}

describe('bridge_clash', () => {
  it('forwards every action to its lead route with the exact body', async () => {
    await withTool(async (call, calls) => {
      await call({ action: 'roster', occurrenceId: 'occ-1' })
      await call({ action: 'register_seat', occurrenceId: 'occ-1', seatId: 'seat-1', panelId: 'p1', completionId: 'c1', briefDigest: D })
      await call({ action: 'seat_report', occurrenceId: 'occ-1', seatId: 'seat-1', reportRef: 'reports/seat-1.md' })
      await call({ action: 'check', occurrenceId: 'occ-1' })
      await call({ action: 'finish', occurrenceId: 'occ-1', outcome: { kind: 'topic', report: { agreements: ['a'], disagreements: [], evidence: [], unresolved: [] } } })
      const report = { agreements: ['a'], disagreements: [], evidence: ['e'], unresolved: [] }
      const codeOutcome = { kind: 'code', report, summary: 'Fix the parser', findings: [{ title: 'Parser drops the last token', severity: 'high', evidence: 'src/parse.ts line 40', location: 'src/parse.ts' }] }
      await call({ action: 'finish', occurrenceId: 'occ-1', outcome: codeOutcome })
      assert.deepEqual(calls, [
        { method: 'POST', url: `${P}/roster`, body: {} },
        { method: 'POST', url: `${P}/seats`, body: { seatId: 'seat-1', panelId: 'p1', completionId: 'c1', briefDigest: D } },
        { method: 'POST', url: `${P}/seats`, body: { seatId: 'seat-1', reportRef: 'reports/seat-1.md' } },
        { method: 'POST', url: `${P}/check`, body: {} },
        { method: 'POST', url: `${P}/finish`, body: { outcome: { kind: 'topic', report: { agreements: ['a'], disagreements: [], evidence: [], unresolved: [] } } } },
        { method: 'POST', url: `${P}/finish`, body: { outcome: codeOutcome } },
      ])
    })
  })

  it('refuses a missing argument or a malformed shape before any request', async () => {
    await withTool(async (call, calls) => {
      assert.equal((await call({ action: 'register_seat', occurrenceId: 'occ-1', seatId: 'seat-1' })).isError, true)
      assert.equal((await call({ action: 'register_seat', occurrenceId: 'occ-1', seatId: 's', panelId: 'p', completionId: 'c', briefDigest: 'short' })).isError, true)
      assert.equal((await call({ action: 'finish', occurrenceId: 'occ-1', outcome: { kind: 'topic', report: { agreements: [] } } })).isError, true)
      // The pre-FIX7 hand-off by assignment id is gone: a code outcome carries findings, never a pointer to a pre-existing assignment.
      assert.equal((await call({ action: 'finish', occurrenceId: 'occ-1', outcome: { kind: 'code', assignmentId: '810b1d9d-31d0-4ebf-8b4a-5b9be040ce12' } })).isError, true)
      assert.equal((await call({ action: 'finish', occurrenceId: 'occ-1', outcome: { kind: 'code', findings: [{ title: 't', severity: 'urgent', evidence: 'e' }] } })).isError, true)
      assert.equal((await call({ action: 'finish', occurrenceId: 'occ-1', outcome: { kind: 'code', findings: [] } })).isError, true)
      assert.equal((await call({ action: 'finish', occurrenceId: 'occ-1', outcome: { kind: 'merge', assignmentId: '810b1d9d-31d0-4ebf-8b4a-5b9be040ce12' } })).isError, true)
      assert.equal((await call({ action: 'finish', occurrenceId: 'occ-1' })).isError, true)
      assert.equal((await call({ action: 'push', occurrenceId: 'occ-1' })).isError, true)
      assert.deepEqual(calls, [])
    })
  })

  it('is refused outside a project scope', async () => {
    await withTool(async (call, calls) => {
      assert.equal((await call({ action: 'roster', occurrenceId: 'occ-1' })).isError, true)
      assert.deepEqual(calls, [])
    }, 'workspace')
  })
})
