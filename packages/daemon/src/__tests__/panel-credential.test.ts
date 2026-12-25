/**
 * Per-panel credential (panelCredentialV1, rules review R1: C1 / F1 / F-01).
 *
 * A panel the server launched with its own credential authenticates its MCP
 * with that credential: the machine-wide daemon token appears neither in the
 * panel's PTY environment nor in any MCP config written for it, so the panel
 * cannot present an identity other than its own. A spawn from a server that
 * issued no credential keeps the daemon token, exactly as before.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs, { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse } from 'smol-toml'

let testHome: string
let originalHome: string | undefined
let originalCodexHome: string | undefined

beforeAll(() => {
  testHome = mkdtempSync(path.join(os.tmpdir(), 'panel-credential-home-'))
  originalHome = process.env['HOME']
  originalCodexHome = process.env['CODEX_HOME']
  delete process.env['CODEX_HOME']
  process.env['HOME'] = testHome
})

afterAll(() => {
  if (originalHome === undefined) delete process.env['HOME']
  else process.env['HOME'] = originalHome
  if (originalCodexHome === undefined) delete process.env['CODEX_HOME']
  else process.env['CODEX_HOME'] = originalCodexHome
  rmSync(testHome, { recursive: true, force: true })
})

const spawnEnvs: Array<Record<string, string>> = []

class FakePty extends EventEmitter {
  constructor(public pid: number) { super() }
  write(): void {}
  resize(): void {}
  kill(): void { this.emit('exit', { exitCode: null, signal: 'SIGTERM' }) }
  destroy(): void {}
  onData(handler: (data: string) => void): void { this.on('data', handler) }
  onExit(handler: (event: { exitCode: number | null; signal: number | string | null }) => void): void { this.on('exit', handler) }
}

// require() returns the real module even while mocked (#505/#552): the only
// safe source both for a partial mock and for undoing it afterwards.
const realNodePty = { ...require('node-pty') }
mock.module('node-pty', () => ({
  ...realNodePty,
  spawn: mock((_binary: string, _args: string[], opts: { env: Record<string, string> }) => {
    spawnEnvs.push(opts.env)
    return new FakePty(4000 + spawnEnvs.length)
  }),
}))
afterAll(() => {
  mock.module('node-pty', () => ({ ...realNodePty }))
})

const { PtyManager } = await import('../pty/manager.js')
const client = await import('../ws/client.js')

const MACHINE_TOKEN = 'machine-wide-daemon-token-secret'
const CREDENTIAL = 'jpc1.cGFuZWwtMQ.this-panels-own-mac'
const ATTEMPT = '11111111-1111-4111-8111-111111111111'

function ctx(over: Record<string, unknown> = {}) {
  return {
    serverUrl: 'https://bridge.test',
    token: MACHINE_TOKEN,
    workspaceId: 'ws-1',
    projectId: 'proj-1',
    agentId: 'panel-1',
    spawnAttemptId: ATTEMPT,
    panelCredential: CREDENTIAL,
    ...over,
  } as never
}

beforeEach(() => {
  spawnEnvs.length = 0
})

describe('the PTY environment', () => {
  test('a panel launched with its own credential gets it, and never the machine token', () => {
    const manager = new PtyManager()
    expect(manager.spawn('panel-1', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, ctx(), ATTEMPT as never)).toBe(true)
    expect(spawnEnvs[0]!['BRIDGE_PANEL_CREDENTIAL']).toBe(CREDENTIAL)
    expect(spawnEnvs[0]!['BRIDGE_TOKEN']).toBeUndefined()
    expect(Object.values(spawnEnvs[0]!)).not.toContain(MACHINE_TOKEN)
  })

  test('project env cannot put the machine token back', () => {
    const manager = new PtyManager()
    manager.spawn('panel-2', 'codex', '/bin/codex', [], 80, 24, () => {}, () => {},
      ctx({ agentId: 'panel-2', projectEnv: { BRIDGE_TOKEN: MACHINE_TOKEN } }), ATTEMPT as never)
    expect(spawnEnvs[0]!['BRIDGE_TOKEN']).toBeUndefined()
    expect(spawnEnvs[0]!['BRIDGE_PANEL_CREDENTIAL']).toBe(CREDENTIAL)
  })

  test('a spawn without a credential (an older server) keeps the machine token', () => {
    const manager = new PtyManager()
    manager.spawn('panel-3', 'codex', '/bin/codex', [], 80, 24, () => {}, () => {},
      ctx({ agentId: 'panel-3', panelCredential: undefined }), ATTEMPT as never)
    expect(spawnEnvs[0]!['BRIDGE_TOKEN']).toBe(MACHINE_TOKEN)
    expect(spawnEnvs[0]!['BRIDGE_PANEL_CREDENTIAL']).toBeUndefined()
  })
})

describe('every MCP config written for the panel', () => {
  const renders: Array<[string, () => string]> = [
    ['claude', () => {
      const args = client.__test_buildClaudeMcpConfigArgs(ctx())
      return fs.readFileSync(args[args.indexOf('--mcp-config') + 1]!, 'utf8')
    }],
    ['codex', () => client.__test_buildCodexMcpConfigArgs(ctx()).join(' ')],
    ['copilot', () => {
      const args = client.__test_buildCopilotMcpConfigArgs(ctx())
      return fs.readFileSync(args[args.indexOf('--additional-mcp-config') + 1]!.slice(1), 'utf8')
    }],
    ['kimi', () => JSON.stringify(client.__test_buildKimiBridgeMcpConfig(ctx()))],
    ['opencode', () => client.__test_buildOpencodeConfigContent(ctx())],
    ['qwen', () => {
      const args = client.__test_buildQwenMcpConfigArgs(ctx())
      return fs.readFileSync(args[args.indexOf('--mcp-config') + 1]!, 'utf8')
    }],
    ['forge', () => client.__test_buildForgeMcpConfig(ctx())],
  ]

  for (const transport of ['stdio', 'http'] as const) {
    for (const [agent, render] of renders) {
      test(`${agent} (${transport}): never the machine token; the credential wherever auth is written`, () => {
        const previous = process.env['BRIDGE_MCP_URL']
        if (transport === 'http') process.env['BRIDGE_MCP_URL'] = 'https://mcp.bridge.test'
        else delete process.env['BRIDGE_MCP_URL']
        try {
          const text = render()
          expect(text).not.toContain(MACHINE_TOKEN)
          if (agent !== 'codex') expect(text).not.toContain('BRIDGE_TOKEN')
          // Codex and stdio claude/opencode configs inherit auth from the PTY env.
          const inheritsFromPty = agent === 'codex' || (transport === 'stdio' && (agent === 'claude' || agent === 'opencode'))
          if (agent === 'codex') {
            expect(text).not.toContain(CREDENTIAL)
            expect(text).not.toContain('BRIDGE_PANEL_CREDENTIAL=')
            expect(text).toContain('mcp_servers.bridge.env_vars=[\"BRIDGE_PANEL_CREDENTIAL\"]')
          }
          if (!inheritsFromPty) expect(text).toContain(CREDENTIAL)
        } finally {
          if (previous === undefined) delete process.env['BRIDGE_MCP_URL']
          else process.env['BRIDGE_MCP_URL'] = previous
        }
      })
    }
  }

  // Review R2 N2. agy reads one shared config for every panel, so it can hold
  // no identity at all; each agy panel's stdio MCP inherits its own credential
  // from the PTY environment (tested above).
  for (const transport of ['stdio', 'http'] as const) {
    test(`agy (${transport}): the shared config never holds a credential or a token`, async () => {
      const previous = process.env['BRIDGE_MCP_URL']
      if (transport === 'http') process.env['BRIDGE_MCP_URL'] = 'https://mcp.bridge.test'
      else delete process.env['BRIDGE_MCP_URL']
      const configPath = path.join(testHome, `agy-${transport}`, 'config', 'mcp_config.json')
      fs.mkdirSync(path.dirname(configPath), { recursive: true })
      try {
        expect(await client.__test_ensureAgyMcpConfig(ctx(), new PtyManager(), configPath)).toBe(true)
        const text = fs.readFileSync(configPath, 'utf8')
        expect(text).toContain('"bridge"')
        for (const secret of [CREDENTIAL, MACHINE_TOKEN, 'BRIDGE_PANEL_CREDENTIAL', 'BRIDGE_TOKEN']) expect(text).not.toContain(secret)
      } finally {
        if (previous === undefined) delete process.env['BRIDGE_MCP_URL']
        else process.env['BRIDGE_MCP_URL'] = previous
      }
    })
  }

  // #874. The fake does what forge 2.13.19 does: it takes the config only as an
  // argument, merges it into .mcp.json and leaves that file readable for everyone.
  for (const [name, over, key, secret] of [
    ['its own credential', {}, 'BRIDGE_PANEL_CREDENTIAL', CREDENTIAL],
    ['the machine token of an older server', { panelCredential: undefined }, 'BRIDGE_TOKEN', MACHINE_TOKEN],
  ] as const) {
    test(`forge: ${name} is in the private file and in no argument`, () => {
      if (process.platform === 'win32') return
      const dir = mkdtempSync(path.join(testHome, 'forge-'))
      const bin = path.join(dir, 'bin')
      const cwd = path.join(dir, 'project')
      const argsFile = path.join(dir, 'args')
      const expectedFile = path.join(dir, 'expected.json')
      fs.mkdirSync(bin)
      fs.mkdirSync(cwd)
      const other = { command: '/bin/echo', args: ['hi'] }
      fs.writeFileSync(path.join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { other } }), { mode: 0o644 })
      fs.writeFileSync(path.join(bin, 'forge'), `#!${process.execPath}
        const fs = require('node:fs')
        const args = process.argv.slice(2)
        fs.appendFileSync(${JSON.stringify(argsFile)}, JSON.stringify(args) + '\\n')
        if (args[1] === 'import') {
          const config = JSON.parse(fs.readFileSync('.mcp.json', 'utf8'))
          Object.assign(config.mcpServers, JSON.parse(args[2]).mcpServers)
          fs.writeFileSync('.mcp.json', JSON.stringify(config))
          fs.chmodSync('.mcp.json', 0o644)
        }`, { mode: 0o755 })
      // A process of its own: bun looks up commands in the PATH that it was started with,
      // so here a real forge would run instead of the fake.
      const run = path.join(dir, 'run.ts')
      fs.writeFileSync(run, `
        const client = await import(${JSON.stringify(path.resolve(import.meta.dir, '../ws/client.ts'))})
        const context = ${JSON.stringify(ctx({ cwd, ...over }))}
        // The expected config is built here, next to the writer: the command depends on this
        // process's argv[1], which other test files in a shared bun process change.
        require('node:fs').writeFileSync(${JSON.stringify(expectedFile)}, client.__test_buildForgeMcpConfig(context))
        process.exit(client.__test_ensureForgeMcpConfig(context) ? 0 : 1)`)
      const done = spawnSync(process.execPath, [run], { cwd: dir, encoding: 'utf8', env: { HOME: testHome, PATH: `${bin}:/usr/bin:/bin` } })
      expect({ status: done.status, log: done.status === 0 ? '' : done.stdout + done.stderr }).toEqual({ status: 0, log: '' })
      const args = fs.readFileSync(argsFile, 'utf8')
      expect(args).toContain('"import"')
      for (const value of [CREDENTIAL, MACHINE_TOKEN]) expect(args).not.toContain(value)
      const file = path.join(cwd, '.mcp.json')
      const written = JSON.parse(fs.readFileSync(file, 'utf8')) as { mcpServers: Record<string, unknown> }
      const full = JSON.parse(fs.readFileSync(expectedFile, 'utf8')) as { mcpServers: { bridge: { env: Record<string, string> } } }
      expect(full.mcpServers.bridge.env[key]).toBe(secret)
      expect(written.mcpServers).toEqual({ other, bridge: full.mcpServers.bridge })
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    }, 60_000)
  }

  test('codex forwards the machine token by name for older servers', () => {
    const text = client.__test_buildCodexMcpConfigArgs(ctx({ panelCredential: undefined })).join(' ')
    expect(text).not.toContain(MACHINE_TOKEN)
    expect(text).not.toContain('BRIDGE_TOKEN=')
    expect(text).toContain('mcp_servers.bridge.env_vars=[\"BRIDGE_TOKEN\"]')
    expect(text).not.toContain('BRIDGE_PANEL_CREDENTIAL=')
  })

  test('codex shell overrides are valid TOML and carry no secret, even without workspace or when MCP building fails', () => {
    for (const context of [ctx(), ctx({ panelCredential: undefined }), undefined, ctx({ serverUrl: undefined })]) {
      const result = client.__test_buildCodexSpawnConfigArgs(context)
      const overrides = result.args.filter(arg => arg.startsWith('shell_environment_policy.set.'))
      expect(overrides).toHaveLength(3)
      for (const name of ['BRIDGE_PANEL_CREDENTIAL', 'BRIDGE_TOKEN', 'BRIDGE_PANEL_EVENT_TOKEN']) {
        const expected = `shell_environment_policy.set.${name}=""`
        expect(overrides.filter(arg => arg === expected)).toHaveLength(1)
        expect((parse(expected).shell_environment_policy as { set: Record<string, string> }).set[name]).toBe('')
      }
      expect(result.args.join(' ')).not.toContain(CREDENTIAL)
      expect(result.args.join(' ')).not.toContain(MACHINE_TOKEN)
      if (!context || (context as { serverUrl?: string }).serverUrl === undefined) expect(result.mcpConfigured).toBe(false)
    }
  })
})
