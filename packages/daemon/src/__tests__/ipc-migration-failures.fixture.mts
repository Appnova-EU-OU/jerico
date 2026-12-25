import { afterAll, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import * as nodeFs from 'node:fs'
import * as nodeOs from 'node:os'
import path from 'node:path'
import { assertOwnedRunnerHome, writeOwnedRunnerReceipt } from './runner-isolation-guard.mts'

const realRenameSync = nodeFs.renameSync
const fixtureHome = assertOwnedRunnerHome()
const originalHome = process.env['HOME']
const originalProfile = process.env['BRIDGE_PROFILE']
const handlers = new Map<string, (...args: unknown[]) => unknown>()
const childCalls: unknown[][] = []
const spawnCalls: { args: string[]; env?: Record<string, string> }[] = []
const networkCalls: unknown[][] = []
const configPaths: string[] = []
let completedTestCount = 0
let deniedSubprocessProbeCount = 0
let deniedNetworkProbeCount = 0
let spawnResult = { code: 0, stdout: '', stderr: '' }
let failRenamePath = ''
const originalFetch = globalThis.fetch
if (process.env['HOME'] !== fixtureHome) throw new Error('runner child HOME changed before fixture setup')
delete process.env['BRIDGE_PROFILE']
globalThis.fetch = ((...args: unknown[]) => { networkCalls.push(args); throw new Error('DENIED network') }) as typeof fetch

mock.module('electron', () => ({
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => { handlers.set(name, handler) } },
  shell: { openExternal: async () => {}, showItemInFolder: () => {} },
  app: {
    getVersion: () => 'fixture', isPackaged: false, getAppPath: () => fixtureHome,
    setLoginItemSettings: () => {}, getLoginItemSettings: () => ({ openAtLogin: false }), quit: () => {},
  },
}))
mock.module('node:os', () => ({ ...nodeOs, homedir: () => fixtureHome }))
mock.module('node:fs', () => {
  const renameSync = (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === failRenamePath) throw Object.assign(new Error('fixture publication failure'), { code: 'EIO' })
    return realRenameSync(from, to)
  }
  return { ...nodeFs, renameSync, default: { ...nodeFs.default, renameSync } }
})
mock.module('node:child_process', () => ({
  execFile: denyChild, execFileSync: denyChild, execSync: denyChild, spawn: denyChild, spawnSync: denyChild, fork: denyChild,
  default: { execFile: denyChild, execFileSync: denyChild, execSync: denyChild, spawn: denyChild, spawnSync: denyChild, fork: denyChild },
}))
const spawnModuleMock = () => ({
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
})
mock.module('../../../../apps/desktop/src/main/utils/spawn.js', spawnModuleMock)
mock.module('../../../../apps/desktop/src/main/utils/spawn.ts', spawnModuleMock)
function denyChild(...args: unknown[]): never { deniedSubprocessProbeCount++; childCalls.push(args); throw new Error('DENIED subprocess') }
const denyNetwork = (moduleName: string) => (...args: unknown[]) => { deniedNetworkProbeCount++; networkCalls.push([moduleName, ...args]); throw new Error('DENIED network') }
for (const moduleName of ['node:http', 'node:https']) mock.module(moduleName, () => ({
  request: denyNetwork(`${moduleName}.request`), get: denyNetwork(`${moduleName}.get`), createServer: denyNetwork(`${moduleName}.createServer`), Server: class { constructor(...args: unknown[]) { denyNetwork(`${moduleName}.Server`)(...args) } },
  default: { request: denyNetwork(`${moduleName}.default.request`), get: denyNetwork(`${moduleName}.default.get`), createServer: denyNetwork(`${moduleName}.default.createServer`), Server: class { constructor(...args: unknown[]) { denyNetwork(`${moduleName}.default.Server`)(...args) } } },
}))
mock.module('node:net', () => ({
  connect: denyNetwork('node:net.connect'),
  createConnection: denyNetwork('node:net.createConnection'),
  Socket: class { constructor(...args: unknown[]) { denyNetwork('node:net.Socket')(...args) } },
  default: {
    connect: denyNetwork('node:net.default.connect'),
    createConnection: denyNetwork('node:net.default.createConnection'),
    Socket: class { constructor(...args: unknown[]) { denyNetwork('node:net.default.Socket')(...args) } },
  },
}))
mock.module('node:tls', () => ({ connect: denyNetwork('node:tls.connect'), default: { connect: denyNetwork('node:tls.default.connect') } }))
mock.module('node:dgram', () => ({ createSocket: denyNetwork('node:dgram.createSocket'), default: { createSocket: denyNetwork('node:dgram.default.createSocket') } }))

let registerIpcHandlers: ((wizard: never) => void) | undefined
let getConfigPath: (() => string) | undefined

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

afterAll(() => {
  writeOwnedRunnerReceipt({
    fixture: 'migration',
    completedTests: completedTestCount,
    deniedSubprocessProbes: deniedSubprocessProbeCount,
    deniedNetworkProbes: deniedNetworkProbeCount,
    handlerSubprocessCalls: childCalls.length,
    handlerNetworkCalls: networkCalls.length,
    configPaths,
  })
  globalThis.fetch = originalFetch
  if (originalHome === undefined) delete process.env['HOME']; else process.env['HOME'] = originalHome
  if (originalProfile === undefined) delete process.env['BRIDGE_PROFILE']; else process.env['BRIDGE_PROFILE'] = originalProfile
})

test('strict migration returns a truthful partial result when settings publication fails', async () => {
  const cp = await import('node:child_process')
  expect(cp.execFile).toBe(denyChild)
  expect(cp.execFileSync).toBe(denyChild)
  expect(cp.default.execFileSync).toBe(denyChild)
  expect(() => cp.execFileSync('denied-inert-probe', [])).toThrow('DENIED subprocess')
  expect(childCalls).toHaveLength(1)
  childCalls.length = 0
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
  expect(networkCalls.length).toBeGreaterThan(0)
  networkCalls.length = 0
  expect(globalThis.fetch).not.toBe(originalFetch)
  const importedOs = await import('node:os')
  expect(importedOs.homedir()).toBe(fixtureHome)
  const profile = await import('../../../../apps/desktop/src/main/utils/profile.ts')
  getConfigPath = profile.getConfigPath
  expect(getConfigPath()).toBe(path.join(fixtureHome, '.jerico', 'settings.json'))
  configPaths.push(getConfigPath())
  const ipc = await import('../../../../apps/desktop/src/main/ipc-handlers.ts')
  registerIpcHandlers = ipc.registerIpcHandlers
  registerIpcHandlers({} as never)
  writeLegacyConfig()
  const configPath = getConfigPath()
  expect(configPath).toBe(path.join(fixtureHome, '.jerico', 'settings.json'))
  expect(path.relative(fixtureHome, configPath).startsWith('..')).toBe(false)
  failRenamePath = configPath
  const migrate = handlers.get('config:migrate-legacy')
  expect(migrate).toBeDefined()
  const detect = handlers.get('config:detect-legacy')
  expect(detect).toBeDefined()
  const event = { sender: { id: 1 } }
  const detection = await detect?.(event) as { found: boolean; approvalId?: string }
  expect(detection.found).toBe(true)
  expect(detection.approvalId).toBeTruthy()
  const result = await migrate?.(event, detection.approvalId)
  expect(result).toMatchObject({ ok: false })
  expect(JSON.stringify(result)).toContain('token was saved')
  expect(JSON.stringify(result)).toContain('EIO')
  expect(spawnCalls).toHaveLength(1)
  expect(spawnCalls[0]?.args).not.toContain('fixture-bearer-token')
  expect(spawnCalls[0]?.env?.['BRIDGE_AUTH_TOKEN']).toBe('fixture-bearer-token')
  expect(childCalls).toEqual([])
  expect(networkCalls).toEqual([])
  completedTestCount++
})

test('strict helper failure returns status only and does not leak stdout or stderr', async () => {
  failRenamePath = ''
  writeLegacyConfig()
  expect(getConfigPath?.()).toBe(path.join(fixtureHome, '.jerico', 'settings.json'))
  spawnResult = { code: 7, stdout: 'fixture-secret-output', stderr: 'fixture-secret-error' }
  const migrate = handlers.get('config:migrate-legacy')
  const detect = handlers.get('config:detect-legacy')
  expect(detect).toBeDefined()
  const event = { sender: { id: 1 } }
  const detection = await detect?.(event) as { found: boolean; approvalId?: string }
  expect(detection.found).toBe(true)
  expect(detection.approvalId).toBeTruthy()
  const { value, output } = await captureWarnings(() => Promise.resolve(migrate?.(event, detection.approvalId)))
  const expectedError = process.platform === 'darwin'
    ? 'The token could not be confirmed in the Keychain.'
    : expect.stringContaining('status 7')
  expect(value).toMatchObject({ ok: false, error: expectedError })
  expect(JSON.stringify(value)).not.toContain('before the carried-over token could be stored')
  expect(JSON.stringify(value) + output).not.toContain('fixture-secret-output')
  expect(JSON.stringify(value) + output).not.toContain('fixture-secret-error')
  expect(spawnCalls).toHaveLength(2)
  expect(childCalls).toEqual([])
  expect(networkCalls).toEqual([])
  completedTestCount++
})
