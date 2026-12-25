import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { __test_ensureAgyMcpConfig as ensureAgyMcpConfig } from '../ws/client.js'
import type { SpawnContext } from '../pty/manager.js'

let home: string
let configPath: string
let previousHome: string | undefined

const ctx = (projectId: string): SpawnContext => ({
  agentId: `agy-${projectId}`, projectId, workspaceId: 'workspace-1',
  serverUrl: 'https://bridge.test', token: `secret-${projectId}`,
}) as SpawnContext

const manager = (projectId?: string) => ({
  getLivePanels: () => projectId ? [{ agentKey: 'agy', agentId: 'other', projectId }] : [],
}) as never

const read = () => JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, any>

beforeEach(() => {
  previousHome = process.env.HOME
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-agy-mcp-'))
  process.env.HOME = home
  configPath = path.join(home, '.gemini', 'config', 'mcp_config.json')
  delete process.env.BRIDGE_MCP_URL
})

afterEach(() => {
  if (previousHome === undefined) delete process.env.HOME
  else process.env.HOME = previousHome
  fs.rmSync(home, { recursive: true, force: true })
})

test('writes the CLI 1.3 read path and preserves other servers and unknown keys', async () => {
  fs.mkdirSync(path.dirname(configPath), { recursive: true })
  fs.writeFileSync(configPath, JSON.stringify({ arbitrary: { keep: true }, mcpServers: { other: { command: '/bin/true' } } }))
  expect(await ensureAgyMcpConfig(ctx('one'), manager(), configPath)).toBe(true)
  expect(read().arbitrary).toEqual({ keep: true })
  expect(read().mcpServers.other).toEqual({ command: '/bin/true' })
  expect(read().mcpServers.bridge.command).toBeTruthy()
})

test('default path is the CLI read path under an isolated HOME', () => {
  const script = `import { __test_ensureAgyMcpConfig as ensure } from './src/ws/client.ts';
    const ok = await ensure({ agentId: 'agy-one', projectId: 'one', workspaceId: 'workspace-1', serverUrl: 'https://bridge.test', token: 'secret' }, {});
    if (!ok) process.exit(1);`
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: path.resolve(import.meta.dir, '../..'),
    env: { ...process.env, HOME: home },
    encoding: 'utf8', timeout: 5000,
  })
  expect(result.status).toBe(0)
  expect(read().mcpServers.bridge).toBeTruthy()
  expect(fs.existsSync(path.join(home, '.gemini', 'antigravity-cli', 'mcp_config.json'))).toBe(false)
})

test('keeps a symlink and updates its target', async () => {
  const target = path.join(home, 'target.json')
  fs.writeFileSync(target, JSON.stringify({ mcpServers: { other: { command: '/bin/true' } } }))
  fs.mkdirSync(path.dirname(configPath), { recursive: true })
  fs.symlinkSync(target, configPath)
  expect(await ensureAgyMcpConfig(ctx('one'), manager(), configPath)).toBe(true)
  expect(fs.lstatSync(configPath).isSymbolicLink()).toBe(true)
  expect(read().mcpServers.other).toBeTruthy()
  expect(read().mcpServers.bridge).toBeTruthy()
})

test('entry is identity free, including in HTTP mode', async () => {
  for (const url of [undefined, 'https://mcp.test']) {
    if (url) process.env.BRIDGE_MCP_URL = url
    else delete process.env.BRIDGE_MCP_URL
    expect(await ensureAgyMcpConfig(ctx('one'), manager(), configPath)).toBe(true)
    const entry = read().mcpServers.bridge
    const raw = JSON.stringify(entry)
    for (const secret of ['secret-one', 'workspace-1', 'agy-one', 'projectId', 'BRIDGE_TOKEN', 'BRIDGE_PANEL_ID']) {
      expect(raw).not.toContain(secret)
    }
    expect(entry.command).toBeTruthy()
  }
})

test('two projects do not refuse or change the static entry', async () => {
  const [first, second] = await Promise.all([
    ensureAgyMcpConfig(ctx('one'), manager('two'), configPath),
    ensureAgyMcpConfig(ctx('two'), manager('one'), configPath),
  ])
  expect([first, second]).toEqual([true, true])
  const entry = read().mcpServers.bridge
  expect(await ensureAgyMcpConfig(ctx('one'), manager('two'), configPath)).toBe(true)
  expect(read().mcpServers.bridge).toEqual(entry)
})

test('malformed JSON is preserved and setup fails', async () => {
  fs.mkdirSync(path.dirname(configPath), { recursive: true })
  fs.writeFileSync(configPath, '{ malformed')
  expect(await ensureAgyMcpConfig(ctx('one'), manager(), configPath)).toBe(false)
  expect(fs.readFileSync(configPath, 'utf8')).toBe('{ malformed')
})

test('empty and whitespace-only migrated config files are initialized', async () => {
  for (const content of ['', ' \n\t ']) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    fs.writeFileSync(configPath, content)
    expect(await ensureAgyMcpConfig(ctx('one'), manager(), configPath)).toBe(true)
    expect(read().mcpServers.bridge.env).toEqual({ HTTP_MODE: 'false' })
  }
})

test('an already-correct Bridge entry is not rewritten', async () => {
  expect(await ensureAgyMcpConfig(ctx('one'), manager(), configPath)).toBe(true)
  const before = fs.statSync(configPath)
  expect(await ensureAgyMcpConfig(ctx('two'), manager(), configPath)).toBe(true)
  expect(fs.statSync(configPath).ino).toBe(before.ino)
})

test('two daemon processes serialize updates to the same config', async () => {
  fs.mkdirSync(path.dirname(configPath), { recursive: true })
  fs.writeFileSync(configPath, JSON.stringify({ mcpServers: { other: { command: '/bin/true' } } }))
  const lockPath = `${configPath}.bridge.lock`
  fs.writeFileSync(lockPath, String(process.pid))
  const script = `import { __test_ensureAgyMcpConfig as ensure } from './src/ws/client.ts';
    const ok = await ensure({ agentId: 'agy-one', projectId: 'one', workspaceId: 'ws', serverUrl: 'https://bridge.test', token: 'secret' }, {}, ${JSON.stringify(configPath)});
    process.exit(ok ? 0 : 1);`
  const run = () => new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script], {
      cwd: path.resolve(import.meta.dir, '../..'), env: { ...process.env, HOME: home }, stdio: 'ignore',
    })
    child.once('error', reject)
    child.once('exit', code => resolve(code ?? 1))
  })
  const first = run()
  const second = run()
  await new Promise(resolve => setTimeout(resolve, 150))
  fs.unlinkSync(lockPath)
  expect(await Promise.all([first, second])).toEqual([0, 0])
  expect(read().mcpServers.other).toEqual({ command: '/bin/true' })
  expect(read().mcpServers.bridge).toBeTruthy()
})

test('a stale lock from a dead process is recovered', async () => {
  fs.mkdirSync(path.dirname(configPath), { recursive: true })
  const lockPath = `${configPath}.bridge.lock`
  fs.writeFileSync(lockPath, '99999999')
  const old = new Date(Date.now() - 60_000)
  fs.utimesSync(lockPath, old, old)
  expect(await ensureAgyMcpConfig(ctx('one'), manager(), configPath)).toBe(true)
  expect(fs.existsSync(lockPath)).toBe(false)
})

test('a competing user edit before rename is preserved and setup fails closed', async () => {
  fs.mkdirSync(path.dirname(configPath), { recursive: true })
  fs.writeFileSync(configPath, JSON.stringify({ mcpServers: { old: { command: 'old' } } }))
  const originalWrite = fs.writeFileSync.bind(fs)
  let injected = false
  const writeSpy = spyOn(fs, 'writeFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, data: string, options?: unknown) => {
    if (!injected && String(file).startsWith(`${configPath}.tmp.`)) {
      injected = true
      originalWrite(configPath, JSON.stringify({ mcpServers: { old: { command: 'old' }, user: { command: 'user' } } }))
    }
    return originalWrite(file, data, options as never)
  }) as typeof fs.writeFileSync)
  try {
    expect(await ensureAgyMcpConfig(ctx('one'), manager(), configPath)).toBe(false)
  } finally { writeSpy.mockRestore() }
  expect(injected).toBe(true)
  expect(read().mcpServers.user).toEqual({ command: 'user' })
  expect(read().mcpServers.bridge).toBeUndefined()
})

test('legacy Bridge identity is removed while other servers survive', async () => {
  const legacy = path.join(home, '.gemini', 'antigravity-cli', 'mcp_config.json')
  fs.mkdirSync(path.dirname(legacy), { recursive: true })
  fs.writeFileSync(legacy, JSON.stringify({ otherKey: 7, mcpServers: {
    other: { command: '/bin/true' }, bridge: {
      command: 'bridge-mcp', description: 'Bridge MCP server',
      env: { BRIDGE_TOKEN: 'old-secret', BRIDGE_PANEL_ID: 'old-panel' },
    },
  } }))
  expect(await ensureAgyMcpConfig(ctx('one'), manager(), configPath)).toBe(true)
  const cleaned = JSON.parse(fs.readFileSync(legacy, 'utf8'))
  expect(cleaned).toEqual({ otherKey: 7, mcpServers: { other: { command: '/bin/true' } } })
})

test('historical bundle and HTTP Bridge entries are recognized for cleanup', async () => {
  const legacy = path.join(home, '.gemini', 'antigravity-cli', 'mcp_config.json')
  fs.mkdirSync(path.dirname(legacy), { recursive: true })
  for (const bridge of [
    { command: '/repo/packages/mcp-server/dist/index.cjs', description: 'Bridge MCP server' },
    { type: 'http', url: 'https://bridge.test/mcp/workspace/project',
      headers: { Authorization: 'Bearer old-secret', 'x-panel-id': 'old-panel' },
      description: 'Bridge MCP server' },
  ]) {
    fs.writeFileSync(legacy, JSON.stringify({ mcpServers: { bridge, other: { command: '/bin/true' } } }))
    expect(await ensureAgyMcpConfig(ctx('one'), manager(), configPath)).toBe(true)
    expect(JSON.parse(fs.readFileSync(legacy, 'utf8')).mcpServers).toEqual({ other: { command: '/bin/true' } })
  }
})

test('malformed legacy config does not prevent current MCP setup', async () => {
  const legacy = path.join(home, '.gemini', 'antigravity-cli', 'mcp_config.json')
  fs.mkdirSync(path.dirname(configPath), { recursive: true })
  fs.mkdirSync(path.dirname(legacy), { recursive: true })
  fs.writeFileSync(configPath, '{}')
  fs.writeFileSync(legacy, '{ not json')
  const warning = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    expect(await ensureAgyMcpConfig(ctx('one'), manager(), configPath)).toBe(true)
    expect(warning).toHaveBeenCalledWith('[daemon] agy.mcp.legacy_cleanup.failed', { reason: 'malformed_json' })
    expect(JSON.stringify(warning.mock.calls)).not.toContain('secret-one')
  } finally { warning.mockRestore() }
  expect(read().mcpServers.bridge).toBeTruthy()
  expect(fs.readFileSync(legacy, 'utf8')).toBe('{ not json')
})

test('user-owned legacy bridge server with BRIDGE_FOO environment survives', async () => {
  const legacy = path.join(home, '.gemini', 'antigravity-cli', 'mcp_config.json')
  const userEntry = { command: '/usr/local/bin/hue-mcp', description: 'Hue lights', env: { BRIDGE_FOO: 'private-value' } }
  fs.mkdirSync(path.dirname(legacy), { recursive: true })
  fs.writeFileSync(legacy, JSON.stringify({ mcpServers: { bridge: userEntry } }))
  expect(await ensureAgyMcpConfig(ctx('one'), manager(), configPath)).toBe(true)
  expect(JSON.parse(fs.readFileSync(legacy, 'utf8')).mcpServers.bridge).toEqual(userEntry)
})

test('a user-owned legacy server named bridge is preserved', async () => {
  const legacy = path.join(home, '.gemini', 'antigravity-cli', 'mcp_config.json')
  fs.mkdirSync(path.dirname(legacy), { recursive: true })
  fs.writeFileSync(legacy, JSON.stringify({ mcpServers: { bridge: { command: '/bin/user-tool' } } }))
  expect(await ensureAgyMcpConfig(ctx('one'), manager(), configPath)).toBe(true)
  expect(JSON.parse(fs.readFileSync(legacy, 'utf8')).mcpServers.bridge).toEqual({ command: '/bin/user-tool' })
})

test('legacy symlink to current config is never deleted or rewritten as legacy', async () => {
  const legacy = path.join(home, '.gemini', 'antigravity-cli', 'mcp_config.json')
  fs.mkdirSync(path.dirname(legacy), { recursive: true })
  fs.mkdirSync(path.dirname(configPath), { recursive: true })
  fs.symlinkSync(configPath, legacy)
  expect(await ensureAgyMcpConfig(ctx('one'), manager(), configPath)).toBe(true)
  expect(fs.lstatSync(legacy).isSymbolicLink()).toBe(true)
  expect(read().mcpServers.bridge).toBeTruthy()
})
