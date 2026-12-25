import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createTodoRunSessionState } from '../todo-run-session.js'
import { registerOrchestrationTools } from '../tools/orchestration.js'

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>

describe('bridge_spawn_worker REST contract', () => {
  it('preserves the 409 reason and remedy as an MCP error', async () => {
    const handlers = new Map<string, Handler>()
    let description = ''
    registerOrchestrationTools({
      registerTool() {},
      tool(name: string, ...args: unknown[]) {
        handlers.set(name, args.at(-1) as Handler)
        if (name === 'bridge_spawn_worker') description = String(args[0])
      },
    } as never, {
      serverUrl: 'http://bridge.test', token: 'test', projectId: 'project-1', workspaceId: 'workspace-1', agentId: 'orchestrator-1',
    }, createTodoRunSessionState())
    const expected = {
      error: 'project_path_required', reason: 'path_required',
      message: 'Register this project path on your daemon before spawning.',
      remedy: 'Open Project Settings → My machines & folders, choose this machine, and select the project folder.',
    }
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () => Response.json(expected, { status: 409 })
    try {
      const result = await handlers.get('bridge_spawn_worker')!({ agentKey: 'claude', daemonId: 'daemon-1' })
      assert.equal(result.isError, true)
      assert.deepEqual(JSON.parse(result.content[0]!.text), expected)
      assert.match(description, /201 means the spawn was forwarded, not that the agent is ready/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('describes the rule-derived worker capacity instead of a fixed four-worker limit', () => {
    let description = ''
    registerOrchestrationTools({
      registerTool() {},
      tool(name: string, ...args: unknown[]) {
        if (name === 'bridge_spawn_worker') description = String(args[0])
      },
    } as never, {
      serverUrl: 'http://bridge.test', token: 'test', projectId: 'project-1', workspaceId: 'workspace-1', agentId: 'orchestrator-1',
    }, createTodoRunSessionState())

    assert.match(description, /machine's active-panel capacity minus 2/i)
    assert.match(description, /builtin\.orchestrator_worker_capacity/)
    assert.doesNotMatch(description, /already has 4 active or starting workers/i)
  })

  it('sends a Pi spawn with its effort, and any other spawn as before', async () => {
    const handlers = new Map<string, Handler>()
    let description = ''
    registerOrchestrationTools({
      registerTool() {},
      tool(name: string, ...args: unknown[]) {
        handlers.set(name, args.at(-1) as Handler)
        if (name === 'bridge_spawn_worker') description = String(args[0])
      },
    } as never, {
      serverUrl: 'http://bridge.test', token: 'test', projectId: 'project-1', workspaceId: 'workspace-1', agentId: 'orchestrator-1',
    }, createTodoRunSessionState())
    const bodies: unknown[] = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      return Response.json({ ok: true }, { status: 201 })
    }
    try {
      await handlers.get('bridge_spawn_worker')!({ agentKey: 'pi', role: 'reviewer', model: 'openai/gpt-fixture', effort: 'high' })
      await handlers.get('bridge_spawn_worker')!({ agentKey: 'claude', role: 'developer' })
    } finally {
      globalThis.fetch = originalFetch
    }
    assert.deepEqual(bodies, [
      { agentKey: 'pi', role: 'reviewer', model: 'openai/gpt-fixture', piEffort: 'high' },
      { agentKey: 'claude', role: 'developer' },
    ])
    assert.match(description, /planner, reviewer, developer, executor/)
    assert.match(description, /exact model "provider\/model" from bridge_list_pi_models/)
  })
})
