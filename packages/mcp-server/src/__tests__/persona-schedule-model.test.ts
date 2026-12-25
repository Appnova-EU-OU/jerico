import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { PersonaScheduleSchema } from '../tools/persona-schedules.js'
import { createPersonaSchedule, deletePersonaSchedule, updatePersonaSchedule } from '../api.js'
import { buildBootstrapPrompt } from '@jerico/shared'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { registerPersonaScheduleTools } from '../tools/persona-schedules.js'
import { registerRolePromptTools } from '../tools/role-prompts.js'
import { registerOrchestrationTools } from '../tools/orchestration.js'
import { createTodoRunSessionState } from '../todo-run-session.js'

const ctx = { serverUrl: 'http://localhost:3000', token: 'test-token', workspaceId: 'ws-test', projectId: 'proj-test' }

describe('bridge_persona_schedule model pin', () => {
  it('forwards discard only on an explicit delete request', async () => {
    const calls: RequestInit[] = []
    const previous = globalThis.fetch
    globalThis.fetch = async (_input, init) => { calls.push(init ?? {}); return Response.json({ ok: true }) }
    try {
      await deletePersonaSchedule(ctx, 's')
      await deletePersonaSchedule(ctx, 's', true)
      assert.equal(calls[0]!.body, undefined)
      assert.deepEqual(JSON.parse(String(calls[1]!.body)), { discardUnread: true })
    } finally { globalThis.fetch = previous }
  })
  it('real bootstrap and SDK role/tool seam preserves server-authorized discovery for custom prompts', async () => {
    assert.match(buildBootstrapPrompt('orchestrator'), /bridge_get_role_prompt/)
    const previous = globalThis.fetch
    let mode: 'available' | 'no_subscriber' | 'candidate' | 'hook_candidate' | 'hook_issued' | 'hook_unavailable' | 'disabled' | 'worker' | 'network' | 'malformed' | 'project_error' | 'workspace_error' | 'workspace_forbidden' | 'project_forbidden' | 'count_forbidden' | 'worker_project_error' | 'worker_workspace_error' | 'identity_unavailable' = 'available'
    const calls: Array<{ url: string; method: string }> = []
    const deleteBodies: unknown[] = []
    globalThis.fetch = async (input, init) => {
      const url = String(input); const method = init?.method ?? 'GET'
      calls.push({ url, method })
      if (url.endsWith('/persona-schedules/s') && method === 'DELETE') { deleteBodies.push(init?.body ? JSON.parse(String(init.body)) : null); return Response.json({ ok: true }) }
      if (url.includes('/prompts/')) return Response.json({ role: 'orchestrator', content: 'CUSTOM MANUAL', source: 'workspace', dutyInboxAccess: mode === 'identity_unavailable' ? 'unavailable' : mode === 'worker' || mode === 'worker_project_error' || mode === 'worker_workspace_error' ? 'not_orchestrator' : 'orchestrator' })
      if (url.endsWith('/duty-inbox/count')) {
        if (mode === 'network') throw new TypeError('network failed')
        if (mode === 'malformed') return Response.json({ bad: true })
        if (mode === 'worker') return Response.json({ error: 'orchestrator_panel_required' }, { status: 403 })
        if (mode === 'count_forbidden') return Response.json({ error: 'forbidden' }, { status: 403 })
        if (mode === 'disabled') return Response.json({ error: 'duty_handoff_disabled', status: 'disabled', authorizedOrchestrator: true }, { status: 503 })
        return Response.json({ version: 1, unreadCount: 1, pendingPublicationCount: 0, liveDelivery: mode === 'no_subscriber' ? 'no_subscriber' : mode === 'candidate' ? 'stream_candidate' : mode === 'hook_candidate' || mode === 'hook_issued' || mode === 'hook_unavailable' ? mode : 'unsupported' })
      }
      if (url.endsWith('/duty-inbox?state=unread')) return Response.json({ version: 1, items: [{ runId: 'r1' }], hasMore: false })
      if (url.endsWith('/projects/proj-test')) return mode === 'project_error' || mode === 'worker_project_error' || mode === 'project_forbidden' ? Response.json({ error: 'unavailable' }, { status: mode === 'project_forbidden' ? 403 : 503 }) : Response.json({ name: 'Project', dutyInboxAccess: mode === 'identity_unavailable' ? 'unavailable' : mode === 'worker' || mode === 'worker_workspace_error' ? 'not_orchestrator' : 'orchestrator' })
      if (url.endsWith('/api/workspaces/ws-test')) return mode === 'workspace_error' || mode === 'worker_workspace_error' || mode === 'workspace_forbidden' ? Response.json({ error: 'unavailable' }, { status: mode === 'workspace_forbidden' ? 403 : 503 }) : Response.json({ access: { workspaceRole: 'owner', eventAccess: 'write', capabilities: {}, capabilitiesVersion: 1 } })
      return Response.json({ error: 'unexpected' }, { status: 404 })
    }
    const server = new McpServer({ name: 'test', version: '1' })
    const client = new Client({ name: 'test-client', version: '1' })
    const panel = { ...ctx, agentId: 'panel-1', spawnAttemptId: 'spawn-1' }
    registerRolePromptTools(server, panel)
    registerPersonaScheduleTools(server, panel)
    registerOrchestrationTools(server, panel, createTodoRunSessionState())
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    try {
      const described = (await client.listTools()).tools.find(tool => tool.name === 'bridge_get_role_prompt')!.description!
      assert.match(described, /once per context.*again only after context compaction, a rules_stale refusal or a role change/)
      assert.doesNotMatch(described, /first action after spawn/)
      const role = async () => {
        const result = await client.callTool({ name: 'bridge_get_role_prompt', arguments: { role: 'orchestrator' } })
        return JSON.parse((result.content as Array<{ text: string }>)[0]!.text).content as string
      }
      const available = await role()
      assert.match(available, /bridge_duty_inbox/); assert.match(available, /CUSTOM MANUAL/)
      assert.match(available, /Continue all pages/); assert.match(available, /restart unread/)
      mode = 'no_subscriber'; const noSubscriber = await role()
      assert.match(noSubscriber, /qualified stream is not currently available/); assert.match(noSubscriber, /startup and tool reads/)
      assert.doesNotMatch(noSubscriber, /events --follow|use.*Monitor/)
      mode = 'candidate'; assert.match(await role(), /qualified stream can receive hints/); assert.match(await role(), /not acknowledgement or proof of model receipt/)
      mode = 'hook_candidate'; assert.match(await role(), /hook waiter is a notification candidate/)
      mode = 'hook_issued'; assert.match(await role(), /model receipt is unconfirmed/)
      mode = 'hook_unavailable'; assert.match(await role(), /hook waiter is unavailable/)
      mode = 'available'
      const list = await client.callTool({ name: 'bridge_duty_inbox', arguments: { action: 'list', state: 'unread' } })
      assert.equal(list.isError, undefined)
      assert.equal(calls.some(call => call.url.endsWith('/ack')), false)
      await client.callTool({ name: 'bridge_persona_schedule', arguments: { action: 'delete', scheduleId: 's' } })
      await client.callTool({ name: 'bridge_persona_schedule', arguments: { action: 'delete', scheduleId: 's', discardUnread: true } })
      assert.deepEqual(deleteBodies, [null, { discardUnread: true }])
      mode = 'disabled'
      const disabled = await role()
      assert.match(disabled, /Status: disabled/); assert.match(disabled, /bridge_duty_inbox/)
      for (const failure of ['network', 'malformed', 'project_error'] as const) {
        mode = failure
        const unavailable = await role()
        assert.match(unavailable, /Status: unavailable/); assert.match(unavailable, /bridge_duty_inbox/)
        assert.match(unavailable, /CUSTOM MANUAL/)
      }
      mode = 'worker'
      assert.doesNotMatch(await role(), /bridge_duty_inbox/)
      mode = 'workspace_error'
      const workspaceUnavailable = await role()
      assert.match(workspaceUnavailable, /CUSTOM MANUAL/); assert.match(workspaceUnavailable, /bridge_duty_inbox/); assert.match(workspaceUnavailable, /ACTOR CAPABILITIES — unavailable/)
      const unknownAccess = await client.callTool({ name: 'bridge_get_session_context', arguments: {} })
      const context = JSON.parse((unknownAccess.content as Array<{ text: string }>)[0]!.text)
      assert.equal(context.accessStatus, 'unavailable'); assert.equal(context.eventAccess, 'unknown'); assert.equal(context.capabilitiesVersion, null)
      mode = 'project_error'
      const unavailableContext = await client.callTool({ name: 'bridge_get_session_context', arguments: {} })
      assert.equal(JSON.parse((unavailableContext.content as Array<{ text: string }>)[0]!.text).dutyInbox.status, 'unavailable')
      mode = 'worker_project_error'; assert.doesNotMatch(await role(), /bridge_duty_inbox/)
      mode = 'worker_workspace_error'; assert.doesNotMatch(await role(), /bridge_duty_inbox/)
      mode = 'identity_unavailable'; const pending = await role()
      assert.match(pending, /identity pending/); assert.match(pending, /Status: unavailable/); assert.match(pending, /bridge_duty_inbox/)
      assert.doesNotMatch(pending, /server-authorized project orchestrator/); assert.doesNotMatch(pending, /action=ack/)
      mode = 'workspace_forbidden'; const denied = await client.callTool({ name: 'bridge_get_role_prompt', arguments: { role: 'orchestrator' } }); assert.equal(denied.isError, true)
      for (const forbidden of ['project_forbidden', 'count_forbidden'] as const) { mode = forbidden; const result = await client.callTool({ name: 'bridge_get_role_prompt', arguments: { role: 'orchestrator' } }); assert.equal(result.isError, true) }
    } finally { globalThis.fetch = previous; await client.close(); await server.close() }
  })
  it('accepts a pin or explicit null and keeps omission distinct', () => {
    assert.equal(PersonaScheduleSchema.safeParse({ action: 'create', model: 'opus' }).success, true)
    assert.equal(PersonaScheduleSchema.safeParse({ action: 'update', model: null }).success, true)
    assert.equal(PersonaScheduleSchema.safeParse({ action: 'update' }).success, true)
  })

  it('forwards create pin and PATCH clear unchanged to REST', async () => {
    const bodies: Record<string, unknown>[] = []
    const prior = globalThis.fetch
    globalThis.fetch = (async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      return { ok: true, status: 200, json: async () => ({ schedule: { model: bodies.at(-1)?.model }, created: true }) } as Response
    }) as typeof fetch
    try {
      await createPersonaSchedule(ctx, { personaId: 'p', projectId: 'proj', daemonId: 'd', duty: 'inspect', kind: 'daily', atTime: '09:00', timezone: 'UTC', model: 'opus' })
      await updatePersonaSchedule(ctx, 's', { model: null })
      assert.equal(bodies[0]?.model, 'opus')
      assert.equal(bodies[1]?.model, null)
    } finally { globalThis.fetch = prior }
  })
})
