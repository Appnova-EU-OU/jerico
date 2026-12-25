// Claude delivery hooks: per-spawn settings (criterion 4, G7) and the real
// loopback receiver answering them (criterion 5/6). The SessionStart command
// is executed by a real shell with real curl, and the UserPromptSubmit hook is
// posted exactly as its settings describe, to catch quoting/header mistakes a
// structural check would miss.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as realNodePty from 'node-pty'
import { claudeDeliveryNonceTail, CLAUDE_DELIVERY_RECOVERY_PREFACE, type ClaudeDeliveryVerdict } from '@jerico/shared'
import { AGENT_SPECS, buildClaudeDeliverySettings, CLAUDE_FLAG_SETTINGS, CLAUDE_UPS_HOOK_TIMEOUT_S } from '../pty/agents.js'
import { __test_setClaudeResponseBudgetMs, handleAgentHookRequest, HOOK_BODY_MAX_BYTES } from '../hooks/receiver.js'
import { HOOK_ROUTE_PATH } from '../hooks/protocol.js'
import {
  __test_resetClaudeDelivery, armClaudeDelivery, claudeDeliveryHoldsWrites, getClaudeDeliveryFrozenReason, isClaudeHookLive,
  noteClaudeSessionStart, setClaudeDeliverySink, summarizeClaudePromptShape,
} from '../hooks/claude-delivery.js'

test('mismatch shape contains only bounded structural information', () => {
  const nonce = 'private-nonce-abc123'
  const brief = 'secret brief text'
  const prompt = `${brief}\n\n<pasted_content id="abc">\n${nonce}\n</pasted_content id="abc">\n\nend`
  const shape = summarizeClaudePromptShape(prompt)
  expect(shape).toEqual({ segmentCount: 3, segmentBytes: [17, 20, 4], wrapperCount: 2, wrapperOffsets: [17, 37], wrapperKinds: ['open', 'close'], truncated: false })
  expect(JSON.stringify(shape)).not.toContain(nonce)
  expect(JSON.stringify(shape)).not.toContain(brief)
  const many = summarizeClaudePromptShape(('x\n\n<pasted_content id="a">\ny\n</pasted_content id="a">\n').repeat(40))
  expect(many.wrapperCount).toBe(80)
  expect(many.wrapperOffsets).toHaveLength(32)
  expect(many.segmentBytes.length).toBeLessThanOrEqual(32)
  expect(many.truncated).toBe(true)
})

const realNodePtySnapshot = { ...realNodePty }
const homeBefore = process.env['HOME']
const home = mkdtempSync(path.join(tmpdir(), 'claude-delivery-home-'))

afterAll(() => {
  mock.module('node-pty', () => ({ ...realNodePtySnapshot, default: realNodePtySnapshot }))
  process.env['HOME'] = homeBefore
  rmSync(home, { recursive: true, force: true })
})

type Settings = {
  skipDangerousModePermissionPrompt: boolean
  hooks: {
    SessionStart: Array<{ hooks: Array<{ type: string; command: string; timeout: number }> }>
    UserPromptSubmit: Array<{ hooks: Array<{ type: string; url: string; headers: Record<string, string>; timeout: number; onFailure: string }> }>
  }
}

// ── Settings builder ─────────────────────────────────────────────────────────

describe('per-spawn Claude settings', () => {
  const settings = JSON.parse(buildClaudeDeliverySettings({ url: 'http://127.0.0.1:3999/v1/agent-hooks/events', agentId: 'agent-1', instanceId: 7, eventToken: 'tok' })) as Settings

  test('keeps the existing flag settings and adds all process hooks', () => {
    expect(settings.skipDangerousModePermissionPrompt).toBe(true)
    expect(JSON.parse(CLAUDE_FLAG_SETTINGS)).toEqual({ skipDangerousModePermissionPrompt: true })
    expect(Object.keys(settings.hooks).sort()).toEqual(['SessionStart', 'Stop', 'UserPromptSubmit'])
  })

  test('UserPromptSubmit is a native http hook with explicit timeout and onFailure:"block"', () => {
    const [entry] = settings.hooks.UserPromptSubmit
    expect(entry!.hooks).toEqual([{
      type: 'http',
      url: 'http://127.0.0.1:3999/v1/agent-hooks/events',
      headers: expect.objectContaining({
        'x-jerico-hook-protocol': 'jerico-agent-hook',
        'x-jerico-agent-id': 'agent-1',
        'x-jerico-panel-instance-id': '7',
        'x-jerico-event-token': 'tok',
        'x-jerico-hook-event-name': 'UserPromptSubmit',
      }),
      timeout: CLAUDE_UPS_HOOK_TIMEOUT_S,
      onFailure: 'block',
    }])
    expect(CLAUDE_UPS_HOOK_TIMEOUT_S).toBeGreaterThan(0)
  })

  test('SessionStart is a command hook with a timeout', () => {
    const [entry] = settings.hooks.SessionStart
    expect(entry!.hooks).toHaveLength(1)
    expect(entry!.hooks[0]).toMatchObject({ type: 'command', timeout: 5 })
    expect(entry!.hooks[0]!.command).toStartWith('curl ')
  })

  test('agent ids with shell metacharacters are quoted, not executed', () => {
    const hostile = JSON.parse(buildClaudeDeliverySettings({ url: 'http://127.0.0.1:1/x', agentId: "a'; touch /tmp/pwned-claude-delivery; '", instanceId: 1, eventToken: 't' })) as Settings
    const r = spawnSync('sh', ['-n', '-c', hostile.hooks.SessionStart[0]!.hooks[0]!.command])
    expect(r.status).toBe(0)
    expect(hostile.hooks.SessionStart[0]!.hooks[0]!.command).toContain(`'x-jerico-agent-id: a'\\''; touch /tmp/pwned-claude-delivery; '\\'''`)
  })
})

describe('PtyManager.spawn installs the hooks for spawn AND resume, never touching user settings', () => {
  const spawned: Array<{ args: string[]; env: Record<string, string> }> = []
  let PtyManagerMocked: typeof import('../pty/manager.js').PtyManager

  beforeAll(async () => {
    process.env['HOME'] = home
    mock.module('node-pty', () => ({
      spawn: (_bin: string, args: string[], opts: { env: Record<string, string> }) => {
        spawned.push({ args: [...args], env: opts.env })
        return { onData: () => {}, onExit: () => {}, kill: () => {}, write: () => {}, resize: () => {}, pid: 4242 }
      },
    }))
    PtyManagerMocked = (await import('../pty/manager.js')).PtyManager
  })

  const claude = AGENT_SPECS.find(spec => spec.key === 'claude')!
  const freshArgs = () => [...claude.spawnArgs!, '--session-id', '11111111-2222-4333-8444-555555555555']
  const resumeArgs = () => claude.resumeArgs!('11111111-2222-4333-8444-555555555555')

  test.each([['spawn', freshArgs], ['resume', resumeArgs]] as const)('%s', (_label, args) => {
    spawned.length = 0
    const specBefore = JSON.stringify([claude.spawnArgs, claude.resumeArgs!('x')])
    const manager = new PtyManagerMocked()
    const ok = manager.spawn(`claude-${_label}`, 'claude', 'claude', args(), 80, 24, () => {}, () => {}, undefined, `${randomBytes(4).toString('hex')}-1111-4111-8111-111111111111` as never)
    expect(ok).toBe(true)
    const [call] = spawned
    const at = call!.args.lastIndexOf('--settings')
    expect(at).toBeGreaterThanOrEqual(0)
    const settings = JSON.parse(call!.args[at + 1]!) as Settings
    expect(settings.skipDangerousModePermissionPrompt).toBe(true)
    expect(settings.hooks.UserPromptSubmit[0]!.hooks[0]).toMatchObject({ type: 'http', onFailure: 'block', timeout: CLAUDE_UPS_HOOK_TIMEOUT_S })
    expect(settings.hooks.SessionStart[0]!.hooks[0]!.type).toBe('command')
    const instanceId = manager.getPanelInstanceId(`claude-${_label}`)!
    const ups = settings.hooks.UserPromptSubmit[0]!.hooks[0]!
    expect(ups.url).toEndWith(HOOK_ROUTE_PATH)
    expect(ups.headers['x-jerico-panel-instance-id']).toBe(String(instanceId))
    // Bound to this exact generation's own event token, which is also in its env.
    expect(ups.headers['x-jerico-event-token']).toBe(manager.getPanelEventToken(`claude-${_label}`, instanceId))
    expect(call!.env['BRIDGE_PANEL_EVENT_TOKEN']).toBe(ups.headers['x-jerico-event-token'])
    if (_label === 'resume') expect(call!.args).toContain('--resume')
    // The shared spec is not mutated, and no user settings file is written.
    expect(JSON.stringify([claude.spawnArgs, claude.resumeArgs!('x')])).toBe(specBefore)
    expect(existsSync(path.join(home, '.claude', 'settings.json'))).toBe(false)
    expect(existsSync(path.join(home, '.claude'))).toBe(false)
  })

  test('a non-Claude agent keeps its args untouched', () => {
    spawned.length = 0
    const manager = new PtyManagerMocked()
    manager.spawn('shell-1', 'sh', 'sh', ['--x'], 80, 24, () => {}, () => {}, undefined, '22222222-1111-4111-8111-111111111111' as never)
    expect(spawned[0]!.args).toEqual(['--x'])
  })

  test('a caller-supplied --settings value is never replaced', () => {
    spawned.length = 0
    const manager = new PtyManagerMocked()
    manager.spawn('claude-custom', 'claude', 'claude', ['--settings', '{"custom":true}'], 80, 24, () => {}, () => {}, undefined, '33333333-1111-4111-8111-111111111111' as never)
    expect(spawned[0]!.args).toEqual(['--settings', '{"custom":true}'])
  })
})

// ── Loopback receiver ────────────────────────────────────────────────────────

describe('hook receiver answers the Claude hooks', () => {
  const AGENT = 'claude-recv'
  const INSTANCE = 3
  const TOKEN = randomBytes(32).toString('hex')
  let server: Server
  let url: string
  let settings: Settings
  const verdicts: ClaudeDeliveryVerdict[] = []

  beforeAll(async () => {
    const manager = {
      getLiveHookTarget: (agentId: string, instanceId: number) =>
        agentId === AGENT && instanceId === INSTANCE ? { agentId, agentKey: 'claude', instanceId } : null,
      getPanelEventToken: (agentId: string, instanceId: number) => agentId === AGENT && instanceId === INSTANCE ? TOKEN : undefined,
    }
    server = createServer((req, res) => {
      void handleAgentHookRequest(req, res, { manager: manager as never, expectedToken: 'descriptor-token-not-used', ws: null })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    url = `http://127.0.0.1:${port}${HOOK_ROUTE_PATH}`
    settings = JSON.parse(buildClaudeDeliverySettings({ url, agentId: AGENT, instanceId: INSTANCE, eventToken: TOKEN })) as Settings
  })
  afterAll(() => { server.close() })
  beforeEach(() => {
    __test_resetClaudeDelivery()
    verdicts.length = 0
    setClaudeDeliverySink((_agentId, verdict) => verdicts.push(verdict))
  })

  // Async on purpose: the receiver runs in this process, so a blocking spawn
  // would starve it and curl would time out.
  function runSessionStart(env: Record<string, string> = {}): Promise<{ status: number | null }> {
    return new Promise(resolve => {
      const child = spawn('/bin/sh', ['-c', settings.hooks.SessionStart[0]!.hooks[0]!.command], { env: { ...process.env, ...env } })
      child.on('exit', status => resolve({ status }))
      child.stdin.end(JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'sess-1', source: 'startup' }))
    })
  }

  async function postUps(body: unknown, headers: Record<string, string> = settings.hooks.UserPromptSubmit[0]!.hooks[0]!.headers) {
    const response = await fetch(url, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) })
    return { status: response.status, json: await response.json() as Record<string, unknown> }
  }

  function payload(size = 1500) {
    const nonce = randomBytes(16).toString('hex')
    const head = 'HEAD-SECRET\n'
    const tail = `Operative line.\n[Bridge completion contract] When this task reaches a terminal outcome, do not print a DONE marker. Call bridge_complete_free_task with receiptId="r" and outcome="complete", or outcome="failed" with a closed failureCode and optional note.${claudeDeliveryNonceTail(nonce)}`
    const text = head + 'n'.repeat(size - Buffer.byteLength(head + tail)) + tail
    return { text, nonce, delivery: { v: 1 as const, dispatchId: `d-${nonce.slice(0, 6)}`, nonce, payloadSha256: createHash('sha256').update(text).digest('hex') } }
  }

  test('the SessionStart command, run by a real shell with real curl, makes the hook live', async () => {
    expect(isClaudeHookLive(AGENT, INSTANCE)).toBe(false)
    const r = await runSessionStart()
    expect(r.status).toBe(0)
    expect(isClaudeHookLive(AGENT, INSTANCE)).toBe(true)
  })

  test('curl missing: SessionStart fails, the hook never goes live, guarded writes are refused', async () => {
    const r = await runSessionStart({ PATH: '/nonexistent-bin' })
    expect(r.status).not.toBe(0)
    expect(isClaudeHookLive(AGENT, INSTANCE)).toBe(false)
    const p = payload()
    expect(armClaudeDelivery(AGENT, INSTANCE, p.text, p.delivery)).toEqual({ ok: false, verdict: 'unsupported', reason: 'hook_not_live' })
  })

  test('whole delivery: 200 {} and a delivered verdict', async () => {
    await runSessionStart()
    const p = payload()
    expect(armClaudeDelivery(AGENT, INSTANCE, p.text, p.delivery)).toEqual({ ok: true })
    const r = await postUps({ hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', prompt: p.text })
    expect(r).toEqual({ status: 200, json: {} })
    expect(verdicts).toEqual([{ v: 1, dispatchId: p.delivery.dispatchId, verdict: 'delivered' }])
  })

  test('head-cut tail: 200 with hookSpecificOutput.additionalContext = preface + full payload', async () => {
    await runSessionStart()
    const p = payload(4000)
    armClaudeDelivery(AGENT, INSTANCE, p.text, p.delivery)
    const r = await postUps({ hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', prompt: Buffer.from(p.text).subarray(1022).toString('utf8') })
    expect(r).toEqual({ status: 200, json: { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: CLAUDE_DELIVERY_RECOVERY_PREFACE + p.text } } })
    expect(r.json).not.toHaveProperty('decision')
    expect(verdicts.map(v => v.verdict)).toEqual(['recovered'])
  })

  test('segmented recovery returns the canonical context once and duplicate UPS cannot settle', async () => {
    await runSessionStart()
    const p = payload(4000)
    armClaudeDelivery(AGENT, INSTANCE, p.text, p.delivery)
    const prompt = `\n\n<pasted_content id="a">\n${p.text.slice(0, 4)}\n</pasted_content id="a">\n\n${p.text.slice(1000)}`
    const body = { hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', prompt }
    const r = await postUps(body)
    expect(r.json).toEqual({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: CLAUDE_DELIVERY_RECOVERY_PREFACE + p.text } })
    await postUps(body)
    expect(verdicts.map(v => v.verdict)).toEqual(['recovered'])
  })

  test('corrupted segmented prompt blocks', async () => {
    await runSessionStart()
    const p = payload(4000)
    armClaudeDelivery(AGENT, INSTANCE, p.text, p.delivery)
    const prompt = `\n\n<pasted_content id="a">\nX${p.text.slice(1, 4)}\n</pasted_content id="a">\n\n${p.text.slice(1000)}`
    const r = await postUps({ hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', prompt })
    expect(r.json).toEqual({ decision: 'block', reason: 'Guarded dispatch did not match.' })
    expect(verdicts.map(v => v.verdict)).toEqual(['mismatch'])
  })

  test('mismatch blocks the submitted prompt', async () => {
    await runSessionStart()
    const p = payload()
    armClaudeDelivery(AGENT, INSTANCE, p.text, p.delivery)
    const log = spyOn(console, 'info')
    const r = await postUps({ hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', prompt: 'something else entirely, long enough' })
    const classified = log.mock.calls.find(call => call[0] === '[daemon] claude.delivery.classified')
    log.mockRestore()
    expect(classified?.[1]).toMatchObject({ verdict: 'mismatch', promptShape: { segmentCount: 1, wrapperCount: 0 } })
    expect(JSON.stringify(classified)).not.toContain(p.delivery.nonce)
    expect(JSON.stringify(classified)).not.toContain(p.text)
    expect(JSON.stringify(classified)).not.toContain('something else entirely')
    expect(r).toEqual({ status: 200, json: { decision: 'block', reason: 'Guarded dispatch did not match.' } })
    expect(verdicts.map(v => v.verdict)).toEqual(['mismatch'])
    expect(getClaudeDeliveryFrozenReason(AGENT, INSTANCE)).toBe('mismatch')
    expect(claudeDeliveryHoldsWrites(AGENT, INSTANCE)).toBe(true)
    const next = payload()
    expect(armClaudeDelivery(AGENT, INSTANCE, next.text, next.delivery)).toEqual({ ok: false, verdict: 'frozen', reason: 'mismatch' })
  })

  test("a user's own prompt (nothing pending) is allowed: 200 {}, no verdict, no freeze", async () => {
    await runSessionStart()
    const r = await postUps({ hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', prompt: 'hi' })
    expect(r).toEqual({ status: 200, json: {} })
    expect(verdicts).toEqual([])
    expect(getClaudeDeliveryFrozenReason(AGENT, INSTANCE)).toBeUndefined()
  })

  test('a UPS the receiver must reject (body over the cap) freezes the panel and settles the pending entry frozen', async () => {
    await runSessionStart()
    const p = payload()
    armClaudeDelivery(AGENT, INSTANCE, p.text, p.delivery)
    const r = await postUps({ hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', prompt: 'p'.repeat(HOOK_BODY_MAX_BYTES) })
    expect(r.status).toBe(413)
    expect(verdicts).toEqual([{ v: 1, dispatchId: p.delivery.dispatchId, verdict: 'frozen', reason: 'hook_failure:body_error_413' }])
    expect(getClaudeDeliveryFrozenReason(AGENT, INSTANCE)).toBe('hook_failure:body_error_413')
  })

  test('an unauthenticated request (wrong event token) is rejected without freezing anything', async () => {
    await runSessionStart()
    const headers = { ...settings.hooks.UserPromptSubmit[0]!.hooks[0]!.headers, 'x-jerico-event-token': 'f'.repeat(64) }
    const r = await postUps({ hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', prompt: 'p'.repeat(HOOK_BODY_MAX_BYTES) }, headers)
    expect(r.status).toBe(403)
    expect(getClaudeDeliveryFrozenReason(AGENT, INSTANCE)).toBeUndefined()
  })

  test('the protocol headers are required (the receiver 422s a hook without them)', async () => {
    const { ['x-jerico-hook-protocol']: _drop, ...headers } = settings.hooks.UserPromptSubmit[0]!.hooks[0]!.headers
    const r = await postUps({ hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', prompt: 'hi' }, headers)
    expect(r.status).toBe(422)
  })

  test('the body cap admits a prompt of ≥64 KiB minus envelope', async () => {
    await runSessionStart()
    const r = await postUps({ hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', prompt: 'p'.repeat(HOOK_BODY_MAX_BYTES - 200) })
    expect(r.status).toBe(200)
    expect(HOOK_BODY_MAX_BYTES).toBeGreaterThanOrEqual(64 * 1024)
  })
})

// ── Fix round 1, M3: a verdict only after the hook response is written ───────

describe('the verdict waits for the hook response', () => {
  const AGENT = 'claude-m3'
  const INSTANCE = 9
  const TOKEN = randomBytes(32).toString('hex')
  type Mode = 'normal' | 'abort' | 'late'
  let mode: Mode = 'normal'
  let verdictsAtEnd: number | undefined
  let server: Server
  let url: string
  const verdicts: ClaudeDeliveryVerdict[] = []
  const manager = {
    getLiveHookTarget: (agentId: string, instanceId: number) =>
      agentId === AGENT && instanceId === INSTANCE ? { agentId, agentKey: 'claude', instanceId } : null,
    getPanelEventToken: (agentId: string, instanceId: number) => agentId === AGENT && instanceId === INSTANCE ? TOKEN : undefined,
  }

  beforeAll(async () => {
    server = createServer((req, res) => {
      const end = res.end.bind(res) as (body?: unknown) => unknown
      // Fault injection on the real response object the receiver writes to.
      res.end = ((body?: unknown) => {
        verdictsAtEnd = verdicts.length
        if (mode === 'abort') { res.socket?.destroy(); return res }
        if (mode === 'late') { setTimeout(() => end(body), 60); return res }
        return end(body)
      }) as typeof res.end
      void handleAgentHookRequest(req, res, { manager: manager as never, expectedToken: 'unused', ws: null })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}${HOOK_ROUTE_PATH}`
  })
  afterAll(() => {
    server.close()
    __test_setClaudeResponseBudgetMs(4_000)
  })
  beforeEach(() => {
    __test_resetClaudeDelivery()
    verdicts.length = 0
    verdictsAtEnd = undefined
    setClaudeDeliverySink((_agentId, verdict) => verdicts.push(verdict))
    __test_setClaudeResponseBudgetMs(4_000)
  })

  function armed() {
    const nonce = randomBytes(16).toString('hex')
    const text = 'H'.repeat(1400) + `\nOperative.${claudeDeliveryNonceTail(nonce)}`
    const delivery = { v: 1 as const, dispatchId: `m3-${nonce.slice(0, 6)}`, nonce, payloadSha256: createHash('sha256').update(text).digest('hex') }
    noteClaudeSessionStart(AGENT, INSTANCE, 's')
    expect(armClaudeDelivery(AGENT, INSTANCE, text, delivery)).toEqual({ ok: true })
    return { text, delivery }
  }

  async function ups(prompt: string) {
    const settings = JSON.parse(buildClaudeDeliverySettings({ url, agentId: AGENT, instanceId: INSTANCE, eventToken: TOKEN })) as Settings
    try {
      const r = await fetch(url, { method: 'POST', headers: settings.hooks.UserPromptSubmit[0]!.hooks[0]!.headers,
        body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's', prompt }) })
      return { status: r.status, json: await r.json() as unknown }
    } catch (error) {
      return { error: String(error) }
    }
  }

  const settled = () => new Promise(resolve => setTimeout(resolve, 120))

  test('normal: delivered is emitted only after the response finished', async () => {
    const a = armed()
    expect(await ups(a.text)).toEqual({ status: 200, json: {} })
    await settled()
    expect(verdictsAtEnd).toBe(0) // nothing emitted before the response was written
    expect(verdicts).toEqual([{ v: 1, dispatchId: a.delivery.dispatchId, verdict: 'delivered' }])
    expect(getClaudeDeliveryFrozenReason(AGENT, INSTANCE)).toBeUndefined()
  })

  test('aborted response → unconfirmed:hook_response_failed and the panel freezes (never delivered/recovered)', async () => {
    mode = 'abort'
    const a = armed()
    const r = await ups(Buffer.from(a.text).subarray(1022).toString()) // would have been recovered
    mode = 'normal'
    expect(r).toHaveProperty('error')
    await settled()
    expect(verdicts).toEqual([{ v: 1, dispatchId: a.delivery.dispatchId, verdict: 'unconfirmed', reason: 'hook_response_failed' }])
    expect(getClaudeDeliveryFrozenReason(AGENT, INSTANCE)).toBe('hook_response_failed')
  })

  test('a response finished after the budget → unconfirmed:hook_response_late and frozen', async () => {
    mode = 'late'
    __test_setClaudeResponseBudgetMs(20)
    const a = armed()
    expect(await ups(a.text)).toEqual({ status: 200, json: {} })
    mode = 'normal'
    await settled()
    expect(verdicts).toEqual([{ v: 1, dispatchId: a.delivery.dispatchId, verdict: 'unconfirmed', reason: 'hook_response_late' }])
    expect(getClaudeDeliveryFrozenReason(AGENT, INSTANCE)).toBe('hook_response_late')
  })

  test('while the response is in flight, writes stay held and a duplicate UPS is unowned', async () => {
    mode = 'late'
    const a = armed()
    const first = ups(a.text)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(claudeDeliveryHoldsWrites(AGENT, INSTANCE)).toBe(true)
    mode = 'normal'
    expect(await ups(a.text)).toEqual({ status: 200, json: {} })
    await first
    await settled()
    expect(verdicts.map(v => v.verdict)).toEqual(['delivered'])
    expect(claudeDeliveryHoldsWrites(AGENT, INSTANCE)).toBe(false)
  })
})
