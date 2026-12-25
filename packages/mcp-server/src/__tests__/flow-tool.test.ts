import { flowCases } from './flow-contract-fixtures.js'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { FlowSchema, runFlow, redactFlowResponse, registerFlowTools, flowRequest } from '../tools/flow.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { BridgeContext } from '../api.js'

const ctx: BridgeContext = { serverUrl: 'http://bridge.test', token: 'credential', workspaceId: 'w', projectId: 'p', agentId: 'orch' }

describe('bridge_flow contract', () => {
  it('has closed per-operation schemas', async () => {
    for (const op of ['trigger.create','trigger.patch','trigger.enable','trigger.disable','trigger.rotate_secret','trigger.delete','subscription.create','subscription.patch','subscription.enable','subscription.disable','subscription.delete','replacement.create','pr_policy.put','digest.policy','digest.agent_mark','quorum.confirm','allowance.create','clash_schedule.create','guardrail.set','quota_gate.set','night_lead.set','schedule.operator_release','machine.attach','machine.detach','pipeline_policy.put','pipeline_policy.arm','pipeline_run.start','pipeline_run.attest_live','pipeline_run.cancel']) {
      assert.equal(FlowSchema.safeParse({ action: 'apply', request: { op } }).success, false, op)
    }
    assert.equal(FlowSchema.safeParse({ action: 'apply', request: { op: 'machine.detach', daemonId: 'd', method: 'POST' } }).success, false)
    const old = globalThis.fetch
    globalThis.fetch = async () => { throw new Error('unexpected_http') }
    try {
      await assert.rejects(() => runFlow(ctx, FlowSchema.parse({ action: 'apply', request: { op: 'trigger.create', scheduleId: 's', source: 'generic_webhook', config: { repo: 'a/b' } } })), /invalid_trigger_config/)
      await assert.rejects(() => runFlow(ctx, FlowSchema.parse({ action: 'apply', request: { op: 'guardrail.set', scheduleId: 's', expectedVersion: 1, guardrailMode: 'custom' } })), /guardrail_text_required/)
    } finally { globalThis.fetch = old }
    assert.equal(FlowSchema.safeParse({ action: 'apply', request: { op: 'control.arm', state: 'armed' } }).success, false)
    assert.equal(FlowSchema.safeParse({ action: 'stop_all', extra: true }).success, false)
  })

  it('refuses oversized live failure evidence and control characters in attestations', () => {
    const criteria = Array.from({ length: 10 }, (_, index) => `Criterion ${index}`)
    for (const [titles, evidence] of [[criteria, '"'.repeat(1000)], [criteria, 'wrong\n'.repeat(166) + 'oops'], [['Works'], 'wrong\u0001'], [['Works\u007f'], 'wrong']] as const) {
      const result = FlowSchema.safeParse({ action: 'apply', request: { op: 'pipeline_run.attest_live', runId: 'run',
        fence: 1, head: 'b'.repeat(40), criteria: titles, isolated: true, outcome: 'candidate_failed',
        failures: titles.map(criterion => ({ criterion, evidence })) } })
      assert.equal(result.success, false)
      if (!result.success) assert.match(result.error.message, /live_evidence_invalid/)
    }
  })

  for (const field of ['criterion', 'evidence'] as const) {
    it(`refuses U+2028 in live failure ${field}`, () => {
      const failure = { criterion: 'Works', evidence: 'Wrong output' }
      failure[field] += '\u2028suffix'
      const result = FlowSchema.safeParse({ action: 'apply', request: { op: 'pipeline_run.attest_live', runId: 'run',
        fence: 1, head: 'b'.repeat(40), criteria: [failure.criterion], isolated: true, outcome: 'candidate_failed',
        failures: [failure] } })
      assert.equal(result.success, false)
      if (!result.success) assert.match(result.error.message, /live_evidence_invalid/)
    })
  }

  it('validates and sends an arm request', async () => {
    assert.equal(FlowSchema.safeParse({action:'request_arm',scope:'workspace',reason:'hello\nworld'}).success,false)
    assert.equal(FlowSchema.safeParse({action:'request_arm',scope:'invalid',reason:'hello'}).success,false)
    assert.equal(FlowSchema.safeParse({action:'request_arm',scope:'project',reason:'😀'.repeat(280)}).success,true)
    assert.equal(FlowSchema.safeParse({action:'request_arm',scope:'project',reason:'😀'.repeat(281)}).success,false)
    const old=globalThis.fetch
    let seen: {url:string; method:string; body:unknown} | undefined
    globalThis.fetch=async (url,init)=>{ seen={url:String(url),method:init?.method ?? 'GET',body:JSON.parse(String(init?.body))}; return Response.json({ok:true}) }
    try { await runFlow(ctx,FlowSchema.parse({action:'request_arm',scope:'workspace',reason:'Need access'})); assert.deepEqual(seen,{url:'http://bridge.test/api/workspaces/w/projects/p/flow-control/arm-requests',method:'POST',body:{scope:'workspace',reason:'Need access'}}) } finally { globalThis.fetch=old }
  })

  it('registers one tool and refuses malformed calls before HTTP', async () => {
    const server = new McpServer({ name: 'test', version: '1' })
    const client = new Client({ name: 'test', version: '1' })
    registerFlowTools(server, ctx)
    const [ct, st] = InMemoryTransport.createLinkedPair()
    await Promise.all([client.connect(ct), server.connect(st)])
    try {
      const tool = (await client.listTools()).tools.find(tool => tool.name === 'bridge_flow')
      assert.ok(tool)
      assert.match(JSON.stringify(tool.inputSchema), /trigger.create/)
      assert.match(JSON.stringify(tool.inputSchema), /stop_all/)
      // What one replacement carries, what it does not, and who moves a whole machine.
      for (const text of [/one duty/, /subscriptions.*group run/, /Webhook triggers, posture, quota consent and pull request grants are not/, /for the workspace owner only, in the browser/, /view\.machineMove/, /machine_replacement_in_progress/]) assert.match(JSON.stringify(tool.inputSchema), text)
      const result = await client.callTool({ name: 'bridge_flow', arguments: { action: 'apply', request: { op: 'control.arm', state: 'armed' } } })
      assert.equal(result.isError, true)
    } finally { await client.close(); await server.close() }
  })

  it('maps every typed operation to its fixed route and verb', () => {
    const cases = flowCases
    for (const [op, fields, method, path, body] of cases) {
      const input = FlowSchema.parse({ action: 'apply', request: { op, ...fields } })
      if (input.action !== 'apply') throw new Error('unexpected action')
      const mapped = flowRequest(input.request, 'p')
      assert.equal(mapped.method, method, op)
      assert.equal(mapped.path, path, op)
      if (body !== undefined) assert.deepEqual(mapped.body, body, op)
      assert.equal(mapped.expectedVersion, fields.expectedVersion, op)
    }
    assert.equal(cases.length, 29)
  })

  it('maps web-client bodies and quoted revisions', async () => {
    const calls: Array<{ url: string; method: string; body: unknown; match: string | null }> = []
    const old = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null, match: new Headers(init?.headers).get('If-Match') })
      return Response.json({ ok: true })
    }
    try {
      await runFlow(ctx, FlowSchema.parse({ action: 'apply', request: { op: 'trigger.patch', scheduleId: 's', triggerId: 't', expectedVersion: 4, config: { authMode: 'hmac', label: 'CI' }, cooldownSeconds: 60 } }))
      await runFlow(ctx, FlowSchema.parse({ action: 'apply', request: { op: 'replacement.create', scheduleId: 's', daemonId: 'd', expectedVersion: 5 } }))
      await runFlow(ctx, FlowSchema.parse({ action: 'apply', request: { op: 'digest.policy', enabled: true, timezone: 'UTC', expectedGeneration: null } }))
      assert.deepEqual(calls[0], { url: 'http://bridge.test/api/workspaces/w/persona-schedules/s/triggers/t', method: 'PATCH', body: { config: { authMode: 'hmac', label: 'CI' }, cooldownSeconds: 60 }, match: '"4"' })
      assert.deepEqual(calls[1], { url: 'http://bridge.test/api/workspaces/w/persona-schedules/s/replacement', method: 'POST', body: { daemonId: 'd' }, match: '"5"' })
      assert.deepEqual(calls[2], { url: 'http://bridge.test/api/workspaces/w/projects/p/morning-digest/policy', method: 'PUT', body: { enabled: true, timezone: 'UTC', expectedGeneration: null }, match: null })
    } finally { globalThis.fetch = old }
  })

  it('inspects the view and control state, stops all, and reads audit', async () => {
    const health = { status: 'attention', machines: [] }
    const seen: Array<{ method: string; url: string }> = []
    const old = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      seen.push({ method: init?.method ?? 'GET', url: String(url) })
      return Response.json({ ok: true, ...(String(url).includes('/flow-view?') ? { health } : {}), ...(String(url).endsWith('/w/flow-control') ? { state: 'off' } : String(url).endsWith('/p/flow-control') ? { state: 'armed' } : {}), secret: 'hidden' })
    }
    try {
      assert.deepEqual(await runFlow(ctx, FlowSchema.parse({ action: 'inspect', timezone: 'Europe/Istanbul' })), { view: { ok: true }, health, control: { ok: true, state: 'armed' }, workspaceControl: { ok: true, state: 'off' } })
      assert.deepEqual(await runFlow(ctx, FlowSchema.parse({ action: 'stop_all' })), { project: { ok: true }, workspace: { ok: true } })
      assert.deepEqual(await runFlow(ctx, FlowSchema.parse({ action: 'audit', cursor: 'a+b' })), { project: { ok: true }, workspace: { ok: true } })
      assert.deepEqual(seen, [
        { method: 'GET', url: 'http://bridge.test/api/workspaces/w/projects/p/flow-view?timezone=Europe%2FIstanbul' },
        { method: 'GET', url: 'http://bridge.test/api/workspaces/w/projects/p/flow-control' },
        { method: 'GET', url: 'http://bridge.test/api/workspaces/w/flow-control' },
        { method: 'POST', url: 'http://bridge.test/api/workspaces/w/projects/p/flow-control/stop' },
        { method: 'POST', url: 'http://bridge.test/api/workspaces/w/flow-control/stop' },
        { method: 'GET', url: 'http://bridge.test/api/workspaces/w/projects/p/flow-control/actions?cursor=a%2Bb' },
        { method: 'GET', url: 'http://bridge.test/api/workspaces/w/flow-control/actions' },
      ])
    } finally { globalThis.fetch = old }
  })

  it('passes an unfinished machine move through inspect unchanged', async () => {
    const machineMove = { moveId: 'ffa69bb9-275f-4439-a9df-702c93278398', phase: 'fenced', fromMachineId: 'a'.repeat(64), toMachineId: 'b'.repeat(64), pausedDuties: 2 }
    const old = globalThis.fetch
    globalThis.fetch = async url => Response.json(String(url).includes('/flow-view?') ? { version: 2, machineMove } : { state: 'off' })
    try {
      assert.deepEqual(await runFlow(ctx, FlowSchema.parse({ action: 'inspect', timezone: 'UTC' })), { view: { version: 2, machineMove }, control: { state: 'off' }, workspaceControl: { state: 'off' } })
    } finally { globalThis.fetch = old }
  })

  it('retains project inspection when workspace control fails', async () => {
    const old = globalThis.fetch
    globalThis.fetch = async url => String(url).endsWith('/w/flow-control')
      ? Response.json({error:'unavailable',secret:'hidden'}, {status:503})
      : Response.json(String(url).includes('/flow-view') ? {view:'ok'} : {state:'armed'})
    try {
      assert.deepEqual(await runFlow(ctx, FlowSchema.parse({action:'inspect',timezone:'UTC'})), {view:{view:'ok'},control:{state:'armed'},workspaceControlError:{status:503,body:{error:'unavailable'}}})
    } finally { globalThis.fetch = old }
  })

  it('strips nested secrets and token-bearing URLs from success and refusal', async () => {
    const old = globalThis.fetch
    globalThis.fetch = async () => Response.json({ error: 'browser_confirmation_required', fullControl: 'not_armed', secret: 'plain', detail: { accessToken: 'plain2', url: 'https://example.test/hook?token=plain3' } }, { status: 403 })
    try {
      await assert.rejects(() => runFlow(ctx, FlowSchema.parse({ action: 'apply', request: { op: 'trigger.rotate_secret', scheduleId: 's', triggerId: 't', expectedVersion: 1 } })), error => {
        const body = (error as { body: unknown }).body
        assert.deepEqual(body, { error: 'browser_confirmation_required', fullControl: 'not_armed', detail: { url: '[redacted]' } })
        return true
      })
      assert.deepEqual(redactFlowResponse({ secret: 'x', nested: [{ refresh_token: 'y', url: 'https://a.test/?key=z' }] }), { nested: [{ url: '[redacted]' }] })
    } finally { globalThis.fetch = old }
  })

  it('attempts both stops even when the project Stop fails', async () => {
    const seen: string[] = []
    const old = globalThis.fetch
    globalThis.fetch = async url => {
      seen.push(String(url))
      return String(url).includes('/projects/') ? Response.json({ error:'unavailable' }, { status:503 }) : Response.json({ok:true})
    }
    try {
      await assert.rejects(() => runFlow(ctx, FlowSchema.parse({ action:'stop_all' })))
      assert.equal(seen.length, 2)
      assert.ok(seen.some(url => url.endsWith('/w/flow-control/stop')))
    } finally { globalThis.fetch = old }
  })

  it('paginates workspace machine audit independently of project audit', async () => {
    const seen: string[] = []
    const old = globalThis.fetch
    globalThis.fetch = async url => { seen.push(String(url)); return Response.json({ actions:[], nextCursor:null }) }
    try {
      await runFlow(ctx, FlowSchema.parse({ action:'audit', workspaceCursor:'next+page' }))
      assert.ok(seen.includes('http://bridge.test/api/workspaces/w/flow-control/actions?cursor=next%2Bpage'))
    } finally { globalThis.fetch = old }
  })
})
