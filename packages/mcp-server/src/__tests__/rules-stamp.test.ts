import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { formatRulesStamp, parseRulesStamp, type RulesStamp } from '@jerico/shared'
import { request, resolveSessionContext, type BridgeContext } from '../api.js'
import { latestRulesStamp, stampToolResults } from '../rules-stamp.js'
import { createTodoRunSessionState, noteTodoRunWorkflowPulled, todoRunWorkflowWarning, TODO_RUN_WORKFLOW_WARNING } from '../todo-run-session.js'

// The server stamps every response to a panel caller with x-jerico-rules. The
// MCP keeps the latest one per session, exposes it in the session context and
// on every tool result, and uses its context epoch to notice that a compaction
// may have dropped the managed-run workflow it pulled earlier.

const stamp = (epoch: number, state: RulesStamp['state'] = 'fresh'): RulesStamp =>
  ({ pack: 'builtin/1', digest: '0123456789ab', epoch, deliveredEpoch: epoch, state })

function context(): BridgeContext {
  return { serverUrl: 'http://bridge.test', token: 't', workspaceId: 'workspace-1', projectId: 'workspace', agentId: 'orch-1' }
}

async function withServerStamp<T>(value: RulesStamp | null, body: unknown, run: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => Response.json(body, {
    status: 200,
    headers: value ? { 'x-jerico-rules': formatRulesStamp(value) } : {},
  })
  try {
    return await run()
  } finally {
    globalThis.fetch = originalFetch
  }
}

describe('rules stamp', () => {
  it('round-trips through the header format and rejects malformed values', () => {
    assert.deepEqual(parseRulesStamp(formatRulesStamp(stamp(3, 'stale'))), stamp(3, 'stale'))
    for (const bad of ['', 'pack=builtin/1', 'pack=a;digest=XYZ;epoch=1;delivered=1;state=fresh', 'pack=a;digest=0123456789ab;epoch=-1;delivered=0;state=fresh', 'pack=a;digest=0123456789ab;epoch=1;delivered=1;state=sleepy']) {
      assert.equal(parseRulesStamp(bad), null, bad)
    }
  })

  it('is captured from any server response and shown in the session context', async () => {
    const ctx = context()
    await withServerStamp(stamp(2), { ok: true }, () => request(ctx, 'GET', 'http://bridge.test/api/workspaces/workspace-1'))
    assert.deepEqual(latestRulesStamp(ctx), stamp(2))
    const session = await withServerStamp(stamp(4), { access: { workspaceRole: 'owner', eventAccess: 'write', capabilities: {}, capabilitiesVersion: 1 } }, () => resolveSessionContext(ctx))
    assert.deepEqual(session.rules, stamp(4))
  })

  for (const method of ['tool', 'registerTool'] as const) {
    it(`stamps results registered with ${method} and preserves the callback contract`, async () => {
      const ctx = context()
      let handler: ((...args: unknown[]) => Promise<unknown>) | undefined
      let config: unknown[] = []
      const register = function (this: unknown, ...args: unknown[]) {
        assert.equal(this, server)
        config = args.slice(0, -1)
        handler = args.at(-1) as typeof handler
        return 'registration'
      }
      const server = { tool: register, registerTool: register }
      stampToolResults(server, ctx)
      const options = method === 'tool' ? ['desc', {}] : [{ description: 'desc', inputSchema: {} }]
      const input = { value: 1 }
      const extra = { requestId: 'fixture' }
      const result = { content: [{ type: 'text', text: '{}' }], _meta: { fixture: true }, isError: true }
      const handlerFailure = new Error('fixture error')
      assert.equal(server[method]('bridge_example', ...options, async (args: unknown, context: unknown) => {
        assert.equal(context, extra)
        if (args !== input) throw handlerFailure
        return result
      }), 'registration')
      assert.deepEqual(config, ['bridge_example', ...options])
      assert.equal(await handler!(input, extra), result)
      await withServerStamp(stamp(5), { ok: true }, () => request(ctx, 'GET', 'http://bridge.test/x'))
      assert.deepEqual(await handler!(input, extra), { ...result, _meta: { fixture: true, 'jerico/rules': stamp(5) } })
      await assert.rejects(handler!({}, extra), error => error === handlerFailure)
    })
  }

  it('a later context epoch resets the pulled todo/run workflow, so the agent is told to pull it again', async () => {
    const ctx = context()
    const state = createTodoRunSessionState()
    await withServerStamp(stamp(1), { ok: true }, () => request(ctx, 'GET', 'http://bridge.test/x'))
    noteTodoRunWorkflowPulled(state, ctx)
    assert.equal(todoRunWorkflowWarning(state, ctx, 'bridge_add_todo'), undefined)
    await withServerStamp(stamp(1), { ok: true }, () => request(ctx, 'GET', 'http://bridge.test/x'))
    assert.equal(todoRunWorkflowWarning(state, ctx, 'bridge_add_todo'), undefined)
    await withServerStamp(stamp(2), { ok: true }, () => request(ctx, 'GET', 'http://bridge.test/x'))
    assert.equal(todoRunWorkflowWarning(state, ctx, 'bridge_assign_task'), TODO_RUN_WORKFLOW_WARNING)
    assert.equal(state.workflowPulled, false)
  })

  it('C7: an epoch that goes backwards (the server forgot the panel) also resets the pulled workflow', async () => {
    const ctx = context()
    const state = createTodoRunSessionState()
    await withServerStamp(stamp(8), { ok: true }, () => request(ctx, 'GET', 'http://bridge.test/x'))
    noteTodoRunWorkflowPulled(state, ctx)
    // Server restart: delivery state is volatile, epochs start over.
    await withServerStamp(stamp(1), { ok: true }, () => request(ctx, 'GET', 'http://bridge.test/x'))
    assert.equal(todoRunWorkflowWarning(state, ctx, 'bridge_add_todo'), TODO_RUN_WORKFLOW_WARNING)
    assert.equal(state.workflowPulled, false)
  })

  it('C7: a new server incarnation resets the pulled workflow even at the same epoch', async () => {
    const ctx = context()
    const state = createTodoRunSessionState()
    await withServerStamp({ ...stamp(2), incarnation: 'aaaaaaaa' }, { ok: true }, () => request(ctx, 'GET', 'http://bridge.test/x'))
    noteTodoRunWorkflowPulled(state, ctx)
    await withServerStamp({ ...stamp(2), incarnation: 'aaaaaaaa' }, { ok: true }, () => request(ctx, 'GET', 'http://bridge.test/x'))
    assert.equal(todoRunWorkflowWarning(state, ctx, 'bridge_add_todo'), undefined)
    await withServerStamp({ ...stamp(2), incarnation: 'bbbbbbbb' }, { ok: true }, () => request(ctx, 'GET', 'http://bridge.test/x'))
    assert.equal(todoRunWorkflowWarning(state, ctx, 'bridge_add_todo'), TODO_RUN_WORKFLOW_WARNING)
  })

  it('the stamp carries the server incarnation through the header, and parses without one (an older server)', () => {
    const withInc = { ...stamp(3), incarnation: '0123abcd' }
    assert.deepEqual(parseRulesStamp(formatRulesStamp(withInc)), withInc)
    assert.deepEqual(parseRulesStamp('pack=builtin/1;digest=0123456789ab;epoch=3;delivered=3;state=fresh'), stamp(3))
    assert.equal(parseRulesStamp('pack=builtin/1;digest=0123456789ab;epoch=3;delivered=3;state=fresh;inc=NOT-HEX'), null)
  })
})
