// P6/P7 night loop rides on existing tools (no new tool): night launch fields
// on bridge_spawn_worker / bridge_dispatch_brief / run_now, and the night-loop
// actions of bridge_duty_inbox. Shape-only forwarding; authority is server-side.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { registerPersonaScheduleTools } from '../tools/persona-schedules.js'
import { registerOrchestrationTools } from '../tools/orchestration.js'
import { createTodoRunSessionState } from '../todo-run-session.js'

const ctx = { serverUrl: 'http://localhost:3000', token: 'test-token', workspaceId: 'ws-test', projectId: 'proj-test', agentId: 'panel-1', spawnAttemptId: 'spawn-1' }
const A = '810b1d9d-31d0-4ebf-8b4a-5b9be040ce12'
const K = '2f4c3a1e-9d8b-4c7a-8e6f-1a2b3c4d5e6f'
const S = '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d'
const P = '/api/workspaces/ws-test/projects/proj-test'

type Call = { method: string; url: string; body: unknown }
async function withTools(run: (call: (tool: string, args: Record<string, unknown>) => Promise<{ isError?: boolean; text: string }>, calls: Call[]) => Promise<void>): Promise<void> {
  const calls: Call[] = []
  const previous = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    calls.push({ method: init?.method ?? 'GET', url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null })
    return Response.json({ ok: true }, { status: 200 })
  }
  const server = new McpServer({ name: 'test', version: '1' })
  const client = new Client({ name: 'test-client', version: '1' })
  registerPersonaScheduleTools(server, ctx)
  registerOrchestrationTools(server, ctx, createTodoRunSessionState())
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  try {
    await run(async (tool, args) => {
      const result = await client.callTool({ name: tool, arguments: args })
      return { isError: result.isError as boolean | undefined, text: (result.content as Array<{ text: string }>)[0]!.text }
    }, calls)
  } finally {
    globalThis.fetch = previous
    await client.close()
    await server.close()
  }
}

describe('night launch fields', () => {
  it('rejects the retired production argument before calling the ordinary brief endpoint', async () => {
    await withTools(async (call, requests) => {
      const result = await call('bridge_dispatch_brief', { agentId: 'worker', text: 'Read the brief', production: {} })
      assert.equal(result.isError, true)
      assert.equal(requests.length, 0)
    })
  })

  it('are forwarded only when given, on spawn, brief and run_now', async () => {
    await withTools(async (call, calls) => {
      await call('bridge_spawn_worker', { agentKey: 'codex', role: 'reviewer', model: 'gpt-6.1-sol', night: { purpose: 'reviewer', attemptKey: 'review-0001' } })
      await call('bridge_spawn_worker', { agentKey: 'codex', role: 'developer' })
      await call('bridge_dispatch_brief', { agentId: 'worker-1', text: 'Review it.', seatBinding: { workId: 'w1', seat: 'REVIEW-1', judges: ['author-work'] }, night: { attemptKey: 'brief-0001' } })
      await call('bridge_dispatch_brief', { agentId: 'worker-1', text: 'Plain.' })
      await call('bridge_persona_schedule', { action: 'run_now', scheduleId: S, idempotencyKey: K, assignmentId: A, assignmentFence: 3, night: { purpose: 'correction', attemptKey: 'fix-0002' } })
      await call('bridge_persona_schedule', { action: 'run_now', scheduleId: S })
      assert.deepEqual((calls[0]!.body as Record<string, unknown>).night, { purpose: 'reviewer', attemptKey: 'review-0001' })
      assert.equal(Object.hasOwn(calls[1]!.body as object, 'night'), false)
      assert.deepEqual((calls[2]!.body as Record<string, unknown>).night, { attemptKey: 'brief-0001' })
      assert.equal(Object.hasOwn(calls[3]!.body as object, 'night'), false)
      assert.deepEqual(calls[4]!.body, { idempotencyKey: K, assignmentId: A, assignmentFence: 3, night: { purpose: 'correction', attemptKey: 'fix-0002' } })
      assert.deepEqual(calls[5]!.body, {})
    })
  })

  it('forwards the exact candidate run for a manual judgment spawn', async () => {
    await withTools(async (call, calls) => {
      const night = { purpose: 'smoke_verifier', attemptKey: 'smoke-0001', candidateRunId: A }
      assert.equal((await call('bridge_spawn_worker', { agentKey: 'codex', role: 'executor', night })).isError, undefined)
      assert.deepEqual((calls[0]!.body as Record<string, unknown>).night, night)
    })
  })

  it('a purpose the route cannot serve, a short key or an extra field never leaves the tool', async () => {
    await withTools(async (call, calls) => {
      for (const night of [{ purpose: 'lead', attemptKey: 'attempt-0001' }, { purpose: 'fixer', attemptKey: 'attempt-0001' }, { purpose: 'reviewer', attemptKey: 'short' }, { purpose: 'reviewer', attemptKey: 'attempt-0001', extra: 1 }]) {
        assert.equal((await call('bridge_spawn_worker', { agentKey: 'codex', night })).isError, true)
      }
      assert.equal((await call('bridge_persona_schedule', { action: 'run_now', scheduleId: S, idempotencyKey: K, assignmentId: A, assignmentFence: 1, night: { purpose: 'reviewer', attemptKey: 'attempt-0001' } })).isError, true)
      assert.equal(calls.length, 0)
    })
  })
})

describe('night loop actions on bridge_duty_inbox', () => {
  it('forwards daemon execution and submits only its reference', async () => {
    await withTools(async (call, calls) => {
      await call('bridge_duty_inbox', { action:'smoke_execute', runId:S, workId:'w3', seat:'SMOKE' })
      await call('bridge_duty_inbox', { action:'smoke_status', executionId:A })
      await call('bridge_duty_inbox', { action:'smoke_cancel', executionId:A })
      await call('bridge_duty_inbox', { action:'smoke_submit', runId:S, workId:'w3', seat:'SMOKE', executionId:A, receiptDigest:'a'.repeat(64) })
      assert.deepEqual(calls.map(c => `${c.method} ${new URL(c.url).pathname}`), [
        `POST ${P}/duty-smoke-executions`, `GET ${P}/duty-smoke-executions/${A}`, `POST ${P}/duty-smoke-executions/${A}/cancel`, `POST ${P}/duty-smoke-runs`,
      ])
      assert.deepEqual(calls[3]!.body, {runId:S,workId:'w3',seat:'SMOKE',executionId:A,receiptDigest:'a'.repeat(64)})
      assert.equal((await call('bridge_duty_inbox', { action:'smoke_submit',runId:S,workId:'w3',seat:'SMOKE',executionId:A,receiptDigest:'a'.repeat(64),manifestPath:'manifest.json' })).isError,true)
      assert.equal(calls.length,4)
    })
  })
  it('forwards each action to its project-scoped route', async () => {
    await withTools(async (call, calls) => {
      await call('bridge_duty_inbox', { action: 'night_playbook' })
      await call('bridge_duty_inbox', { action: 'review_candidate', runId: S })
      await call('bridge_duty_inbox', { action: 'review_round', runId: S, reviews: [{ workId: 'w1', seat: 'REVIEW-1' }, { workId: 'w2', seat: 'REVIEW-2' }] })
      await call('bridge_duty_inbox', { action: 'assignment_supersede', assignmentId: A })
      assert.deepEqual(calls.map(c => `${c.method} ${new URL(c.url).pathname}`), [
        `GET ${P}/night-lead/playbook`, `GET ${P}/duty-review-rounds/${S}`, `POST ${P}/duty-review-rounds`, `POST ${P}/duty-assignments/${A}/supersede`,
      ])
      assert.deepEqual(calls[2]!.body, { runId: S, reviews: [{ workId: 'w1', seat: 'REVIEW-1' }, { workId: 'w2', seat: 'REVIEW-2' }] })
      assert.deepEqual(calls[3]!.body, {})
    })
  })

  it('a review round needs two reviews and closed review objects; missing arguments are named', async () => {
    await withTools(async (call, calls) => {
      assert.equal((await call('bridge_duty_inbox', { action: 'review_round', runId: S, reviews: [{ workId: 'w1', seat: 'REVIEW-1' }] })).isError, true)
      assert.equal((await call('bridge_duty_inbox', { action: 'review_round', runId: S, reviews: [{ workId: 'w1', seat: 'R1', allowance: 2 }, { workId: 'w2', seat: 'R2' }] })).isError, true)
      const missing = await call('bridge_duty_inbox', { action: 'review_round', runId: S })
      assert.match(missing.text, /missing required argument: reviews/)
      assert.match((await call('bridge_duty_inbox', { action: 'assignment_supersede' })).text, /missing required argument: assignmentId/)
      assert.equal(calls.length, 0)
    })
  })

  it('review_submit sends the reviewer\'s own candidate-bound verdict and report, and refuses a partial one', async () => {
    await withTools(async (call, calls) => {
      const body = { runId: S, workId: 'w2', seat: 'REVIEW-1', verdict: 'clean', baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), report: 'Read the diff end to end; no blockers.' }
      await call('bridge_duty_inbox', { action: 'review_submit', ...body })
      assert.deepEqual(calls[0]!.body, body)
      assert.equal(`${calls[0]!.method} ${new URL(calls[0]!.url).pathname}`, `POST ${P}/duty-review-results`)
      for (const bad of [{ ...body, verdict: 'approve' }, { ...body, headSha: 'nothex' }, { ...body, report: '' }]) assert.equal((await call('bridge_duty_inbox', { action: 'review_submit', ...bad })).isError, true)
      const { report: _report, ...partial } = body
      assert.match((await call('bridge_duty_inbox', { action: 'review_submit', ...partial })).text, /missing required argument: report/)
      assert.equal(calls.length, 1)
    })
  })

  it('smoke_submit sends the runner manifest file unchanged and refuses paths outside the working directory', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'night-loop-tools-'))
    const cwd = process.cwd()
    process.chdir(dir)
    try {
      const manifest = { version: 1, recipeDigest: 'a'.repeat(64), note: 'kept verbatim' }
      writeFileSync('manifest.json', JSON.stringify(manifest))
      writeFileSync('broken.json', '{not json')
      writeFileSync('big.json', JSON.stringify({ pad: 'x'.repeat(40_000) }))
      await withTools(async (call, calls) => {
        await call('bridge_duty_inbox', { action: 'smoke_submit', runId: S, workId: 'w3', seat: 'SMOKE', manifestPath: 'manifest.json' })
        assert.deepEqual(calls[0]!.body, { runId: S, workId: 'w3', seat: 'SMOKE', manifest })
        assert.equal(`${calls[0]!.method} ${new URL(calls[0]!.url).pathname}`, `POST ${P}/duty-smoke-runs`)
        for (const manifestPath of ['../manifest.json', path.join(dir, 'manifest.json'), 'sub/../../x.json', 'broken.json', 'big.json', 'absent.json']) {
          assert.equal((await call('bridge_duty_inbox', { action: 'smoke_submit', runId: S, workId: 'w3', seat: 'SMOKE', manifestPath })).isError, true, manifestPath)
        }
        assert.equal(calls.length, 1)
      })
    } finally { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }) }
  })
})

// FIX-E4 E16/E19 (attempt 4): a lead's bridge_duty_pr call without scheduleId, or with an attemptKey-style publish key,
// was rejected by the tool schema before any server rule ran, and the playbook made that self-inflicted error final.
describe('bridge_duty_pr is forgiving where it is safe', () => {
  async function withRun(run: (call: (args: Record<string, unknown>) => Promise<{ isError?: boolean; text: string }>, calls: Call[]) => Promise<void>, candidate: unknown = { scheduleId: S, runId: A }) {
    const calls: Call[] = []
    const previous = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const url = String(input)
      calls.push({ method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(String(init.body)) : null })
      if (url.includes('/duty-review-rounds/')) return candidate === null ? Response.json({ error: 'not_found' }, { status: 404 }) : Response.json(candidate, { status: 200 })
      return Response.json({ ok: true }, { status: 200 })
    }
    const server = new McpServer({ name: 'test', version: '1' })
    const client = new Client({ name: 'test-client', version: '1' })
    registerPersonaScheduleTools(server, ctx)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    try {
      await run(async args => {
        const result = await client.callTool({ name: 'bridge_duty_pr', arguments: args })
        return { isError: result.isError as boolean | undefined, text: (result.content as Array<{ text: string }>)[0]!.text }
      }, calls)
    } finally { globalThis.fetch = previous; await client.close(); await server.close() }
  }
  const pr = `http://localhost:3000/api/workspaces/ws-test/persona-schedules/${S}/runs/${A}/pr`

  it('derives scheduleId from the run when it is omitted', async () => {
    await withRun(async (call, calls) => {
      const result = await call({ action: 'status', runId: A })
      assert.notEqual(result.isError, true, result.text)
      assert.deepEqual(calls.map(c => [c.method, c.url]), [['GET', `http://localhost:3000${P}/duty-review-rounds/${A}`], ['GET', pr]])
    })
  })

  it('keeps an explicit scheduleId and never looks it up', async () => {
    await withRun(async (call, calls) => {
      await call({ action: 'status', scheduleId: S, runId: A })
      assert.deepEqual(calls.map(c => [c.method, c.url]), [['GET', pr]])
    })
  })

  it('reports a missing scheduleId it cannot derive as the caller\'s own input error', async () => {
    await withRun(async (call, calls) => {
      const result = await call({ action: 'status', runId: A })
      assert.equal(result.isError, true)
      assert.match(result.text, /missing required argument: scheduleId/)
      assert.equal(calls.filter(c => c.url.endsWith('/pr')).length, 0)
    }, null)
  })

  it('maps a non-UUID idempotencyKey to one stable UUID per (action, schedule, run, key) and passes a UUID unchanged', async () => {
    await withRun(async (call, calls) => {
      const publish = { action: 'publish', scheduleId: S, runId: A, expectedRevision: 1, evidenceDigest: 'a'.repeat(64) }
      await call({ ...publish, idempotencyKey: 'publish-attempt-one' })
      await call({ ...publish, idempotencyKey: 'publish-attempt-one' })
      await call({ ...publish, idempotencyKey: 'publish-attempt-two' })
      await call({ ...publish, idempotencyKey: K })
      const keys = calls.map(c => (c.body as { idempotencyKey: string }).idempotencyKey)
      const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
      for (const key of keys) assert.match(key, UUID)
      assert.equal(keys[0], keys[1])
      assert.notEqual(keys[0], keys[2])
      assert.equal(keys[3], K)
    })
  })

  it('still refuses a key that is too short or has characters outside the attempt-key alphabet', async () => {
    await withRun(async (call, calls) => {
      for (const idempotencyKey of ['short', 'has space in it', 'x'.repeat(129)]) {
        const result = await call({ action: 'publish', scheduleId: S, runId: A, expectedRevision: 1, evidenceDigest: 'a'.repeat(64), idempotencyKey })
        assert.equal(result.isError, true)
      }
      assert.equal(calls.length, 0)
    })
  })
})
