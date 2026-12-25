import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// No child is launched: the hook stops the handler immediately before manager.spawn.
const realInstall = { ...require('../hooks/install.js') }
mock.module('../hooks/install.js', () => ({ ...realInstall, prepareHookTargetForSpawn: async () => 'already-present' }))
const { PtyManager } = await import('../pty/manager.js')
const { SimulatorManager } = await import('../simulator/manager.js')
const { __test_handleMessage, __test_setCachedAgents, __test_ensureAgyMcpConfig } = await import('../ws/client.js')
const originalHome = process.env.HOME
const originalTmp = process.env.TMPDIR
const originalProfile = process.env.BRIDGE_PROFILE
let home: string
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-diag-')); process.env.HOME = home; process.env.TMPDIR = home; process.env.BRIDGE_PROFILE = 'mcp-diag' })
afterEach(() => { if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome; if (originalTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = originalTmp; if (originalProfile === undefined) delete process.env.BRIDGE_PROFILE; else process.env.BRIDGE_PROFILE = originalProfile; fs.rmSync(home, { recursive: true, force: true }) })
afterAll(() => { mock.module('../hooks/install.js', () => ({ ...realInstall })) })

const attempt = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const credential = `jpc1.${Buffer.from(JSON.stringify(['owner','daemon','agent',attempt])).toString('base64url')}.${Buffer.alloc(32, 7).toString('base64url')}`
const sentinel = 'secret-token-/private/sensitive/config'
for (const [provider, mode, reason, error] of [
  ['claude', 'sync', 'binary_unavailable', new Error('mcp.unavailable')],
  ['opencode', 'sync', 'invalid_config', new SyntaxError(sentinel)],
  ['agy', 'reject', 'io_error', Object.assign(new Error(sentinel), { code: 'EACCES' })],
  ['agy', 'sync', 'unexpected', new Error(sentinel)],
] as const) {
  test(`${provider} ${mode} failure logs safely and permits manual spawn`, async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const log = spyOn(console, 'log').mockImplementation(() => {})
    const manager = new PtyManager()
    const stop = new Error('stopped before spawn')
    const setup = () => { if (mode === 'reject') return Promise.reject(error); throw error }
    const frames: unknown[] = []
    const ws = { readyState: 1, send: (data: string) => frames.push(JSON.parse(data)) } as never
    __test_setCachedAgents([{ key: provider, displayName: provider, binaryPath: '/fake/agent', authStatus: 'authenticated', ...(provider === 'opencode' ? { version: '1.15.2' } : {}) }] as never)
    const msg = { type: 'spawn', agentId: 'agent', daemonId: 'daemon', agentKey: provider, cols: 80, rows: 24, spawnAttemptId: attempt, workspaceId: 'workspace', projectId: 'project', cwd: home, role: 'orchestrator', panelCredential: credential }
    const config = { server: 'ws://127.0.0.1:1/ws/daemon', token: 'machine', name: 'test', dutyNativeChannel: 'development' }
    try {
      await expect(__test_handleMessage(msg as never, ws, manager, config as never, new SimulatorManager('daemon'), { mcpSetup: { [provider]: setup }, beforeManagerSpawn: async () => { throw stop } } as never)).rejects.toBe(stop)
      const diagnostics = warn.mock.calls.filter(call => call[0] === '[daemon] mcp.setup.failed')
      expect(diagnostics).toEqual([['[daemon] mcp.setup.failed', { provider, phase: 'config_setup', reason, transport: 'stdio' }]])
      expect(JSON.stringify([...warn.mock.calls, ...log.mock.calls])).not.toContain(sentinel)
      expect(JSON.stringify(diagnostics)).not.toContain('/private')
    } finally { warn.mockRestore(); log.mockRestore() }
  })
}

test('AGY inner config failure emits a single bounded diagnostic', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const configPath = path.join(home, 'mcp-config.json')
  fs.writeFileSync(configPath, `{${sentinel}`)
  try {
    const ok = await __test_ensureAgyMcpConfig({} as never, {} as never, configPath)
    expect(ok).toBe(false)
    expect(warn.mock.calls).toEqual([['[daemon] mcp.setup.failed', { provider: 'agy', phase: 'config_setup', reason: 'invalid_config', transport: 'stdio' }]])
    expect(JSON.stringify(warn.mock.calls)).not.toContain(sentinel)
  } finally { warn.mockRestore() }
})
