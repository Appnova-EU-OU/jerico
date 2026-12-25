import { afterAll, expect, mock, test } from 'bun:test'
import { createRequire } from 'node:module'
import path from 'node:path'
import { assertOwnedRunnerHome, writeOwnedRunnerReceipt } from './runner-isolation-guard.mts'

// Resolve and snapshot the real modules before mock.module changes the shared
// Bun module registry. The Electron npm entry is only its JS shim here; this
// does not start the installed application or its native binary.
const requireFromDesktop = createRequire(new URL('../../../../apps/desktop/src/main/ipc-handlers.ts', import.meta.url))
const fs = requireFromDesktop('node:fs') as typeof import('node:fs')
const os = requireFromDesktop('node:os') as typeof import('node:os')
const childProcess = requireFromDesktop('node:child_process') as typeof import('node:child_process')
const http = requireFromDesktop('node:http') as typeof import('node:http')
const https = requireFromDesktop('node:https') as typeof import('node:https')
const net = requireFromDesktop('node:net') as typeof import('node:net')
const dgram = requireFromDesktop('node:dgram') as typeof import('node:dgram')
const realRenameSync = fs.renameSync
const electron = {
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => { handlers.set(name, handler) } },
  shell: { openExternal: async () => {}, showItemInFolder: () => {} },
  app: {
    getVersion: () => 'fixture', isPackaged: false, getAppPath: () => fixtureHome,
    setLoginItemSettings: () => {}, getLoginItemSettings: () => ({ openAtLogin: false }), quit: () => {},
  },
}

const fixtureHome = assertOwnedRunnerHome()
const originalHome = process.env['HOME']
const originalProfile = process.env['BRIDGE_PROFILE']
const originalFetch = globalThis.fetch
const originalUmask = process.umask()
const handlers = new Map<string, (...args: unknown[]) => unknown>()
const deniedCalls: unknown[][] = []
const networkAttempts: unknown[][] = []
const configPaths: string[] = []
let completedTestCount = 0
let deniedSubprocessProbeCount = 0
let deniedNetworkProbeCount = 0
const spawnCalls: { args: string[]; env?: Record<string, string> }[] = []
let spawnResult = { code: 0, stdout: '', stderr: '' }
let failRenamePath = ''

mock.module('electron', () => electron)
mock.module('node:os', () => ({ ...os, default: { ...os, homedir: () => fixtureHome }, homedir: () => fixtureHome }))
mock.module('node:fs', () => {
  const renameSync = (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === failRenamePath) throw Object.assign(new Error('fixture publication failure'), { code: 'EIO' })
    return realRenameSync(from, to)
  }
  return { ...fs, renameSync, default: { ...fs, renameSync } }
})
const denyChild = (...args: unknown[]) => { deniedSubprocessProbeCount++; deniedCalls.push(args); throw new Error('DENIED subprocess') }
const childMock = { ...childProcess, execFile: denyChild, execFileSync: denyChild, execSync: denyChild, spawn: denyChild, spawnSync: denyChild, fork: denyChild }
mock.module('node:child_process', () => ({ ...childMock, default: childMock }))
mock.module('../../../../apps/desktop/src/main/utils/spawn.js', spawnModuleMock)
mock.module('../../../../apps/desktop/src/main/utils/spawn.ts', spawnModuleMock)
const denyNetwork = (moduleName: string) => (...args: unknown[]) => {
  deniedNetworkProbeCount++
  networkAttempts.push([moduleName, ...args])
  throw new Error('DENIED network')
}
for (const moduleName of ['node:http', 'node:https']) mock.module(moduleName, () => ({
  request: denyNetwork(`${moduleName}.request`), get: denyNetwork(`${moduleName}.get`), createServer: denyNetwork(`${moduleName}.createServer`), Server: class { constructor(...args: unknown[]) { denyNetwork(`${moduleName}.Server`)(...args) } },
  default: { request: denyNetwork(`${moduleName}.default.request`), get: denyNetwork(`${moduleName}.default.get`), createServer: denyNetwork(`${moduleName}.default.createServer`), Server: class { constructor(...args: unknown[]) { denyNetwork(`${moduleName}.default.Server`)(...args) } } },
}))
mock.module('node:net', () => ({
  connect: denyNetwork('node:net.connect'), createConnection: denyNetwork('node:net.createConnection'), Socket: class { constructor(...args: unknown[]) { denyNetwork('node:net.Socket')(...args) } },
  default: { connect: denyNetwork('node:net.default.connect'), createConnection: denyNetwork('node:net.default.createConnection'), Socket: class { constructor(...args: unknown[]) { denyNetwork('node:net.default.Socket')(...args) } } },
}))
mock.module('node:tls', () => ({ connect: denyNetwork('node:tls.connect'), default: { connect: denyNetwork('node:tls.default.connect') } }))
mock.module('node:dgram', () => ({ createSocket: denyNetwork('node:dgram.createSocket'), default: { createSocket: denyNetwork('node:dgram.default.createSocket') } }))

function spawnModuleMock() {
  return {
    DAEMON_ACTION_LATCH_TIMEOUT_MS: 1000,
    DAEMON_AUTH_TIMEOUT_MS: 1000,
    DAEMON_HEAL_KEYCHAIN_TIMEOUT_MS: 1000,
    DAEMON_PROBE_KEYCHAIN_TIMEOUT_MS: 1000,
    DAEMON_RESTART_TIMEOUT_MS: 1000,
    DAEMON_START_TIMEOUT_MS: 1000,
    DAEMON_STOP_TIMEOUT_MS: 1000,
    DAEMON_UNLOAD_STOP_TIMEOUT_MS: 1000,
    daemonUninstallTimeoutMs: () => 1000,
    spawnBridgeAgent: async (args: string[], env?: Record<string, string>) => {
      spawnCalls.push({ args: [...args], env: env ? { ...env } : undefined })
      return spawnResult
    },
  }
}

function writeLegacyConfig(): void {
  const legacyDir = path.join(fixtureHome, '.bridge')
  fs.mkdirSync(legacyDir, { recursive: true, mode: 0o700 })
  fs.chmodSync(legacyDir, 0o700)
  fs.writeFileSync(path.join(legacyDir, 'config.json'), JSON.stringify({ server: 'https://fixture.invalid', token: 'fixture-bearer-token', name: 'Fixture' }), { mode: 0o600 })
}

function captureWarnings<T>(run: () => Promise<T>): Promise<{ value: T; output: string }> {
  const originalWarn = console.warn
  let output = ''
  console.warn = (...args: unknown[]) => { output += args.map(String).join(' ') }
  return run().then(value => ({ value, output })).finally(() => { console.warn = originalWarn })
}

test('desktop IPC writes only inside its own fixture and reports migration failures safely', async () => {
  process.umask(0o022)
  expect(process.env['HOME']).toBe(fixtureHome)
  process.env['BRIDGE_PROFILE'] = 'ipc-fixture-safe'
  globalThis.fetch = ((...args: unknown[]) => { networkAttempts.push(args); throw new Error('DENIED network') }) as typeof fetch
  // Validate the actual imported mock exports in this bun:test context before
  // importing IPC code. A harmless denied subprocess call proves the boundary.
  const cp = await import('node:child_process')
  expect(cp.execFile).toBe(denyChild)
  expect(cp.execFileSync).toBe(denyChild)
  expect(cp.spawn).toBe(denyChild)
  expect(cp.default.execFileSync).toBe(denyChild)
  expect(() => cp.execFileSync('denied-inert-probe', [])).toThrow('DENIED subprocess')
  expect(deniedCalls).toHaveLength(1)
  deniedCalls.length = 0
  for (const moduleName of ['node:http', 'node:https']) {
    const guarded = await import(moduleName) as Record<string, any>
    for (const api of ['request', 'get', 'createServer']) expect(() => guarded[api]('inert-denied-probe')).toThrow('DENIED network')
    for (const api of ['request', 'get', 'createServer']) expect(() => guarded.default[api]('inert-denied-probe')).toThrow('DENIED network')
  }
  const guardedNet = await import('node:net')
  expect(() => guardedNet.connect('inert')).toThrow('DENIED network')
  expect(() => guardedNet.default.connect('inert')).toThrow('DENIED network')
  const guardedTls = await import('node:tls')
  expect(() => guardedTls.connect('inert')).toThrow('DENIED network')
  expect(() => guardedTls.default.connect('inert')).toThrow('DENIED network')
  const guardedDgram = await import('node:dgram')
  expect(() => guardedDgram.createSocket('inert')).toThrow('DENIED network')
  expect(() => guardedDgram.default.createSocket('inert')).toThrow('DENIED network')
  expect(networkAttempts.length).toBeGreaterThan(0)
  networkAttempts.length = 0
  expect(globalThis.fetch).not.toBe(originalFetch)
  const nodeOsMock = await import('node:os')
  expect(nodeOsMock.homedir).not.toBe(os.homedir)
  expect(nodeOsMock.homedir()).toBe(fixtureHome)
  const { getConfigPath } = await import('../../../../apps/desktop/src/main/utils/profile.ts')
  const tierPath = path.join(fixtureHome, '.jerico', 'profiles', 'ipc-fixture-safe', 'settings.json')
  configPaths.push(tierPath)
  expect(getConfigPath()).toBe(tierPath)
  const { registerIpcHandlers } = await import('../../../../apps/desktop/src/main/ipc-handlers.ts')
  registerIpcHandlers({} as never)

  expect(getConfigPath()).toBe(tierPath)
  const tierHandler = handlers.get('manage:set-claude-tier')
  expect(tierHandler).toBeDefined()
  expect(await tierHandler?.({}, 'pro')).toEqual({ ok: true })
  expect(fs.statSync(path.dirname(tierPath)).mode & 0o777).toBe(0o700)
  expect(fs.statSync(tierPath).mode & 0o777).toBe(0o600)
  expect(JSON.parse(fs.readFileSync(tierPath, 'utf8'))).toEqual({ claudeTier: 'pro' })

  delete process.env['BRIDGE_PROFILE']
  const migrationPath = path.join(fixtureHome, '.jerico', 'settings.json')
  configPaths.push(migrationPath)
  expect(getConfigPath()).toBe(migrationPath)
  expect(path.relative(fixtureHome, migrationPath).startsWith('..')).toBe(false)
  writeLegacyConfig()
  failRenamePath = migrationPath
  const migrate = handlers.get('config:migrate-legacy')
  expect(migrate).toBeDefined()
  const detect = handlers.get('config:detect-legacy')
  expect(detect).toBeDefined()
  const event = { sender: { id: 1 } }
  const firstDetection = await detect?.(event) as { found: boolean; approvalId?: string }
  expect(firstDetection.found).toBe(true)
  expect(firstDetection.approvalId).toBeTruthy()
  const partial = await migrate?.(event, firstDetection.approvalId)
  expect(partial).toMatchObject({ ok: false })
  expect(JSON.stringify(partial)).toContain('token was saved')
  expect(JSON.stringify(partial)).toContain('EIO')
  expect(spawnCalls).toHaveLength(1)
  expect(spawnCalls[0]?.args).not.toContain('fixture-bearer-token')
  expect(spawnCalls[0]?.env?.['BRIDGE_AUTH_TOKEN']).toBe('fixture-bearer-token')

  failRenamePath = ''
  writeLegacyConfig()
  spawnResult = { code: 7, stdout: 'fixture-secret-output', stderr: 'fixture-secret-error' }
  const secondDetection = await detect?.(event) as { found: boolean; approvalId?: string }
  expect(secondDetection.found).toBe(true)
  expect(secondDetection.approvalId).toBeTruthy()
  const { value, output } = await captureWarnings(() => Promise.resolve(migrate?.(event, secondDetection.approvalId)))
  const expectedError = process.platform === 'darwin'
    ? 'The token could not be confirmed in the Keychain.'
    : expect.stringContaining('status 7')
  expect(value).toMatchObject({ ok: false, error: expectedError })
  expect(JSON.stringify(value)).not.toContain('before the carried-over token could be stored')
  expect(JSON.stringify(value) + output).not.toContain('fixture-secret-output')
  expect(JSON.stringify(value) + output).not.toContain('fixture-secret-error')
  expect(spawnCalls).toHaveLength(2)
  expect(deniedCalls).toEqual([])
  expect(networkAttempts).toEqual([])
  completedTestCount++
})

afterAll(() => {
  writeOwnedRunnerReceipt({
    fixture: 'desktop',
    completedTests: completedTestCount,
    deniedSubprocessProbes: deniedSubprocessProbeCount,
    deniedNetworkProbes: deniedNetworkProbeCount,
    handlerSubprocessCalls: deniedCalls.length,
    handlerNetworkCalls: networkAttempts.length,
    configPaths,
  })
  // Desktop is not installed in the daemon CI runtime; restore its inert,
  // fixture-only exports so a later Bun file cannot inherit handler state.
  mock.module('electron', () => electron)
  mock.module('node:os', () => ({ ...os, default: os }))
  mock.module('node:fs', () => ({ ...fs, default: fs }))
  mock.module('node:child_process', () => ({ ...childProcess, default: childProcess }))
  mock.module('node:http', () => ({ ...http, default: http }))
  mock.module('node:https', () => ({ ...https, default: https }))
  mock.module('node:net', () => ({ ...net, default: net }))
  mock.module('node:dgram', () => ({ ...dgram, default: dgram }))
  mock.module('node:tls', () => ({ ...requireFromDesktop('node:tls'), default: requireFromDesktop('node:tls') }))
  mock.module('../../../../apps/desktop/src/main/utils/spawn.js', spawnModuleMock)
  mock.module('../../../../apps/desktop/src/main/utils/spawn.ts', spawnModuleMock)
  globalThis.fetch = originalFetch
  if (originalHome === undefined) delete process.env['HOME']; else process.env['HOME'] = originalHome
  if (originalProfile === undefined) delete process.env['BRIDGE_PROFILE']; else process.env['BRIDGE_PROFILE'] = originalProfile
  process.umask(originalUmask)
})
