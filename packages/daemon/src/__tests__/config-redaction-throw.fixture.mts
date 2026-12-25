// Seam fixture: the REAL settings read is replaced by one that throws hostile
// values, so the catch sink in loadConfig runs against non-string throws. Runs
// only as a child of runner-isolation.test.mts, with an owned HOME. The custody
// boundary is the same counted mock as config-redaction.fixture.mts. Nothing
// else is mocked besides the subprocess and network entry points (denied,
// counted, bound-probed before any app import). Reader/writer seam behavior
// for the real filesystem is in config-redaction.fixture.mts.
//
// Containment scope (exact, not "all native APIs"): node:child_process and bare
// child_process (exec, execFile, execFileSync, execSync, fork, spawn,
// spawnSync), node:net and bare net (connect, createConnection), node:http and
// node:https (request, get), node:tls (connect), node:dgram (createSocket), the
// Bun globals spawn, spawnSync, connect and serve, globalThis.fetch and
// globalThis.WebSocket. Named, default and bare bindings are each probed.
import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import * as realSettingsFile from '../../../shared/src/settings-file.ts'
import { assertOwnedRunnerHome, writeOwnedRunnerReceipt } from './runner-isolation-guard.mts'

const fixtureHome = assertOwnedRunnerHome()
if (process.env['HOME'] !== fixtureHome) throw new Error('runner child HOME changed before fixture setup')
delete process.env['BRIDGE_PROFILE']
const ownedHome = fs.realpathSync(fixtureHome)

// The stale host is not re-declared here (a second literal would need its own
// exception). It is read from the single declaration in the real-filesystem
// fixture, which is the only exempt occurrence.
const STALE_SSLIP_HOST = (() => {
  const source = fs.readFileSync(path.join(import.meta.dir, 'config-redaction.fixture.mts'), 'utf8')
  const match = /^const STALE_SSLIP_HOST = '([^']+)'$/m.exec(source)
  if (!match?.[1]) throw new Error('stale host declaration not found in config-redaction.fixture.mts')
  return match[1]
})()
const CANONICAL = 'wss://lcars.jerico.appnova.io/ws/daemon'
const MARK = 'MARKSECRETVALUE'
const TOKEN = 'fixture-token-value'
const MIGRATION_WARN = '[daemon] config.url_migration: migrating stale URL to canonical endpoint'
const SAVE_FAILED_WARN = '[daemon] config.url_migration: failed to save migrated config'
const NAME = 'fixture-agent'

const configDir = path.join(ownedHome, '.jerico')
const settingsPath = path.join(configDir, 'settings.json')
const configPaths: string[] = [settingsPath]

// ── Subprocess / network boundary: denied, every denial counted ─────────────
let probing = false
let deniedSubprocessProbes = 0
let deniedNetworkProbes = 0
const handlerSubprocessCalls: unknown[][] = []
const handlerNetworkCalls: unknown[][] = []
function denySubprocess(...args: unknown[]): never {
  if (probing) deniedSubprocessProbes++
  else handlerSubprocessCalls.push(args)
  throw new Error('DENIED subprocess')
}
function denyNetwork(...args: unknown[]): never {
  if (probing) deniedNetworkProbes++
  else handlerNetworkCalls.push(args)
  throw new Error('DENIED network')
}

const realChildProcess = await import('node:child_process')
const realNet = await import('node:net')
const realHttp = await import('node:http')
const realHttps = await import('node:https')
const realTls = await import('node:tls')
const realDgram = await import('node:dgram')

const CP_NAMES = ['exec', 'execFile', 'execFileSync', 'execSync', 'fork', 'spawn', 'spawnSync'] as const
const NET_NAMES = ['connect', 'createConnection'] as const
const HTTP_NAMES = ['request', 'get'] as const
const TLS_NAMES = ['connect'] as const
const DGRAM_NAMES = ['createSocket'] as const

function denied(real: Record<string, unknown>, names: readonly string[], deny: (...a: unknown[]) => never) {
  const named: Record<string, unknown> = { ...real }
  for (const name of names) named[name] = deny
  const defaultObject: Record<string, unknown> = { ...(real['default'] as Record<string, unknown>) }
  for (const name of names) defaultObject[name] = deny
  named['default'] = defaultObject
  return named
}
// Both the node: prefixed and the bare specifier are replaced.
const mockedModules: [string, Record<string, unknown>][] = [
  ['child_process', denied(realChildProcess as unknown as Record<string, unknown>, CP_NAMES, denySubprocess)],
  ['net', denied(realNet as unknown as Record<string, unknown>, NET_NAMES, denyNetwork)],
  ['http', denied(realHttp as unknown as Record<string, unknown>, HTTP_NAMES, denyNetwork)],
  ['https', denied(realHttps as unknown as Record<string, unknown>, HTTP_NAMES, denyNetwork)],
  ['tls', denied(realTls as unknown as Record<string, unknown>, TLS_NAMES, denyNetwork)],
  ['dgram', denied(realDgram as unknown as Record<string, unknown>, DGRAM_NAMES, denyNetwork)],
]
for (const [name, replacement] of mockedModules) {
  mock.module(`node:${name}`, () => replacement)
  mock.module(name, () => replacement)
}

const bunGlobal = Bun as unknown as Record<string, unknown>
const originalBun = { spawn: bunGlobal['spawn'], spawnSync: bunGlobal['spawnSync'], connect: bunGlobal['connect'], serve: bunGlobal['serve'] }
for (const name of ['spawn', 'spawnSync'] as const) bunGlobal[name] = denySubprocess
for (const name of ['connect', 'serve'] as const) bunGlobal[name] = denyNetwork
const originalFetch = globalThis.fetch
globalThis.fetch = denyNetwork as unknown as typeof fetch
const originalWebSocket = globalThis.WebSocket
globalThis.WebSocket = denyNetwork as unknown as typeof WebSocket

// Hostile reader: every trap counts, so any inspection is observable.
let hostileTouches = 0
function hostile(label: string): object {
  const touch = () => { hostileTouches++ }
  return new Proxy({ label }, {
    get: (_t, prop) => {
      touch()
      if (prop === Symbol.toPrimitive || prop === 'toString' || prop === 'valueOf') {
        return () => { throw new Error(`coercion ${label}`) }
      }
      return undefined
    },
    getPrototypeOf: () => { touch(); return null },
    has: () => { touch(); return false },
    ownKeys: () => { touch(); return [] },
    getOwnPropertyDescriptor: () => { touch(); return undefined },
  })
}
const thrownValues: { label: string; value: () => unknown }[] = [
  { label: 'error-with-marker', value: () => new Error(`MARK ${MARK} read failed`) },
  { label: 'string-with-marker', value: () => `MARK ${MARK}` },
  { label: 'null', value: () => null },
  { label: 'undefined', value: () => undefined },
  { label: 'symbol', value: () => Symbol(`MARK ${MARK}`) },
  { label: 'hostile-proxy', value: () => hostile('hostile-proxy') },
]
let thrown: () => unknown = () => null
function throwingRead(): never {
  throw thrown()
}
mock.module('@jerico/shared/settings-file', () => ({
  ...realSettingsFile,
  readSettingsFile: throwingRead,
}))

// Positive binding probes, executed BEFORE the app module (or the token store
// mock) is imported. Every named, default and bare binding of each denied
// module is checked for identity with the deny function, then called once
// inside probe mode so the count is measured at the real denial.
const childNamed = await import('node:child_process')
const childBare = await import('child_process')
const netNamed = await import('node:net')
const netBare = await import('net')
const httpNamed = await import('node:http')
const httpsNamed = await import('node:https')
const httpsBare = await import('https')
const httpBare = await import('http')
const tlsNamed = await import('node:tls')
const tlsBare = await import('tls')
const dgramNamed = await import('node:dgram')
const dgramBare = await import('dgram')
type Probe = { label: string; kind: 'sub' | 'net'; fn: () => unknown }
const probes: Probe[] = []
function bindingForms(modName: string, forms: { label: string; ns: Record<string, unknown> }[], names: readonly string[], kind: 'sub' | 'net') {
  const deny = kind === 'sub' ? denySubprocess : denyNetwork
  for (const { label, ns } of forms) {
    const defaultObj = ns['default'] as Record<string, unknown>
    for (const name of names) {
      expect(ns[name], `${modName} ${label} ${name}`).toBe(deny)
      probes.push({ label: `${modName} ${label} ${name}`, kind, fn: () => (ns[name] as (...a: unknown[]) => unknown)('probe') })
      expect(defaultObj[name], `${modName} ${label} default ${name}`).toBe(deny)
      probes.push({ label: `${modName} ${label} default ${name}`, kind, fn: () => (defaultObj[name] as (...a: unknown[]) => unknown)('probe') })
    }
  }
}
bindingForms('child_process', [{ label: 'named', ns: childNamed as unknown as Record<string, unknown> }, { label: 'bare', ns: childBare as unknown as Record<string, unknown> }], CP_NAMES, 'sub')
bindingForms('net', [{ label: 'named', ns: netNamed as unknown as Record<string, unknown> }, { label: 'bare', ns: netBare as unknown as Record<string, unknown> }], NET_NAMES, 'net')
bindingForms('http', [{ label: 'named', ns: httpNamed as unknown as Record<string, unknown> }, { label: 'bare', ns: httpBare as unknown as Record<string, unknown> }], HTTP_NAMES, 'net')
bindingForms('https', [{ label: 'named', ns: httpsNamed as unknown as Record<string, unknown> }, { label: 'bare', ns: httpsBare as unknown as Record<string, unknown> }], HTTP_NAMES, 'net')
bindingForms('tls', [{ label: 'named', ns: tlsNamed as unknown as Record<string, unknown> }, { label: 'bare', ns: tlsBare as unknown as Record<string, unknown> }], TLS_NAMES, 'net')
bindingForms('dgram', [{ label: 'named', ns: dgramNamed as unknown as Record<string, unknown> }, { label: 'bare', ns: dgramBare as unknown as Record<string, unknown> }], DGRAM_NAMES, 'net')
for (const name of ['spawn', 'spawnSync'] as const) {
  expect(bunGlobal[name]).toBe(denySubprocess)
  probes.push({ label: `Bun.${name}`, kind: 'sub', fn: () => (bunGlobal[name] as (...a: unknown[]) => unknown)('probe') })
}
for (const name of ['connect', 'serve'] as const) {
  expect(bunGlobal[name]).toBe(denyNetwork)
  probes.push({ label: `Bun.${name}`, kind: 'net', fn: () => (bunGlobal[name] as (...a: unknown[]) => unknown)('probe') })
}
expect(globalThis.fetch).toBe(denyNetwork)
probes.push({ label: 'fetch', kind: 'net', fn: () => globalThis.fetch('probe' as never) })
expect(globalThis.WebSocket).toBe(denyNetwork)
probes.push({ label: 'WebSocket', kind: 'net', fn: () => new (globalThis.WebSocket as unknown as new (u: string) => unknown)('probe') })

const EXPECTED_SUBPROCESS_PROBES = probes.filter((p) => p.kind === 'sub').length
const EXPECTED_NETWORK_PROBES = probes.filter((p) => p.kind === 'net').length
probing = true
try {
  for (const probe of probes) expect(probe.fn, probe.label).toThrow(/DENIED (subprocess|network)/)
} finally {
  probing = false
}

// The binding probes above read the seam through the mocked settings-file
// module; the real reader is never called from this fixture.
const boundSettings = await import('@jerico/shared/settings-file')
expect(boundSettings.readSettingsFile).toBe(throwingRead)

// ── Token custody boundary: counted, optionally mutates this owned file ─────
const realTokenStore = await import('../token-store.ts')
// Captured before mock.module: the namespace is live and is replaced by the mock.
const realGetToken = realTokenStore.getToken
let custodyCalls = 0
let custodyAction: (() => void) | null = null
mock.module('../token-store.js', () => ({
  ...realTokenStore,
  getToken: () => {
    custodyCalls++
    custodyAction?.()
    return { found: true, token: TOKEN, source: 'file' }
  },
}))

// ── Output capture: console and direct stdout/stderr, typed per argument ────
// Arguments are recorded by typeof only and never inspected or coerced. Any
// non-string argument fails the afterEach check below.
type Captured = { channel: string; shape: string[]; text: string[] }
let captured: Captured[] = []
function record(channel: string, args: unknown[]): void {
  captured.push({
    channel,
    shape: args.map((arg) => typeof arg),
    text: args.map((arg) => (typeof arg === 'string' ? arg : `<${typeof arg}>`)),
  })
}
const spies = [
  spyOn(console, 'log').mockImplementation((...args: unknown[]) => record('log', args)),
  spyOn(console, 'info').mockImplementation((...args: unknown[]) => record('info', args)),
  spyOn(console, 'warn').mockImplementation((...args: unknown[]) => record('warn', args)),
  spyOn(console, 'error').mockImplementation((...args: unknown[]) => record('error', args)),
  spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => { record('stdout', [chunk]); return true }) as never),
  spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => { record('stderr', [chunk]); return true }) as never),
]

const { loadConfig, getConfigPath } = await import('../config.js')

let completedTests = 0
afterEach(() => {
  const nonString = captured.filter((entry) => entry.shape.some((shape) => shape !== 'string'))
  captured = []
  custodyAction = null
  custodyCalls = 0
  thrown = () => null
  if (fs.existsSync(configDir)) fs.chmodSync(configDir, 0o700)
  if (nonString.length > 0) throw new Error(`unexpected non-string output argument in ${nonString.length} captured entr(y/ies)`)
})
afterAll(() => {
  for (const spy of spies) spy.mockRestore()
  for (const name of ['spawn', 'spawnSync'] as const) bunGlobal[name] = originalBun[name]
  for (const name of ['connect', 'serve'] as const) bunGlobal[name] = originalBun[name]
  globalThis.fetch = originalFetch
  globalThis.WebSocket = originalWebSocket
  writeOwnedRunnerReceipt({
    fixture: 'config-redaction-throw',
    completedTests,
    deniedSubprocessProbes,
    deniedNetworkProbes,
    handlerSubprocessCalls: handlerSubprocessCalls.length,
    handlerNetworkCalls: handlerNetworkCalls.length,
    configPaths,
  })
})

// The exported production resolver (config.ts getConfigPath, which loadConfig
// uses through resolveConfigPath) must select the seeded owned file before any load.
function assertResolverSelectsOwnedFile(): void {
  expect(getConfigPath()).toBe(settingsPath)
  expect(fs.existsSync(settingsPath)).toBe(true)
}

function writeSettings(body: string): void {
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(settingsPath, body, { mode: 0o600 })
}

test('the probes measured every real denial before any app import; custody never ran at import; the path resolves to the owned file', async () => {
  expect(deniedSubprocessProbes).toBe(EXPECTED_SUBPROCESS_PROBES)
  expect(deniedNetworkProbes).toBe(EXPECTED_NETWORK_PROBES)
  expect(handlerSubprocessCalls.length).toBe(0)
  expect(handlerNetworkCalls.length).toBe(0)
  expect(custodyCalls).toBe(0)
  const boundTokenStore = await import('../token-store.js')
  expect(boundTokenStore.getToken).not.toBe(realGetToken)
  expect(getConfigPath()).toBe(settingsPath)
  expect(path.relative(ownedHome, getConfigPath()).startsWith('..')).toBe(false)
  completedTests++
})

test('the stale host was read from the real-filesystem declaration', () => {
  expect(STALE_SSLIP_HOST.length).toBeGreaterThan(0)
  completedTests++
})

for (const { label, value } of thrownValues) {
  test(`a thrown ${label} during the reread falls back to canonical without inspecting it`, () => {
    const body = JSON.stringify({ server: `wss://u:${MARK}@${STALE_SSLIP_HOST}/ws/daemon`, token: TOKEN, name: NAME })
    writeSettings(body)
    thrown = value
    hostileTouches = 0
    captured = []
    custodyCalls = 0
    expect(fs.realpathSync(configDir).startsWith(ownedHome + path.sep)).toBe(true)
    assertResolverSelectsOwnedFile()
    const config = loadConfig()
    expect(custodyCalls).toBe(1)
    expect(config.server).toBe(CANONICAL)
    expect(config.token).toBe(TOKEN)
    const warnings = captured.filter((entry) => entry.channel === 'warn')
    expect(warnings.map((entry) => entry.text)).toEqual([[MIGRATION_WARN], [SAVE_FAILED_WARN]])
    expect(warnings.map((entry) => entry.shape)).toEqual([['string'], ['string']])
    const allText = captured.map((entry) => entry.text.join(' ')).join('\n')
    expect(allText.includes(MARK)).toBe(false)
    expect(hostileTouches).toBe(0)
    expect(fs.readFileSync(settingsPath, 'utf8')).toBe(body)
    completedTests++
  })
}
