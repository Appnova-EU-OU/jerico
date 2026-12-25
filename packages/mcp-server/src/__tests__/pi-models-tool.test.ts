import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerOrchestrationTools } from '../tools/orchestration.js'
import { createTodoRunSessionState } from '../todo-run-session.js'

type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>

function piModelsTool(): Handler {
  let handler: Handler | undefined
  registerOrchestrationTools({
    registerTool() {},
    tool(name: string, ...args: unknown[]) { if (name === 'bridge_list_pi_models') handler = args.at(-1) as Handler },
  } as never, {
    serverUrl: 'http://bridge.test/', token: 'fixture', projectId: 'project-1', workspaceId: 'workspace-1', agentId: 'orchestrator-1',
  }, createTodoRunSessionState())
  assert(handler, 'bridge_list_pi_models is not registered')
  return handler
}

test('bridge_list_pi_models reads the private project inventory and passes a refusal through', async () => {
  const call = piModelsTool()
  const seen: Array<{ method?: string; url: string }> = []
  const inventory = { status: 'ready', models: ['fixture/@cf/model'], thinkingLevels: ['high'] }
  let reply = () => Response.json(inventory)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => { seen.push({ method: init?.method, url: String(url) }); return reply() }
  try {
    const base = 'http://bridge.test/api/workspaces/workspace-1/projects/project-1/pi-models'
    await call({})
    const result = await call({ daemonId: 'machine-1', model: 'fixture/@cf/model' })
    assert.deepEqual(seen, [
      { method: 'GET', url: base },
      { method: 'GET', url: base + '?daemonId=machine-1&model=fixture%2F%40cf%2Fmodel' },
    ])
    assert.deepEqual(JSON.parse(result.content[0]!.text), inventory)

    const denial = { error: 'pi_models_panel_scope_required' }
    reply = () => Response.json(denial, { status: 403 })
    const refused = await call({})
    assert.equal(refused.isError, true)
    assert.deepEqual(JSON.parse(refused.content[0]!.text), denial)
  } finally {
    globalThis.fetch = originalFetch
  }
})
