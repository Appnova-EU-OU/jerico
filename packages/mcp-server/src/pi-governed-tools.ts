/**
 * The Bridge tools of a governed Pi panel: exactly the list of its profile. The
 * adapter compares the same list and refuses to start on any difference. The
 * server decides about every call again, by the signed profile.
 */
import { piToolsForProfile } from '@jerico/shared'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { BridgeContext } from './api.js'
import { createTodoRunSessionState } from './todo-run-session.js'
import { registerGroupSchemaTools } from './tools/group-schemas.js'
import { registerMessagingTools } from './tools/messaging.js'
import { registerOrchestrationTools } from './tools/orchestration.js'
import { registerWorkspaceTools } from './tools/workspace.js'

type Register = (name: string, ...rest: unknown[]) => unknown

export function selectPiProfileTools(server: Pick<McpServer, 'tool' | 'registerTool'>, ctx: BridgeContext): void {
  if (!ctx.piGoverned) throw new Error('pi_governed_context_required')
  const expected = piToolsForProfile(ctx.piGoverned.profile)
  const registered = new Set<string>()
  const only = (register: Register): Register => (name, ...rest) => {
    if (!expected.includes(name)) return undefined
    registered.add(name)
    return register(name, ...rest)
  }
  const filtered = {
    tool: only(server.tool.bind(server) as Register),
    registerTool: only(server.registerTool.bind(server) as Register),
  } as unknown as McpServer
  registerOrchestrationTools(filtered, ctx, createTodoRunSessionState())
  registerMessagingTools(filtered, ctx)
  registerWorkspaceTools(filtered, ctx)
  registerGroupSchemaTools(filtered, ctx)
  const missing = expected.filter(name => !registered.has(name))
  if (missing.length > 0) throw new Error(`pi_governed_tools_missing: ${missing.join(', ')}`)
}
