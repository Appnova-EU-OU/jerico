import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { registerMcpLive, isMcpLiveChildRetired, type BridgeContext } from '../api.js'

const originalFetch = globalThis.fetch
const ctx = (): BridgeContext => ({
  serverUrl: 'http://bridge.test', token: 'daemon-token', workspaceId: 'workspace-1',
  projectId: 'project-1', agentId: 'agy-1', spawnAttemptId: 'attempt-1',
})

afterEach(() => { globalThis.fetch = originalFetch })

test('MCP child registers its authenticated panel generation and refreshes the heartbeat', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = []
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! })
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }) as typeof fetch
  const child = ctx()
  assert.equal(await registerMcpLive(child), true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.url, 'http://bridge.test/api/workspaces/workspace-1/agents/agy-1/mcp-live')
  assert.deepEqual(calls[0]!.init.headers, {
    Authorization: 'Bearer daemon-token',
    'X-Bridge-Panel-Id': 'agy-1',
    'X-Bridge-Spawn-Attempt-Id': 'attempt-1',
    'X-Bridge-MCP-Steer-Tools': 'bridge_get_task_steers,bridge_ack_task_steer',
  })
  assert.equal(await registerMcpLive(child), true)
  assert.equal(calls.length, 1)
  assert.equal(await registerMcpLive(child, true), true)
  assert.equal(calls.length, 2)
})

test('stale child stops after 409 or 404; missing identity never asserts live', async () => {
  let calls = 0
  globalThis.fetch = (async () => {
    calls++
    return new Response('{}', { status: 409 })
  }) as typeof fetch
  const child = ctx()
  assert.equal(await registerMcpLive(child), false)
  assert.equal(await registerMcpLive(child, true), false)
  assert.equal(calls, 1)
  const missing = ctx()
  globalThis.fetch = (async () => {
    calls++
    return new Response('{}', { status: 404 })
  }) as typeof fetch
  assert.equal(await registerMcpLive(missing), false)
  assert.equal(await registerMcpLive(missing, true), false)
  assert.equal(calls, 2)
  assert.equal(await registerMcpLive({ ...ctx(), spawnAttemptId: undefined }), false)
  assert.equal(calls, 2)
})

test('T10 transient 503 keeps child eligible for a later successful registration', async () => {
  const responses = [200, 503, 200]
  let calls = 0
  globalThis.fetch = (async () => new Response('{}', { status: responses[calls++]! })) as typeof fetch
  const child = ctx()
  assert.equal(await registerMcpLive(child, true), true)
  assert.equal(await registerMcpLive(child, true), false)
  assert.equal(isMcpLiveChildRetired(child), false)
  assert.equal(await registerMcpLive(child, true), true)
  assert.equal(calls, 3)
})
