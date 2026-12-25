import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parse } from 'smol-toml'
import * as install from '../hooks/install.js'
import '../hooks/block.js'
import { buildCodexRulesArgs } from '../hooks/rules-script.js'
import { computeCodexHookHash } from '../hooks/codex-hash.js'
import { buildClaudeDeliverySettings } from '../pty/agents.js'
import { handleAgentHookRequest } from '../hooks/receiver.js'
import { CODEX_HEALTHY_MODEL_TRANSCRIPT } from '../__fixtures__/codex-v0.163.0-healthy-response.js'
import { CODEX_HOOKS_REVIEW_TRANSCRIPT } from '../__fixtures__/codex-v0.163.0-hooks-review.js'

let home: string
let saved: NodeJS.ProcessEnv
beforeEach(() => {
  saved = { ...process.env }
  home = mkdtempSync(path.join(tmpdir(), 'jerico-process-hooks-'))
  process.env.HOME = home
  process.env.BRIDGE_PROFILE = 'test'
  for (const k of Object.keys(process.env)) if (k.startsWith('JERICO_') || ['BRIDGE_PANEL_ID', 'BRIDGE_PANEL_INSTANCE_ID', 'BRIDGE_PANEL_EVENT_TOKEN', 'BRIDGE_HOOK_DESCRIPTOR'].includes(k)) delete process.env[k]
  for (const p of ['.claude/settings.json', '.codex/hooks.json', '.codex/config.toml', '.gemini/config/hooks.json']) {
    const file = path.join(home, p); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, p.endsWith('.toml') ? '# user config\n' : '{}\n')
  }
})
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved) })

// Fallback exercises the actual pre-migration spawn installer on the red baseline.
async function prepare(target: 'claude' | 'codex' | 'agy') {
  return ((install as any).prepareHookTargetForSpawn ?? install.assertHookBlock)(target, 'linux')
}
for (const target of ['claude', 'codex', 'agy'] as const) test(`${target}: spawning never changes shared hooks, config or trust`, async () => {
  const files = ['.claude/settings.json', '.codex/hooks.json', '.codex/config.toml', '.gemini/config/hooks.json']
  const before = files.map(p => readFileSync(path.join(home, p), 'utf8'))
  await prepare(target)
  expect(files.map(p => readFileSync(path.join(home, p), 'utf8'))).toEqual(before)
  expect(existsSync(path.join(home, '.codex/.jerico-codex-trust.json'))).toBe(false)
  expect(existsSync(path.join(home, '.jerico/hooks/jerico-hook.sh'))).toBe(false)
})

test('Claude settings carry Stop with process source and its scoped credential', () => {
  const settings = JSON.parse(buildClaudeDeliverySettings({ url: 'http://127.0.0.1:1/hooks', agentId: 'panel', instanceId: 7, eventToken: 'token' }))
  expect(settings.hooks.Stop?.[0].hooks[0].command).toContain('x-jerico-hook-source: process')
  expect(settings.hooks.Stop?.[0].hooks[0].command).toContain('x-jerico-event-token: token')
})

test('Codex carries SessionStart and Stop and exact inline trust without shared state', () => {
  const args = buildCodexRulesArgs()
  const merged = Object.assign({}, ...args.filter((_, i) => i % 2 === 1).map(s => (parse(s) as any).hooks))
  for (const [event, key] of [['SessionStart', 'session_start'], ['Stop', 'stop']]) {
    const handler = merged[event]?.[0].hooks[0]
    expect(handler).toBeDefined()
    expect(merged.state?.[`/<session-flags>/config.toml:${key}:0:0`]?.trusted_hash).toBe(computeCodexHookHash(event, undefined, handler))
  }
  expect(args.join(' ')).not.toContain('--dangerously-bypass-hook-trust')
})

test('profile helpers are write-if-different and agy directory contains only hook config', async () => {
  await prepare('agy')
  const file = path.join(home, '.jerico/profiles/test/agy/.agents/hooks.json')
  expect(existsSync(file)).toBe(true)
  const before = statSync(file)
  const helpers = ['jerico-hook.sh', 'jerico-rules-hook.sh'].map(name => path.join(home, '.jerico/profiles/test/hooks', name))
  const helperStats = helpers.map(file => statSync(file))
  await prepare('agy')
  for (const [index, file] of helpers.entries()) {
    expect(statSync(file).ino).toBe(helperStats[index]!.ino)
    expect(statSync(file).mtimeMs).toBe(helperStats[index]!.mtimeMs)
  }
  expect(statSync(file).ino).toBe(before.ino)
  expect(statSync(file).mtimeMs).toBe(before.mtimeMs)
  const hooks = JSON.parse(readFileSync(file, 'utf8')).jerico
  for (const event of ['Stop', 'SessionStart', 'PreInvocation']) expect(hooks[event][0].command).toContain('/profiles/test/hooks/')
})

for (const provider of ['claude', 'codex', 'agy', 'opencode']) test(`${provider}: legacy and nested Stop cannot end a process-hook panel`, async () => {
  const events: any[] = []
  const server = createServer((req, res) => void handleAgentHookRequest(req, res, {
    manager: {
      getLiveHookTarget: () => ({ agentId: 'panel', agentKey: provider, instanceId: 7, processHooks: true, pid: process.pid }),
      getPanelEventToken: () => 'scoped',
    } as never,
    expectedToken: 'shared', ws: { readyState: 1, send: (data: string, cb: () => void) => { events.push(JSON.parse(data)); cb() } } as never,
  }))
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  try {
    const url = `http://127.0.0.1:${(server.address() as any).port}/hooks`
    const headers = { 'content-type': 'application/json', 'x-jerico-hook-protocol': 'jerico-agent-hook', 'x-jerico-hook-protocol-version': '1', 'x-jerico-agent-id': 'panel', 'x-jerico-panel-instance-id': '7' }
    const post = (extra: Record<string, string>) => fetch(url, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify({ hook_event_name: 'Stop', session_id: 'session' }) })
    // Both the global hook in the root CLI and a nested CLI inherit descriptor identity.
    for (let i = 0; i < 2; i++) expect(await (await post({ 'x-jerico-hook-token': 'shared' })).json()).toMatchObject({ ignored: 'legacy_hook' })
    expect(events).toHaveLength(0)
    expect((await post({ 'x-jerico-hook-source': 'process', 'x-jerico-event-token': 'wrong' })).status).toBe(403)
    if (provider === 'opencode') {
      // Its config dir is inherited, so a nested plugin must also prove its root PID.
      await post({ 'x-jerico-hook-source': 'process', 'x-jerico-event-token': 'scoped', 'x-jerico-hook-pid': String(process.pid + 1) })
      expect(events).toHaveLength(0)
    }
    expect((await post({ 'x-jerico-hook-source': 'process', 'x-jerico-event-token': 'scoped', 'x-jerico-hook-pid': String(process.pid) })).status).toBe(202)
    expect(events).toHaveLength(1)
  } finally { server.closeAllConnections(); server.close() }
})

test('Codex silence preserves spawn delivery; liveness starts only on the first submitted turn', async () => {
  const liveness = await import('../hooks/codex-hook-liveness.js')
  const { expectCodexHook, noteCodexHookOutput, noteCodexHookObserved, forgetCodexHookLiveness } = liveness
  const messages: any[] = []
  const ws = { readyState: 1, send: (data: string) => messages.push(JSON.parse(data)) } as never
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  jest.useFakeTimers()
  try {
    expectCodexHook('idle', 7, () => ws)
    jest.advanceTimersByTime(16_000)
    expect(messages).toEqual([])
    expect(warn).not.toHaveBeenCalled()
    ;(liveness as any).noteCodexTurnSubmitted('idle', 6)
    jest.advanceTimersByTime(16_000)
    expect(warn).not.toHaveBeenCalled()
    ;(liveness as any).noteCodexTurnSubmitted('idle', 7)
    jest.advanceTimersByTime(14_999)
    expect(warn).not.toHaveBeenCalled()
    jest.advanceTimersByTime(1)
    expect(warn).toHaveBeenCalledWith('[daemon] codex.hook.not_observed', expect.anything())
    expect(messages).toEqual([])
    // Positive evidence still invalidates delivery after the diagnostic timeout.
    noteCodexHookOutput('idle', 7, "Hooks need review\n3. Continue without trusting (hooks won't run)", ws)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ hookUnavailable: true, delivered: false, hookObserved: false })
    expectCodexHook('live', 7, () => ws)
    noteCodexHookObserved('live', 7)
    ;(liveness as any).noteCodexTurnSubmitted('live', 7)
    warn.mockClear()
    jest.advanceTimersByTime(16_000)
    expect(warn).not.toHaveBeenCalled()
  } finally {
    for (const id of ['idle', 'live']) forgetCodexHookLiveness(id)
    jest.useRealTimers()
    warn.mockRestore()
  }
})

test('Codex observed SessionStart retires untrust scanning only for its current generation', async () => {
  const { expectCodexHook, noteCodexHookOutput, noteCodexHookObserved, noteCodexTurnSubmitted, forgetCodexHookLiveness } = await import('../hooks/codex-hook-liveness.js')
  const messages: any[] = []
  const ws = { readyState: 1, send: (data: string) => messages.push(JSON.parse(data)) } as never
  try {
    expectCodexHook('healthy', 7, () => ws)
    noteCodexTurnSubmitted('healthy', 7)
    noteCodexHookOutput('healthy', 7, 'The documentation says Hooks need ', ws)
    noteCodexHookObserved('healthy', 7)
    noteCodexHookOutput('healthy', 7, 'review.', ws)
    // Replay the reviewer's genuine native model output after successful startup.
    noteCodexHookOutput('healthy', 7, CODEX_HEALTHY_MODEL_TRANSCRIPT, ws)
    noteCodexTurnSubmitted('healthy', 7)
    noteCodexHookOutput('healthy', 7, CODEX_HEALTHY_MODEL_TRANSCRIPT, ws)
    expect(messages).toEqual([])

    // A replacement generation must still detect its real startup modal;
    // neither the old success nor a late callback may retire the new scan.
    expectCodexHook('healthy', 8, () => ws)
    noteCodexHookObserved('healthy', 7)
    noteCodexHookOutput('healthy', 7, CODEX_HOOKS_REVIEW_TRANSCRIPT, ws)
    expect(messages).toEqual([])
    noteCodexHookOutput('healthy', 8, CODEX_HOOKS_REVIEW_TRANSCRIPT, ws)
    noteCodexHookOutput('healthy', 8, CODEX_HOOKS_REVIEW_TRANSCRIPT, ws)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ panelInstanceId: 8, hookUnavailable: true, delivered: false, hookObserved: false })
  } finally { forgetCodexHookLiveness('healthy') }
})

test('Codex positive untrust is detected across chunks and reported only once', async () => {
  const { expectCodexHook, noteCodexHookOutput, forgetCodexHookLiveness } = await import('../hooks/codex-hook-liveness.js')
  const messages: any[] = []
  const ws = { readyState: 1, send: (data: string) => messages.push(JSON.parse(data)) } as never
  expectCodexHook('untrusted', 7, () => ws)
  noteCodexHookOutput('untrusted', 7, 'hook: SessionStart not ', ws)
  noteCodexHookOutput('untrusted', 7, 'trusted', ws)
  expect(messages[0]).toMatchObject({ delivered: false, hookObserved: false, hookUnavailable: true })
  forgetCodexHookLiveness('untrusted')
  expectCodexHook('modal', 8, () => ws)
  noteCodexHookOutput('modal', 7, 'Hooks need review', ws)
  expect(messages).toHaveLength(1)
  noteCodexHookOutput('modal', 8, '\x1b[1mHooks need ', ws)
  noteCodexHookOutput('modal', 8, 'review\x1b[0m', ws)
  noteCodexHookOutput('modal', 8, "3. Continue without trusting (hooks won't run)", ws)
  expect(messages).toHaveLength(2)
  forgetCodexHookLiveness('modal')
})

test('Stop helper discards the response without creating a temporary file', async () => {
  await prepare('codex')
  const script = readFileSync(path.join(home, '.jerico/profiles/test/hooks/jerico-hook.sh'), 'utf8')
  expect(script).not.toContain('mktemp')
  expect(script).not.toContain('$response')
  expect(script).toContain('--output /dev/null')
})
