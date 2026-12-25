import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { pollAgentMessages } from '../api.js'
import { registerOrchestrationTools } from '../tools/orchestration.js'
import { createTodoRunSessionState } from '../todo-run-session.js'

const ctx = { serverUrl: 'http://bridge.test', token: 'panel-token', projectId: '', workspaceId: 'workspace', agentId: 'panel' }
type Tool = (input: never) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>

test('task steer tools forward the dispatch tuple, worker receipt and read cursor', async () => {
  const handlers = new Map<string, Tool>()
  registerOrchestrationTools({ registerTool() {}, tool(name: string, description: string, _schema: unknown, handler: Tool) {
    if (name.includes('steer')) {
      const expectedDescription: Record<string, RegExp> = {
        bridge_steer_task: /pull-eligible free-task dispatch.*IDs-only panel message/i,
        bridge_get_task_steers: /before sealing.*marks a queued amendment delivered/i,
        bridge_ack_task_steer: /cannot_apply with a short reason.*successful task seal requires applied/i,
      }
      assert.match(description, expectedDescription[name]!)
      handlers.set(name, handler)
    }
  } } as never, ctx, createTodoRunSessionState())

  const completionId = randomUUID()
  const admitBody = { agentId: 'worker', dispatchId: randomUUID(), panelInstanceId: 22, idempotencyKey: randomUUID(), text: 'amend' }
  const ackBody = { receiptId: randomUUID(), steerId: randomUUID(), contentDigest: 'a'.repeat(64), disposition: 'cannot_apply', note: 'reason' }
  const cases = [
    { name: 'bridge_steer_task', path: `${completionId}/steers`, args: { completionId, ...admitBody }, body: admitBody, method: 'POST', status: 202 },
    { name: 'bridge_ack_task_steer', path: 'steers/ack', args: ackBody, body: ackBody, method: 'POST', status: 409 },
    { name: 'bridge_get_task_steers', path: `${completionId}/steers?afterSequence=1&limit=2`, args: { completionId, afterSequence: 1, limit: 2, receiptId: ackBody.receiptId }, receiptHeader: ackBody.receiptId, method: 'GET', status: 200 },
    { name: 'bridge_get_task_steers', path: `${completionId}/steers`, args: { completionId }, method: 'GET', status: 200 },
  ]
  assert.equal(handlers.size, 3)
  const originalFetch = globalThis.fetch
  try {
    for (const { name, path, args, body, method, status, receiptHeader } of cases) {
      const expected = status === 409 ? { error: 'steer_binding_stale', reason: 'digest_mismatch' } : { ok: true }
      globalThis.fetch = async (url, init) => {
        assert.equal(String(url), `http://bridge.test/api/workspaces/workspace/completion/free/${path}`)
        assert.equal(init?.method, method)
        assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer panel-token')
        assert.equal(new Headers(init?.headers).get('X-Bridge-Completion-Receipt'), receiptHeader ?? null)
        assert.deepEqual(init?.body ? JSON.parse(String(init.body)) : undefined, body)
        return Response.json(expected, { status })
      }
      const result = await handlers.get(name)!(args as never)
      assert.deepEqual(JSON.parse(result.content[0]!.text), expected)
      assert.equal(result.isError, status === 409 ? true : undefined)
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})


test('Quick Launch polls the workspace panel mailbox advertised by the daemon context', async () => {
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), 'http://bridge.test/api/workspaces/workspace/agents/panel/messages?since=123')
      assert.equal(init?.method, 'GET')
      assert.equal(new Headers(init?.headers).get('X-Bridge-Panel-Id'), 'panel')
      return Response.json({ messages: [], cursor: 123 })
    }
    assert.deepEqual(await pollAgentMessages({ ...ctx, projectId: 'workspace' }, 123), { messages: [], cursor: 123 })
  } finally {
    globalThis.fetch = originalFetch
  }
})
