import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { handleAgentHookRequest } from '../hooks/receiver.js'
import { __test_clearPanelRules, setPanelRules } from '../rules/cache.js'
import { RULES_HOOK_SCRIPT, codexRulesHandler, rulesHookCommand, buildCodexRulesArgs, CODEX_RULES_FLAGS_KEY } from '../hooks/rules-script.js'
import { armSpawnRulesTurn, forgetSpawnRulesTurn, noteSpawnRulesTurnWritten, __test_resetProviderRulesSessions } from '../hooks/provider-rules.js'
import { renderOpenCodePlugin } from '../hooks/opencode.js'
import { computeCodexHookHash, isOurCodexHandler, seedCodexTrust } from '../hooks/codex-hash.js'
import { spliceCodexBlock } from '../hooks/block.js'
import { readFileSync } from 'node:fs'

const dir = mkdtempSync(path.join(tmpdir(), 'jerico-provider-rules-'))
const rules = { packId: 'builtin', packVersion: 1, digest: 'a'.repeat(64), text: '[JERICO RULES]\nFull rules with quotes " and unicode ·\nTail.', chars: 57 }
const events: any[] = []
const ws = { readyState: 1, send(data: string) { events.push(JSON.parse(data)) } }
let server: Server
let url: string
let plugin: any
const saved: Record<string, string | undefined> = {}

beforeAll(async () => {
  for (const k of ['BRIDGE_PANEL_ID', 'BRIDGE_PANEL_INSTANCE_ID', 'BRIDGE_PANEL_EVENT_TOKEN', 'BRIDGE_HOOK_DESCRIPTOR', 'JERICO_HOOK_SCRIPT_PATH_OVERRIDE', 'JERICO_CODEX_CONFIG_PATH', 'JERICO_CODEX_TRUST_LEDGER_PATH']) saved[k] = process.env[k]
  server = createServer((req, res) => void handleAgentHookRequest(req, res, {
    manager: {
      getLiveHookTarget: (id: string, instance: number) => ['claude', 'codex', 'agy', 'opencode'].includes(id) && instance === 7 ? { agentId: id, agentKey: id, instanceId: instance } : null,
      getPanelEventToken: (id: string) => `scoped-${id}`,
    } as never,
    expectedToken: 'shared', ws: ws as never,
  }))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as any).port}/v1/agent-hooks/events`
  writeFileSync(path.join(dir, 'descriptor.json'), JSON.stringify({ url, hookToken: 'shared' }))
  writeFileSync(path.join(dir, 'jerico-rules-hook.sh'), RULES_HOOK_SCRIPT, { mode: 0o755 })
  process.env.JERICO_HOOK_SCRIPT_PATH_OVERRIDE = path.join(dir, 'jerico-hook.sh')
  process.env.BRIDGE_HOOK_DESCRIPTOR = path.join(dir, 'descriptor.json')
  process.env.BRIDGE_PANEL_INSTANCE_ID = '7'
  writeFileSync(path.join(dir, 'plugin.mjs'), renderOpenCodePlugin())
  plugin = await (await import(path.join(dir, 'plugin.mjs'))).default()
})
afterAll(() => {
  server.close()
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
})
beforeEach(() => {
  __test_clearPanelRules(); __test_resetProviderRulesSessions(); events.length = 0
  for (const id of ['claude', 'codex', 'agy', 'opencode']) setPanelRules(id, rules)
})
async function request(provider: string, event: string, body: Record<string, unknown> = {}, extra: Record<string, string> = {}) {
  return fetch(url, { method: 'POST', headers: {
    'content-type': 'application/json', 'x-jerico-hook-protocol': 'jerico-agent-hook', 'x-jerico-hook-protocol-version': '1',
    'x-jerico-agent-id': provider, 'x-jerico-panel-instance-id': '7', 'x-jerico-event-token': `scoped-${provider}`,
    'x-jerico-hook-event-name': event, ...extra,
  }, body: JSON.stringify({ hook_event_name: event, session_id: 'session', ...body }) })
}
async function command(provider: string, event: 'SessionStart' | 'PreInvocation', body: unknown, token = `scoped-${provider}`): Promise<string> {
  return new Promise(resolve => {
    const child = spawn('/bin/sh', ['-c', rulesHookCommand(event)], { env: { ...process.env, BRIDGE_PANEL_ID: provider, BRIDGE_PANEL_EVENT_TOKEN: token } })
    let stdout = ''; child.stdout.on('data', b => { stdout += b }); child.on('close', code => { expect(code).toBe(0); resolve(stdout) })
    child.stdin.end(JSON.stringify(body))
  })
}

describe('provider-native rules transport', () => {
  test('OpenCode invalid system shape never throws or claims delivery, warns once and reports unknown', async () => {
    process.env.BRIDGE_PANEL_ID = 'opencode'; process.env.BRIDGE_PANEL_EVENT_TOKEN = 'scoped-opencode'
    const hooks = await (await import(path.join(dir, 'plugin.mjs'))).default()
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (const output of [{}, { system: 'native' }, { system: null }, null]) {
        await hooks['experimental.chat.system.transform']({ sessionID: 'oc-session' }, output)
        expect(events.at(-1)).toMatchObject({ delivered: false, hookUnavailable: true, hookObserved: false })
      }
      expect(warn).toHaveBeenCalledTimes(1)
      expect(events.every(event => event.delivered === false)).toBe(true)
      const recovered = { system: ['native'] }
      await hooks['experimental.chat.system.transform']({ sessionID: 'oc-session' }, recovered)
      expect(recovered.system).toEqual(['native', rules.text])
      expect(events.at(-1)).toMatchObject({ delivered: true, hookObserved: true })
    } finally { warn.mockRestore() }
  })
  test('Codex startup is JSON {}, compact/resume/clear/fork carry full JSON context', async () => {
    expect(await command('codex', 'SessionStart', { source: 'startup' })).toBe('{}')
    for (const source of ['compact', 'resume', 'clear', 'fork']) {
      const output = await command('codex', 'SessionStart', { source })
      expect(JSON.parse(output)).toEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: rules.text } })
      expect(events.at(-1)).toMatchObject({ source, delivered: true, hookObserved: true, evidence: 'hook' })
    }
  })
  test('AGY SessionStart uses systemMessage, PreInvocation ephemeralMessage and no reset', async () => {
    expect(JSON.parse(await command('agy', 'SessionStart', { conversationId: 'first' }))).toEqual({ injectSteps: [{ systemMessage: { systemMessage: rules.text } }] })
    expect(JSON.parse(await command('agy', 'PreInvocation', { conversationId: 'first', source: 'compact' }))).toEqual({ injectSteps: [{ ephemeralMessage: rules.text }] })
    expect(events.at(-1)).toMatchObject({ source: 'startup', evidence: 'invocation', hookObserved: false })
    await command('agy', 'SessionStart', { conversationId: 'second' })
    expect(events.at(-1).source).toBe('clear')
    await command('agy', 'SessionStart', { conversationId: 'second' })
    expect(events.at(-1).source).toBe('startup')
  })
  for (const provider of ['claude', 'codex', 'agy', 'opencode']) {
    const event = provider === 'opencode' ? 'RulesTransform' : 'SessionStart'
    test(`${provider}: bad token, descriptor token, stale instance and missing cache cannot assert delivery`, async () => {
      expect((await request(provider, event, {}, { 'x-jerico-event-token': 'bad' })).status).toBe(403)
      expect((await request(provider, event, {}, { 'x-jerico-event-token': '', 'x-jerico-hook-token': 'shared' })).status).toBe(403)
      expect((await request(provider, event, {}, { 'x-jerico-panel-instance-id': '6' })).status).toBe(409)
      expect(events).toHaveLength(0)
      setPanelRules(provider, null)
      expect(await (await request(provider, event, { source: 'compact' })).json()).toEqual({})
      await new Promise(r => setTimeout(r, 5))
      expect(events.at(-1).delivered).toBe(false)
    })
  }
  test('rules helper prints nothing on HTTP failure and exits zero', async () => {
    expect(await command('agy', 'SessionStart', {}, 'bad')).toBe('')
    expect(events).toHaveLength(0)
  })
  test('OpenCode transform fetches the current rules each request, compact reports reset without claiming delivery', async () => {
    process.env.BRIDGE_PANEL_ID = 'opencode'; process.env.BRIDGE_PANEL_EVENT_TOKEN = 'scoped-opencode'
    const output = { system: ['native'] }
    await plugin['experimental.chat.system.transform']({ sessionID: 'oc-session' }, output)
    expect(output.system).toEqual(['native', rules.text])
    expect(events.at(-1)).toMatchObject({ source: 'startup', delivered: true, hookObserved: true })
    await plugin.event({ event: { type: 'session.compacted', properties: { sessionID: 'oc-session' } } })
    expect(events.at(-1)).toMatchObject({ source: 'compact', delivered: false, hookObserved: false })
    setPanelRules('opencode', { ...rules, text: `${rules.text}\nNew current rules` })
    const next = { system: [] }
    await plugin['experimental.chat.system.transform']({ sessionID: 'oc-session' }, next)
    expect(next.system).toEqual([`${rules.text}\nNew current rules`])
    process.env.BRIDGE_PANEL_EVENT_TOKEN = 'bad'
    const failed = { system: ['native'] }
    await plugin['experimental.chat.system.transform']({ sessionID: 'oc-session' }, failed)
    expect(failed.system).toEqual(['native'])
  })
  test('queued turn records delivery only on a matching current-instance successful write, never hook proof', () => {
    armSpawnRulesTurn('agy', 7, rules.text)
    expect(events).toHaveLength(0)
    noteSpawnRulesTurnWritten('agy', 6, rules.text, ws)
    noteSpawnRulesTurnWritten('agy', 7, 'incomplete', ws)
    expect(events).toHaveLength(0)
    noteSpawnRulesTurnWritten('agy', 7, rules.text, ws)
    expect(events.at(-1)).toMatchObject({ delivered: true, evidence: 'pty', hookObserved: false, panelInstanceId: 7 })
    events.length = 0
    armSpawnRulesTurn('agy', 7, rules.text)
    forgetSpawnRulesTurn('agy')
    noteSpawnRulesTurnWritten('agy', 7, rules.text, ws)
    expect(events).toHaveLength(0)
  })
  test('Codex seeds only the exact managed handler with a finite context limit and preserves foreign distrust', async () => {
    const handler = codexRulesHandler()
    expect(handler.additionalContextLimit).toBeGreaterThan(rules.text.length)
    expect(isOurCodexHandler('SessionStart', handler)).toBe(false)
    expect(buildCodexRulesArgs().join(' ')).toContain('hooks.SessionStart=')
    expect(isOurCodexHandler('PreToolUse', handler)).toBe(false)
    expect(isOurCodexHandler('SessionStart', { ...handler, command: handler.command + '; echo unsafe' })).toBe(false)
    const hooksPath = path.join(dir, 'hooks.json')
    const configPath = path.join(dir, 'config.toml')
    process.env.JERICO_CODEX_CONFIG_PATH = configPath
    process.env.JERICO_CODEX_TRUST_LEDGER_PATH = path.join(dir, 'ledger.json')
    writeFileSync(hooksPath, spliceCodexBlock('{}').content)
    await seedCodexTrust(hooksPath)
    const config = readFileSync(configPath, 'utf8')
    writeFileSync(configPath, config + 'enabled = false\n')
    await seedCodexTrust(hooksPath)
    expect(readFileSync(configPath, 'utf8')).toContain('enabled = false')
    expect(config).toContain(CODEX_RULES_FLAGS_KEY)
    expect(JSON.parse(readFileSync(hooksPath, 'utf8')).hooks.SessionStart).toBeUndefined()
    expect(config).toContain(computeCodexHookHash('SessionStart', undefined, handler))
  })
})
