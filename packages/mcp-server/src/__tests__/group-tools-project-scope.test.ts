import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { registerWorkspaceTools } from '../tools/workspace.js'

// A workspace-scoped panel carries projectId 'workspace', which is truthy. The
// group tools used to guard on `!ctx.projectId`, so they let it through and
// called /projects/workspace/..., which the server answers with a 404 because
// no project has that id. They must refuse before any request is made.
type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>

const CALLS: Array<[string, Record<string, unknown>]> = [
  ['bridge_create_group', { name: 'team' }],
  ['bridge_update_group', { groupId: 'g1', name: 'renamed' }],
  ['bridge_assign_agent_to_group', { agentId: 'a1', groupId: 'g1' }],
  ['bridge_delete_group', { groupId: 'g1' }],
]

function handlersFor(projectId: string) {
  const handlers = new Map<string, Handler>()
  const fake = { tool(name: string, ...args: unknown[]) { handlers.set(name, args.at(-1) as Handler) } }
  registerWorkspaceTools(fake as never, { serverUrl: 'http://bridge.test', token: 'test', workspaceId: 'ws-1', projectId, agentId: 'orch-1' })
  return handlers
}

async function withFetch<T>(fn: (urls: string[]) => Promise<T>): Promise<T> {
  const old = globalThis.fetch
  const urls: string[] = []
  globalThis.fetch = async url => { urls.push(String(url)); return Response.json({ ok: true }) }
  try { return await fn(urls) } finally { globalThis.fetch = old }
}

describe('group tools project scope', () => {
  for (const projectId of ['workspace', '']) {
    it(`refuses projectId ${JSON.stringify(projectId)} without calling the server`, async () => {
      const handlers = handlersFor(projectId)
      await withFetch(async urls => {
        for (const [name, args] of CALLS) {
          const result = await handlers.get(name)!(args)
          assert.equal(result.isError, true, `${name} should fail`)
          assert.match(result.content[0]!.text, /Project-scoped context required/, name)
        }
        assert.deepEqual(urls, [])
      })
    })
  }

  it('routes a real project id to its project group endpoints', async () => {
    const handlers = handlersFor('proj-1')
    await withFetch(async urls => {
      for (const [name, args] of CALLS) {
        const result = await handlers.get(name)!(args)
        assert.equal(result.isError, undefined, name)
      }
      assert.deepEqual(urls, [
        'http://bridge.test/api/workspaces/ws-1/projects/proj-1/groups',
        'http://bridge.test/api/workspaces/ws-1/projects/proj-1/groups/g1',
        'http://bridge.test/api/workspaces/ws-1/projects/proj-1/agents/a1/group',
        'http://bridge.test/api/workspaces/ws-1/projects/proj-1/groups/g1',
      ])
    })
  })
})
