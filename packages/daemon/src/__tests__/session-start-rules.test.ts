// Jerico rules survive compaction: Claude runs the panel's SessionStart command
// after /compact (and on resume / clear) and adds its stdout to the new context.
// These run the REAL hook command (sh + curl, exactly as the per-spawn settings
// write it) against the REAL loopback receiver, and read what curl prints —
// the bytes Claude would receive.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { RulesContextEventMessage, RulesInjection } from '@jerico/shared'
import { buildClaudeDeliverySettings } from '../pty/agents.js'
import { handleAgentHookRequest } from '../hooks/receiver.js'
import { HOOK_ROUTE_PATH } from '../hooks/protocol.js'
import { __test_resetClaudeDelivery } from '../hooks/claude-delivery.js'
import { __test_clearPanelRules, getPanelRules, setPanelRules } from '../rules/cache.js'

const AGENT = 'claude-rules'
const INSTANCE = 5
const TOKEN = randomBytes(32).toString('hex')
const RULES: RulesInjection = {
  packId: 'builtin',
  packVersion: 1,
  digest: 'c'.repeat(64),
  text: '[JERICO RULES · builtin v1 · digest cccccccccccc · role orchestrator]\nCanary rule: the answer is ZEBRA-7731.',
  chars: 98,
}

let server: Server
let command: string
const events: RulesContextEventMessage[] = []
const ws = { readyState: 1, send: (data: string) => { events.push(JSON.parse(data) as RulesContextEventMessage) } }
/** sha256 of the text Claude was actually handed. */
const TEXT_DIGEST = createHash('sha256').update(RULES.text).digest('hex')

beforeAll(async () => {
  const manager = {
    getLiveHookTarget: (agentId: string, instanceId: number) =>
      agentId === AGENT && instanceId === INSTANCE ? { agentId, agentKey: 'claude', instanceId } : null,
    getPanelEventToken: (agentId: string, instanceId: number) => agentId === AGENT && instanceId === INSTANCE ? TOKEN : undefined,
  }
  server = createServer((req, res) => {
    void handleAgentHookRequest(req, res, { manager: manager as never, expectedToken: 'descriptor-token-not-used', ws: ws as never })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const settings = JSON.parse(buildClaudeDeliverySettings({ url: `http://127.0.0.1:${port}${HOOK_ROUTE_PATH}`, agentId: AGENT, instanceId: INSTANCE, eventToken: TOKEN })) as {
    hooks: { SessionStart: Array<{ hooks: Array<{ command: string }> }> }
  }
  command = settings.hooks.SessionStart[0]!.hooks[0]!.command
})
afterAll(() => { server.close() })
beforeEach(() => {
  __test_resetClaudeDelivery()
  __test_clearPanelRules()
  events.length = 0
})

/** Async: the receiver runs in this process, so a blocking spawn would starve it. */
function runSessionStart(source: string): Promise<{ status: number | null; stdout: string }> {
  return new Promise(resolve => {
    const child = spawn('/bin/sh', ['-c', command])
    let stdout = ''
    child.stdout.on('data', chunk => { stdout += String(chunk) })
    child.on('exit', status => resolve({ status, stdout }))
    child.stdin.end(JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'sess-1', source }))
  })
}

async function settledEvents(): Promise<RulesContextEventMessage[]> {
  await new Promise(resolve => setTimeout(resolve, 20))
  return events
}

describe('SessionStart re-delivers the cached Jerico rules', () => {
  for (const source of ['compact', 'resume', 'clear']) {
    test(`source=${source}: Claude receives the rules as additionalContext, and the server is told they went out`, async () => {
      setPanelRules(AGENT, RULES)
      const r = await runSessionStart(source)
      expect(r.status).toBe(0)
      expect(JSON.parse(r.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: RULES.text } })
      expect(await settledEvents()).toEqual([{ type: 'rules_context_event', agentId: AGENT, panelInstanceId: INSTANCE, source: source as never, delivered: true, digest: RULES.digest, textDigest: TEXT_DIGEST, eventId: expect.any(String) }])
    })
  }

  test('startup adds nothing to the context (the rules are in the spawn system prompt) but proves the hook runs for this instance', async () => {
    setPanelRules(AGENT, RULES)
    const r = await runSessionStart('startup')
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({})
    expect(await settledEvents()).toEqual([{ type: 'rules_context_event', agentId: AGENT, panelInstanceId: INSTANCE, source: 'startup', delivered: false, eventId: expect.any(String) }])
  })

  test('a compaction with nothing cached is still reported, as not delivered, so the server re-teaches the panel', async () => {
    const r = await runSessionStart('compact')
    expect(JSON.parse(r.stdout)).toEqual({})
    expect(await settledEvents()).toEqual([{ type: 'rules_context_event', agentId: AGENT, panelInstanceId: INSTANCE, source: 'compact', delivered: false, eventId: expect.any(String) }])
  })

  test('the hook command keeps curl output on stdout (it used to discard it with -o /dev/null)', () => {
    expect(command).not.toContain('/dev/null')
    expect(command).toMatch(/^curl -fsS /)
  })

  test('the rendered constitution fits inside Claude\'s 10,000-character hook context cap', () => {
    // The server's budget is 6,000; this guards the daemon never wrapping it in
    // anything that could push it over.
    setPanelRules(AGENT, { ...RULES, text: 'x'.repeat(6000), chars: 6000 })
    expect(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: getPanelRules(AGENT)!.text } }).length).toBeLessThan(10_000)
  })
})

describe('the daemon keeps what the server sends', () => {
  test('rules_injection_set replaces and clears the cached text', () => {
    setPanelRules(AGENT, RULES)
    setPanelRules(AGENT, { ...RULES, digest: 'd'.repeat(64) })
    expect(getPanelRules(AGENT)?.digest).toBe('d'.repeat(64))
    setPanelRules(AGENT, null)
    expect(getPanelRules(AGENT)).toBeUndefined()
  })

  test('the spawn handler caches spawn.rules, the message handler applies rules_injection_set, and the capability is advertised', () => {
    const client = readFileSync(new URL('../ws/client.ts', import.meta.url), 'utf8')
    const spawnStart = client.indexOf("case 'spawn': {")
    expect(spawnStart).toBeGreaterThanOrEqual(0)
    const nextCase = client.slice(spawnStart).search(/\n    case '/)
    expect(nextCase).toBeGreaterThan(0)
    const spawnCase = client.slice(spawnStart, spawnStart + nextCase)
    expect(spawnCase).toContain('setPanelRules(msg.agentId, msg.rules ?? null)')
    expect(spawnCase).toContain('if (!piLaunch) setPanelRules(')
    expect(client).toMatch(/case 'rules_injection_set': \{\s+setPanelRules\(msg\.agentId, msg\.rules\)/)
    expect(client).toContain('rulesDeliveryV1: true')
  })
})
