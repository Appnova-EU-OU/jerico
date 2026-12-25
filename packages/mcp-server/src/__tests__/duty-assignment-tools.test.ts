// P5 finding assignments ride on existing tools (no new tool): the
// bridge_duty_inbox assignment_* actions and run_now's assignment binding.
// Shape-only forwarding; every authority check is on the server.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { registerPersonaScheduleTools } from '../tools/persona-schedules.js'

const ctx = { serverUrl: 'http://localhost:3000', token: 'test-token', workspaceId: 'ws-test', projectId: 'proj-test', agentId: 'panel-1', spawnAttemptId: 'spawn-1' }
const A = '810b1d9d-31d0-4ebf-8b4a-5b9be040ce12'
const K = '2f4c3a1e-9d8b-4c7a-8e6f-1a2b3c4d5e6f'
const S = '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d'

type Call = { method: string; url: string; body: unknown }
async function withTools(run: (call: (tool: string, args: Record<string, unknown>) => Promise<{ isError?: boolean; text: string }>, calls: Call[]) => Promise<void>): Promise<void> {
  const calls: Call[] = []
  const previous = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    calls.push({ method: init?.method ?? 'GET', url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null })
    return Response.json({ ok: true }, { status: 200 })
  }
  const server = new McpServer({ name: 'test', version: '1' })
  const client = new Client({ name: 'test-client', version: '1' })
  registerPersonaScheduleTools(server, ctx)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  try {
    await run(async (tool, args) => {
      const result = await client.callTool({ name: tool, arguments: args })
      return { isError: result.isError as boolean | undefined, text: (result.content as Array<{ text: string }>)[0]!.text }
    }, calls)
  } finally {
    globalThis.fetch = previous
    await client.close()
    await server.close()
  }
}

describe('duty assignment actions on existing tools', () => {
  it('no new tool is registered for assignments', async () => {
    const server = new McpServer({ name: 'test', version: '1' })
    const names: string[] = []
    const original = server.tool.bind(server)
    const originalRegister = server.registerTool.bind(server)
    ;(server as unknown as { tool: (...args: unknown[]) => unknown }).tool = (...args: unknown[]) => { names.push(String(args[0])); return (original as (...a: unknown[]) => unknown)(...args) }
    ;(server as unknown as { registerTool: (...args: unknown[]) => unknown }).registerTool = (...args: unknown[]) => { names.push(String(args[0])); return (originalRegister as (...a: unknown[]) => unknown)(...args) }
    registerPersonaScheduleTools(server, ctx)
    assert.deepEqual(names.sort(), ['bridge_duty_inbox', 'bridge_duty_pr', 'bridge_morning_digest', 'bridge_persona_schedule'])
  })

  it('forwards each assignment action to its project-scoped route', async () => {
    await withTools(async (call, calls) => {
      await call('bridge_duty_inbox', { action: 'assignment_list', assignmentState: 'all', limit: 5 })
      await call('bridge_duty_inbox', { action: 'assignment_get', assignmentId: A })
      await call('bridge_duty_inbox', { action: 'assignment_propose', runId: S })
      await call('bridge_duty_inbox', { action: 'assignment_accept', assignmentId: A, expectedDecisionVersion: 1, fixerScheduleId: S })
      await call('bridge_duty_inbox', { action: 'assignment_dismiss', assignmentId: A, expectedDecisionVersion: 2, reason: 'false positive' })
      await call('bridge_duty_inbox', { action: 'assignment_claim', assignmentId: A, expectedDecisionVersion: 2 })
      await call('bridge_duty_inbox', { action: 'assignment_context', runId: S })
      const base = 'http://localhost:3000/api/workspaces/ws-test/projects/proj-test'
      assert.deepEqual(calls.map(c => [c.method, c.url, c.body]), [
        ['GET', `${base}/duty-assignments?state=all&limit=5`, null],
        ['GET', `${base}/duty-assignments/${A}`, null],
        ['POST', `${base}/duty-assignments/propose`, { sourceRunId: S }],
        ['POST', `${base}/duty-assignments/${A}/accept`, { expectedDecisionVersion: 1, fixerScheduleId: S }],
        ['POST', `${base}/duty-assignments/${A}/dismiss`, { expectedDecisionVersion: 2, reason: 'false positive' }],
        ['POST', `${base}/duty-assignments/${A}/claim`, { expectedDecisionVersion: 2 }],
        ['GET', `${base}/duty-assignment-context/${S}`, null],
      ])
    })
  })

  it('refuses a claim without the expected decision version before any request', async () => {
    await withTools(async (call, calls) => {
      const result = await call('bridge_duty_inbox', { action: 'assignment_claim', assignmentId: A })
      assert.equal(result.isError, true)
      assert.match(result.text, /expectedDecisionVersion/)
      assert.equal(calls.length, 0)
    })
  })

  it('run_now forwards the assignment binding and requires its fence', async () => {
    await withTools(async (call, calls) => {
      await call('bridge_persona_schedule', { action: 'run_now', scheduleId: S, idempotencyKey: K, assignmentId: A, assignmentFence: 3, assignmentDecisionVersion: 4 })
      assert.deepEqual(calls[0]!.body, { idempotencyKey: K, assignmentId: A, assignmentFence: 3, assignmentDecisionVersion: 4 })
      const missing = await call('bridge_persona_schedule', { action: 'run_now', scheduleId: S, idempotencyKey: K, assignmentId: A })
      assert.equal(missing.isError, true)
      assert.match(missing.text, /assignmentFence/)
      assert.equal(calls.length, 1)
      await call('bridge_persona_schedule', { action: 'run_now', scheduleId: S, idempotencyKey: K })
      assert.deepEqual(calls[1]!.body, { idempotencyKey: K })
    })
  })
})
