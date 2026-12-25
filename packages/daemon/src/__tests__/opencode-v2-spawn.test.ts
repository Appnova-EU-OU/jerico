import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// OpenCode v2 spawn contract: argv and env are asserted on what actually reaches node-pty,
// through the real spawn handler and the real PtyManager.
const home = mkdtempSync(path.join(os.tmpdir(), 'opencode-v2-spawn-'))
const originalHome = process.env.HOME
const originalProfile = process.env.BRIDGE_PROFILE
const originalMcpUrl = process.env.BRIDGE_MCP_URL
const originalConfigDir = process.env.OPENCODE_CONFIG_DIR
process.env.HOME = home
process.env.BRIDGE_PROFILE = 'testprofile'
const project = path.join(home, 'project')
mkdirSync(project)

const spawned: Array<{ binary: string; args: string[]; env: Record<string, string> }> = []
const originalNodePty = { ...require('node-pty') }

class FakePty extends EventEmitter {
  pid = 4242
  write(): void {}
  resize(): void {}
  kill(): void {}
  destroy(): void {}
  onData(handler: (data: string) => void): void { this.on('data', handler) }
  onExit(handler: (event: { exitCode: number | null; signal: string | null }) => void): void { this.on('exit', handler) }
}

mock.module('node-pty', () => ({
  ...originalNodePty,
  spawn: (binary: string, args: string[], opts: { env: Record<string, string> }) => {
    spawned.push({ binary, args: [...args], env: { ...opts.env } })
    return new FakePty()
  },
}))

const { PtyManager } = await import('../pty/manager.js')
const { SimulatorManager } = await import('../simulator/manager.js')
const { __test_handleMessage, __test_setCachedAgents, __test_setCachedAgentModels, buildReadyCapabilities } = await import('../ws/client.js')
const { governedSpawnRefusal, rulesHookProviders } = await import('../hooks/platform-support.js')
const { getOpenCodeConfigDir } = await import('../profile.js')

afterAll(() => {
  mock.module('node-pty', () => originalNodePty)
  __test_setCachedAgents([])
  __test_setCachedAgentModels('opencode', undefined)
  for (const [key, value] of [
    ['HOME', originalHome], ['BRIDGE_PROFILE', originalProfile],
    ['BRIDGE_MCP_URL', originalMcpUrl], ['OPENCODE_CONFIG_DIR', originalConfigDir],
  ] as const) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(home, { recursive: true, force: true })
})

let warn: ReturnType<typeof spyOn>
let sequence = 0

beforeEach(() => {
  spawned.length = 0
  process.env.BRIDGE_MCP_URL = 'http://127.0.0.1:1'
  process.env.OPENCODE_CONFIG_DIR = '/tmp/must-not-leak'
  warn = spyOn(console, 'warn')
  __test_setCachedAgentModels('opencode', undefined)
})

afterEach(() => { warn.mockRestore() })

const MODEL = 'anthropic/claude-sonnet-4-5'

async function spawnOpencode(options: {
  version?: string
  model?: string
  role?: string
  workspace?: boolean
  mcpFails?: boolean
}) {
  const manager = new PtyManager()
  const simulator = new SimulatorManager('daemon-1')
  const frames: any[] = []
  const ws = { readyState: 1, send: (wire: string) => frames.push(JSON.parse(wire)) } as never
  __test_setCachedAgents([{ key: 'opencode', displayName: 'OpenCode', binaryPath: '/bin/sh', authStatus: 'ok', version: options.version }] as any)
  const agentId = `oc-${++sequence}`
  await __test_handleMessage({
    type: 'spawn', agentId, daemonId: 'daemon-1', agentKey: 'opencode', cols: 80, rows: 24,
    spawnAttemptId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    ...(options.workspace === false ? {} : { workspaceId: 'ws1', projectId: 'pr1', cwd: project, panelCredential: 'fixture' }),
    ...(options.model ? { model: options.model } : {}),
    ...(options.role ? { role: options.role } : {}),
  } as any, ws, manager, { serverUrl: 'http://127.0.0.1:1', token: 'fixture' } as any, simulator,
  options.mcpFails ? { mcpSetup: { opencode: () => { throw new Error('mcp_setup_boom') } } } : undefined)
  const call = spawned.at(-1)
  return {
    frames,
    args: call?.args,
    env: call?.env,
    config: call ? JSON.parse(call.env.OPENCODE_CONFIG_CONTENT!) : undefined,
  }
}

const warnings = (): string => warn.mock.calls.map(call => String(call[0])).join('\n')

describe('OpenCode v2 spawn', () => {
  test('model goes into the config, argv carries --standalone and never -m', async () => {
    const { args, env, config } = await spawnOpencode({ version: 'opencode v2.0.20', model: MODEL })
    expect(args).toContain('--standalone')
    expect(args).not.toContain('-m')
    expect(args).not.toContain(MODEL)
    expect(config.model).toBe(MODEL)
    expect(config.permission).toBe('allow')
    expect(config.mcp.bridge.url).toBe('http://127.0.0.1:1/mcp/ws1/pr1')
    expect(env!.OPENCODE_CONFIG_DIR).toBeUndefined()
  })

  test('MCP setup failure still delivers permission and model', async () => {
    const { args, env, config, frames } = await spawnOpencode({ version: 'opencode v2.0.20', model: MODEL, mcpFails: true })
    expect(args).toEqual(['--standalone'])
    expect(config).toEqual({ permission: 'allow', model: MODEL })
    expect(env!.OPENCODE_CONFIG_DIR).toBeUndefined()
    expect(frames.find(frame => frame.type === 'mcp_status')?.mcpConfigured).toBe(false)
  })

  test('without a workspace the model is still delivered', async () => {
    const { args, env, config } = await spawnOpencode({ version: 'opencode v2.0.20', model: MODEL, workspace: false })
    expect(args).toEqual(['--standalone'])
    expect(config).toEqual({ permission: 'allow', model: MODEL })
    expect(env!.OPENCODE_CONFIG_DIR).toBeUndefined()
  })

  test('the stdio MCP config keeps its environment next to the model', async () => {
    delete process.env.BRIDGE_MCP_URL
    const { args, config } = await spawnOpencode({ version: 'opencode v2.0.20', model: MODEL })
    expect(args).toEqual(['--standalone'])
    expect(config.model).toBe(MODEL)
    expect(config.permission).toBe('allow')
    expect(config.mcp.bridge.type).toBe('local')
    expect(config.mcp.bridge.environment.BRIDGE_PROJECT_ID).toBe('pr1')
    expect(config.mcp.bridge.environment.BRIDGE_WORKSPACE_ID).toBe('ws1')
    expect(config.mcp.bridge.environment.BRIDGE_PANEL_ID).toBeDefined()
  })

  test('without a model there is no model key', async () => {
    const { args, config } = await spawnOpencode({ version: 'opencode v2.0.20' })
    expect(args).toEqual(['--standalone'])
    expect('model' in config).toBe(false)
    expect(config.permission).toBe('allow')
  })

  test('an unknown version takes the v2 path and warns', async () => {
    for (const version of [undefined, 'opencode (dev build)']) {
      const { args, env, config } = await spawnOpencode({ version, model: MODEL })
      expect(args).toEqual(['--standalone'])
      expect(config.model).toBe(MODEL)
      expect(env!.OPENCODE_CONFIG_DIR).toBeUndefined()
    }
    expect(warnings()).toContain('opencode.version.unknown')
  })

  test('a model missing from the last known list warns and still spawns', async () => {
    __test_setCachedAgentModels('opencode', ['openai/gpt-5'])
    const { config } = await spawnOpencode({ version: 'opencode v2.0.20', model: MODEL })
    expect(config.model).toBe(MODEL)
    expect(warnings()).toContain('pty.spawn.model.not_listed')
  })

  test('a listed model or an unknown list does not warn', async () => {
    await spawnOpencode({ version: 'opencode v2.0.20', model: MODEL })
    __test_setCachedAgentModels('opencode', [MODEL])
    await spawnOpencode({ version: 'opencode v2.0.20', model: MODEL })
    expect(warnings()).not.toContain('pty.spawn.model.not_listed')
  })

  test('an orchestrator spawn is refused with a clear reason', async () => {
    const { args, frames } = await spawnOpencode({ version: 'opencode v2.0.20', role: 'orchestrator' })
    expect(args).toBeUndefined()
    expect(JSON.stringify(frames)).toContain('OpenCode v2')
    expect(warnings()).toContain('spawn.governed_mode_refused')
    expect(warn.mock.calls.some(call => JSON.stringify(call[1] ?? {}).includes('opencode v2.0.20'))).toBe(true)
  })
})

describe('OpenCode v1 spawn is unchanged', () => {
  test('-m on argv, no --standalone, no model in config, OPENCODE_CONFIG_DIR set', async () => {
    const { args, env, config } = await spawnOpencode({ version: '1.15.2', model: MODEL })
    expect(args).toEqual(['-m', MODEL])
    expect('model' in config).toBe(false)
    expect(env!.OPENCODE_CONFIG_DIR).toBe(getOpenCodeConfigDir())
  })

  test('an orchestrator spawn is still allowed', async () => {
    const { args } = await spawnOpencode({ version: '1.15.2', role: 'orchestrator' })
    expect(args).toEqual([])
  })
})

describe('OpenCode version and capability decision', () => {
  test('opencodeMajor parses the detected version strings', async () => {
    const { opencodeMajor, usesOpencodeStandalone } = await import('../pty/opencode-version.js')
    const table: Array<[string | undefined, number | undefined, boolean]> = [
      ['opencode v2.0.20', 2, true],
      ['v2.4.3', 2, true],
      ['2.0.0', 2, true],
      ['opencode 3.1.0-beta.1', 3, true],
      ['1.15.2', 1, false],
      ['opencode v1.0.0', 1, false],
      ['0.15.31', 0, false],
      ['opencode (dev build)', undefined, true],
      ['0.0.0-dev-feature-202612010000', undefined, true],
      ['opencode v0.0.0', undefined, true],
      ['0.0.1', 0, false],
      ['0.1.0', 0, false],
      ['', undefined, true],
      [undefined, undefined, true],
    ]
    for (const [version, major, standalone] of table) {
      expect([version, opencodeMajor(version)]).toEqual([version, major])
      expect([version, usesOpencodeStandalone(version)]).toEqual([version, standalone])
    }
  })

  test('withOpencodeModel merges into an object and degrades instead of throwing', async () => {
    const { withOpencodeModel } = await import('../pty/opencode-version.js')
    expect(JSON.parse(withOpencodeModel('{"permission":"allow","mcp":{"bridge":{}}}', MODEL)))
      .toEqual({ permission: 'allow', mcp: { bridge: {} }, model: MODEL })
    for (const broken of ['not json', '', 'null', '[]', '"text"', '42']) {
      expect(JSON.parse(withOpencodeModel(broken, MODEL))).toEqual({ permission: 'allow', model: MODEL })
    }
    expect(warnings()).toContain('opencode.config.model_merge_fallback')
  })

  test('rules hook providers include opencode for v1 only', () => {
    expect(rulesHookProviders('darwin', '1.15.2')).toEqual(['codex', 'agy', 'opencode'])
    expect(rulesHookProviders('darwin', 'opencode v2.0.20')).toEqual(['codex', 'agy'])
    expect(rulesHookProviders('darwin', undefined)).toEqual(['codex', 'agy'])
    expect(rulesHookProviders('win32', '1.15.2')).toEqual(['opencode'])
    expect(rulesHookProviders('win32', 'opencode v2.0.20')).toEqual([])
  })

  test('ready capabilities use the detected version', () => {
    const duty = { version: 1 as const, providers: {} }
    expect(buildReadyCapabilities(duty, { platform: 'darwin', opencodeVersion: 'opencode v2.0.20' }).rulesHooksV1?.providers).toEqual(['codex', 'agy'])
    expect(buildReadyCapabilities(duty, { platform: 'darwin', opencodeVersion: '1.15.2' }).rulesHooksV1?.providers).toEqual(['codex', 'agy', 'opencode'])
  })

  test('governed refusal covers OpenCode v2 on every platform, not v1', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const reason = governedSpawnRefusal('opencode', 'orchestrator', platform, 'opencode v2.0.20')
      expect(reason).toContain('OpenCode v2')
      expect(reason).toContain('worker panel')
      expect(governedSpawnRefusal('opencode', 'developer', platform, 'opencode v2.0.20')).toBeNull()
      expect(governedSpawnRefusal('opencode', 'orchestrator', platform, '1.15.2')).toBeNull()
      expect(governedSpawnRefusal('claude', 'orchestrator', platform, 'opencode v2.0.20')).toBeNull()
    }
  })

  test('the Windows refusal for codex and agy still allows OpenCode v1', () => {
    for (const agent of ['codex', 'agy']) {
      expect(governedSpawnRefusal(agent, 'orchestrator', 'win32')).toContain('Use Claude (or OpenCode v1) for the orchestrator')
    }
  })
})
