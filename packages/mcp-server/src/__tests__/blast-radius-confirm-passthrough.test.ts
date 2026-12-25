import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createTodoRunSessionState } from '../todo-run-session.js'
import { registerOrchestrationTools } from '../tools/orchestration.js'
import { registerGroupSchemaTools } from '../tools/group-schemas.js'
import { registerMessagingTools } from '../tools/messaging.js'
import { registerWorkspaceTools } from '../tools/workspace.js'

// builtin.shell_human_authority: an agent can never authorize its own
// destructive shell command. The tools used to TEACH the opposite ("resend the
// SAME call with confirmBlastRadius: true"); they must now neither offer the
// flag nor forward it, and must send the agent to its user instead.

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>
interface Registered { description: string; schema: Record<string, unknown>; handler: Handler }

const CTX = { serverUrl: 'http://bridge.test', token: 'test', projectId: 'project-1', workspaceId: 'workspace-1', agentId: 'orchestrator-1' }
const SHELL_TOOLS = ['bridge_send_input', 'bridge_spawn_worker', 'bridge_send_message', 'bridge_dispatch_to_group', 'bridge_apply_group_schema']

function registry(): Map<string, Registered> {
  const tools = new Map<string, Registered>()
  const server = {
    registerTool() {},
    tool(name: string, ...args: unknown[]) {
      tools.set(name, { description: String(args[0]), schema: (args.length > 2 ? args[1] : {}) as Record<string, unknown>, handler: args.at(-1) as Handler })
    },
  }
  registerOrchestrationTools(server as never, CTX as never, createTodoRunSessionState())
  registerGroupSchemaTools(server as never, CTX as never)
  registerMessagingTools(server as never, CTX as never)
  registerWorkspaceTools(server as never, CTX as never)
  return tools
}

async function sentBodyFor(call: () => Promise<unknown>): Promise<Record<string, unknown>> {
  const originalFetch = globalThis.fetch
  let sent: Record<string, unknown> = {}
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(String(init?.body)) as Record<string, unknown>
    return Response.json({ ok: true, created: [], partialFailures: [] }, { status: 200 })
  }
  try {
    await call()
  } finally {
    globalThis.fetch = originalFetch
  }
  return sent
}

describe('shell tools carry no agent-side destructive-command confirmation', () => {
  it('no tool offers a confirmBlastRadius parameter', () => {
    const tools = registry()
    for (const name of SHELL_TOOLS) {
      const tool = tools.get(name)
      assert.ok(tool, `${name} is registered`)
      assert.equal('confirmBlastRadius' in tool.schema, false, `${name} must not offer confirmBlastRadius`)
    }
  })

  it('no tool description tells the agent to confirm, and each sends it to its user', () => {
    const tools = registry()
    for (const name of SHELL_TOOLS) {
      const description = tools.get(name)!.description
      assert.doesNotMatch(description, /resend the SAME call with confirmBlastRadius/i, name)
      assert.doesNotMatch(description, /Set confirmBlastRadius: true/i, name)
      assert.match(description, /blast_radius_human_confirmation_required|No flag an agent sends can/, name)
    }
  })

  it('a confirmBlastRadius an agent passes anyway is never forwarded', async () => {
    const tools = registry()
    const cases: Array<[string, Record<string, unknown>]> = [
      ['bridge_send_input', { agentId: 'shell-1', text: 'rm -rf /tmp/x', confirmBlastRadius: true }],
      ['bridge_spawn_worker', { agentKey: 'sh', role: 'runner', cmd: 'rm -rf /tmp/x', confirmBlastRadius: true }],
      ['bridge_send_message', { content: 'rm -rf /tmp/x', toAgentId: 'shell-1', confirmBlastRadius: true }],
      ['bridge_dispatch_to_group', { groupId: 'g1', text: 'rm -rf /tmp/x', confirmBlastRadius: true }],
      ['bridge_apply_group_schema', { schemaId: 'schema-1', projectId: 'project-1', confirmBlastRadius: true }],
    ]
    for (const [name, args] of cases) {
      const body = await sentBodyFor(() => tools.get(name)!.handler(args))
      assert.equal('confirmBlastRadius' in body, false, `${name} forwarded confirmBlastRadius`)
    }
  })

  it('surfaces the human-confirmation refusal from the server unchanged', async () => {
    const tools = registry()
    const originalFetch = globalThis.fetch
    const expected = {
      ok: false,
      error: 'blast_radius_human_confirmation_required',
      message: 'Potential destructive command detected: "rm -rf". An agent cannot authorize a destructive shell command and confirmBlastRadius from an agent is ignored. Ask the user to run it themselves in that panel\'s terminal.',
    }
    globalThis.fetch = async () => Response.json(expected, { status: 400 })
    try {
      const result = await tools.get('bridge_send_input')!.handler({ agentId: 'shell-1', text: 'rm -rf /tmp/x' })
      assert.equal(result.isError, true)
      assert.deepEqual(JSON.parse(result.content[0]!.text), expected)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('surfaces a per-slot refusal of a schema apply unchanged', async () => {
    const tools = registry()
    const originalFetch = globalThis.fetch
    const expected = {
      created: [{ groupId: 'g1', groupName: 'Team A', agentIds: [] }],
      partialFailures: [{ groupName: 'Team A', slotAgentKey: 'sh', error: 'blast_radius_human_confirmation_required: Potential destructive command detected: "rm -rf"' }],
    }
    globalThis.fetch = async () => Response.json(expected, { status: 207 })
    try {
      const result = await tools.get('bridge_apply_group_schema')!.handler({ schemaId: 'schema-1', projectId: 'project-1' })
      assert.deepEqual(JSON.parse(result.content[0]!.text), expected)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
