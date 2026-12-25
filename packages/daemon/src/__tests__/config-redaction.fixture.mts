// Real-filesystem fixture for the config logging redaction (config.ts
// url_migration and config.endpoint_rejected sinks). Runs only as a child of
// runner-isolation.test.mts, with an owned HOME. The settings reader and writer
// are the REAL shared implementations. The only mocks are the subprocess and
// network entry points (denied, counted, bound-probed before the app import)
// and the token custody boundary (counted once per loadConfig call; it may
// mutate this fixture's own settings file, which is how post-custody reread
// cases are produced).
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
import { assertOwnedRunnerHome, writeOwnedRunnerReceipt } from './runner-isolation-guard.mts'

const fixtureHome = assertOwnedRunnerHome()
if (process.env['HOME'] !== fixtureHome) throw new Error('runner child HOME changed before fixture setup')
delete process.env['BRIDGE_PROFILE']
const ownedHome = fs.realpathSync(fixtureHome)

// Literal stale origins. Declared exactly once each; excepted by exact line in
// private-refs.txt and gitleaks.toml. The seam child reads this declaration
// rather than repeating it.
const STALE_SSLIP_HOST = '23-88-110-113.sslip.io'
const STALE_IP_ORIGIN = '23.88.110.113:3100'
const CANONICAL = 'wss://lcars.jerico.appnova.io/ws/daemon'
const VALID_OTHER = 'wss://relay.example.invalid/ws/daemon'
const MARK = 'MARKSECRETVALUE'
const TOKEN = 'fixture-token-value'
const MIGRATION_WARN = '[daemon] config.url_migration: migrating stale URL to canonical endpoint'
const SAVE_FAILED_WARN = '[daemon] config.url_migration: failed to save migrated config'
const NAME = 'fixture-agent'

const configDir = path.join(ownedHome, '.jerico')
const settingsPath = path.join(configDir, 'settings.json')
const configPaths: string[] = [settingsPath]

// ── Subprocess / network boundary: denied, every denial counted ─────────────
// probing=true only inside the explicit probes; any other call is a handler
// call and must be zero.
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
// Arguments are recorded by typeof only. Values are never inspected or
// coerced here, so a hostile or secret-bearing object is only ever reported as
// a non-string shape, and that shape fails the afterEach check below.
type Captured = { channel: string; shape: string[]; text: string[] }
let captured: Captured[] = []
function record(channel: string, args: unknown[]): void {
  captured.push({
    channel,
    shape: args.map((arg) => typeof arg),
    text: args.map((arg) => (typeof arg === 'string' ? arg : `<${typeof arg}>`)),
  })
}
function recordWrite(channel: string, chunk: unknown): boolean {
  record(channel, [chunk])
  return true
}
const spies = [
  spyOn(console, 'log').mockImplementation((...args: unknown[]) => record('log', args)),
  spyOn(console, 'info').mockImplementation((...args: unknown[]) => record('info', args)),
  spyOn(console, 'warn').mockImplementation((...args: unknown[]) => record('warn', args)),
  spyOn(console, 'error').mockImplementation((...args: unknown[]) => record('error', args)),
  spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => recordWrite('stdout', chunk)) as never),
  spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => recordWrite('stderr', chunk)) as never),
]

class ExitCalled extends Error {
  readonly code: number | undefined
  constructor(code: number | undefined) {
    super('process.exit called')
    this.code = code
  }
}
spies.push(spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new ExitCalled(code) }) as never))

// Imported only after every probe above has passed.
const { loadConfig, getServerHttpOrigin, endpointDialRefusal, endpointRepairCommand, getConfigPath } = await import('../config.js')
const { getConfigPath: profileConfigPath } = await import('../profile.js')
type BridgeConfig = ReturnType<typeof loadConfig>

let completedTests = 0
afterEach(() => {
  const nonString = captured.filter((entry) => entry.shape.some((shape) => shape !== 'string'))
  captured = []
  custodyAction = null
  custodyCalls = 0
  // A precommit-fault case makes the directory read-only; always restore it.
  if (fs.existsSync(configDir)) fs.chmodSync(configDir, 0o700)
  if (nonString.length > 0) throw new Error(`unexpected non-string output argument in ${nonString.length} captured entr(y/ies)`)
})
afterAll(() => {
  for (const spy of spies) spy.mockRestore()
  for (const name of ['spawn', 'spawnSync'] as const) bunGlobal[name] = originalBun[name]
  for (const name of ['connect', 'serve'] as const) bunGlobal[name] = originalBun[name]
  globalThis.fetch = originalFetch
  globalThis.WebSocket = originalWebSocket
  if (fs.existsSync(configDir)) fs.chmodSync(configDir, 0o700)
  writeOwnedRunnerReceipt({
    fixture: 'config-redaction',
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

// The settings path must resolve inside this run's owned HOME before any read
// or write, so a symlink or a stale path cannot redirect the fixture.
function assertOwnedSettingsPath(): void {
  if (fs.existsSync(configDir)) {
    expect(fs.realpathSync(configDir).startsWith(ownedHome + path.sep)).toBe(true)
  }
}

type LoadOutcome = { config?: BridgeConfig; server?: string; rejected?: boolean; code?: string | null; exited?: number }
function runLoad(): LoadOutcome {
  captured = []
  custodyCalls = 0
  assertOwnedSettingsPath()
  // Production resolver (config.ts resolveConfigPath): the active profile path
  // is returned when it exists, so the seeded owned file is the one read. The
  // legacy fallback (~/.bridge/config.json) is never reached from this fixture.
  if (profileConfigPath() !== settingsPath || getConfigPath() !== settingsPath || !fs.existsSync(settingsPath)) {
    throw new Error('production config path does not resolve to the seeded owned settings file')
  }
  try {
    const config = loadConfig()
    return { config, server: config.server, rejected: !!config.endpointRejection, code: config.endpointRejection?.code ?? null }
  } catch (err) {
    if (err instanceof ExitCalled) return { exited: err.code ?? -1 }
    throw err
  } finally {
    expect(custodyCalls).toBeLessThanOrEqual(1)
  }
}

function allText(): string {
  return captured.map((entry) => entry.text.join(' ')).join('\n')
}
function leaksMarker(): boolean {
  return allText().includes(MARK) || allText().includes(TOKEN)
}
function warningCalls(): Captured[] {
  return captured.filter((entry) => entry.channel === 'warn' && entry.text[0]?.includes('config.url_migration'))
}
function endpointEvents(): Record<string, unknown>[] {
  return captured
    .filter((entry) => entry.channel === 'error' && entry.text[0]?.includes('config.endpoint_rejected'))
    .map((entry) => JSON.parse(entry.text[0] ?? 'null') as Record<string, unknown>)
}
function readSettings(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as Record<string, unknown>
}
// Exact reasons from packages/shared/src/endpoint.ts for the codes this file uses.
const EXPECTED_REASON: Record<string, string> = {
  query: 'the daemon endpoint must not carry a query string',
  fragment: 'the daemon endpoint must not carry a fragment',
  path: 'the daemon endpoint must end at /ws/daemon',
  unparseable: 'the daemon endpoint is not a valid URL',
}

test('the probes measured every real denial before the app import, and custody was never run at import', async () => {
  expect(probes.length).toBeGreaterThan(0)
  expect(deniedSubprocessProbes).toBe(EXPECTED_SUBPROCESS_PROBES)
  expect(deniedNetworkProbes).toBe(EXPECTED_NETWORK_PROBES)
  expect(handlerSubprocessCalls.length).toBe(0)
  expect(handlerNetworkCalls.length).toBe(0)
  expect(custodyCalls).toBe(0)
  // The token-store mock is the bound one, not the real module export.
  const boundTokenStore = await import('../token-store.js')
  expect(boundTokenStore.getToken).not.toBe(realGetToken)
  // The production resolver's path is the owned HOME path, not a legacy one.
  expect(getConfigPath()).toBe(settingsPath)
  expect(path.relative(ownedHome, getConfigPath()).startsWith('..')).toBe(false)
  completedTests++
})

test('a stale sslip URL with userinfo, query and fragment migrates without echoing it', () => {
  const body = JSON.stringify({ server: `wss://u:${MARK}@${STALE_SSLIP_HOST}/ws/daemon?${MARK}=1#${MARK}`, token: TOKEN, name: NAME })
  writeSettings(body)
  const result = runLoad()
  expect(result.server).toBe(CANONICAL)
  expect(custodyCalls).toBe(1)
  expect(warningCalls().map((entry) => entry.text)).toEqual([[MIGRATION_WARN]])
  expect(warningCalls().map((entry) => entry.shape)).toEqual([['string']])
  expect(leaksMarker()).toBe(false)
  const persisted = readSettings()
  expect(persisted['server']).toBe(CANONICAL)
  expect(persisted['token']).toBe(TOKEN)
  completedTests++
})

test('a stale IP-form URL with userinfo migrates and the warning carries no value', () => {
  writeSettings(JSON.stringify({ server: `wss://u:${MARK}@${STALE_IP_ORIGIN}/ws/daemon`, token: TOKEN, name: NAME }))
  const result = runLoad()
  expect(result.server).toBe(CANONICAL)
  expect(warningCalls().map((entry) => entry.text)).toEqual([[MIGRATION_WARN]])
  expect(leaksMarker()).toBe(false)
  completedTests++
})

test('a latest-file stale URL is preferred over the initial one; the returned name is the initial one', () => {
  writeSettings(JSON.stringify({ server: `wss://u:${MARK}@${STALE_SSLIP_HOST}/ws/daemon`, token: TOKEN, name: NAME }))
  custodyAction = () => {
    writeSettings(JSON.stringify({ server: `wss://u:${MARK}@${STALE_IP_ORIGIN}/ws/daemon`, token: TOKEN, name: 'latest-name', claudeTier: 'max_5x' }))
  }
  const result = runLoad()
  expect(result.server).toBe(CANONICAL)
  expect(custodyCalls).toBe(1)
  expect(result.config?.name).toBe(NAME)
  expect(warningCalls().map((entry) => entry.text)).toEqual([[MIGRATION_WARN]])
  const persisted = readSettings()
  expect(persisted['server']).toBe(CANONICAL)
  expect(persisted['claudeTier']).toBe('max_5x')
  expect(persisted['name']).toBe('latest-name')
  expect(leaksMarker()).toBe(false)
  completedTests++
})

test('a latest valid non-stale URL wins without any rewrite or migration of the latest bytes', () => {
  writeSettings(JSON.stringify({ server: `wss://u:${MARK}@${STALE_SSLIP_HOST}/ws/daemon`, token: TOKEN, name: NAME }))
  const latestBytes = JSON.stringify({ server: VALID_OTHER, token: TOKEN, name: 'latest-name', agentPaths: { gemini: '/opt/x' } })
  custodyAction = () => writeSettings(latestBytes)
  const result = runLoad()
  expect(result.server).toBe(VALID_OTHER)
  expect(result.rejected).toBe(false)
  expect(custodyCalls).toBe(1)
  expect(warningCalls().map((entry) => entry.text)).toEqual([[MIGRATION_WARN]])
  expect(fs.readFileSync(settingsPath, 'utf8')).toBe(latestBytes)
  expect(leaksMarker()).toBe(false)
  completedTests++
})

test('a malformed post-custody reread warns twice with primitive arguments and keeps the latest bytes', () => {
  const malformed = ['{ not json ' + MARK, '', '   \n', 'null', `["${MARK}"]`, 'x'.repeat(64 * 1024) + MARK]
  for (const latestBytes of malformed) {
    writeSettings(JSON.stringify({ server: `wss://u:${MARK}@${STALE_SSLIP_HOST}/ws/daemon`, token: TOKEN, name: NAME }))
    custodyAction = () => writeSettings(latestBytes)
    const result = runLoad()
    expect(result.server).toBe(CANONICAL)
    expect(custodyCalls).toBe(1)
    expect(warningCalls().map((entry) => entry.text)).toEqual([[MIGRATION_WARN], [SAVE_FAILED_WARN]])
    expect(warningCalls().map((entry) => entry.shape)).toEqual([['string'], ['string']])
    expect(leaksMarker()).toBe(false)
    expect(fs.readFileSync(settingsPath, 'utf8')).toBe(latestBytes)
  }
  completedTests++
})

test('a latest stale URL later made invalid is rejected with an exact redacted event and blocked origin helpers', () => {
  writeSettings(JSON.stringify({ server: `wss://u:${MARK}@${STALE_SSLIP_HOST}/ws/daemon`, token: TOKEN, name: NAME }))
  const latestBytes = JSON.stringify({ server: `wss://lcars.jerico.appnova.io/ws/daemon?${MARK}=1`, token: TOKEN, name: NAME })
  custodyAction = () => writeSettings(latestBytes)
  const result = runLoad()
  expect(result.server).toBe('')
  expect(result.rejected).toBe(true)
  expect(result.code).toBe('query')
  expect(custodyCalls).toBe(1)
  expect(warningCalls().map((entry) => entry.text)).toEqual([[MIGRATION_WARN]])
  const events = endpointEvents()
  expect(events.length).toBe(1)
  const event = events[0]!
  expect(Object.keys(event).sort()).toEqual(['code', 'configPath', 'event', 'level', 'reason', 'remedy', 'server', 'ts'])
  expect(event['event']).toBe('config.endpoint_rejected')
  expect(event['level']).toBe('error')
  expect(typeof event['ts']).toBe('number')
  expect(event['server']).toBe('[redacted]')
  expect(event['code']).toBe('query')
  expect(event['reason']).toBe(EXPECTED_REASON['query'])
  expect(event['configPath']).toBe(settingsPath)
  expect(event['remedy']).toBe(endpointRepairCommand())
  expect(leaksMarker()).toBe(false)
  expect(fs.readFileSync(settingsPath, 'utf8')).toBe(latestBytes)
  const config = result.config!
  expect(getServerHttpOrigin(config)).toBeNull()
  expect(endpointDialRefusal(config)).toEqual(config.endpointRejection)
  completedTests++
})

test('a precommit publication fault keeps post-custody bytes; the retry in the same test publishes canonical once', () => {
  const body = JSON.stringify({ server: `wss://u:${MARK}@${STALE_SSLIP_HOST}/ws/daemon`, token: TOKEN, name: NAME })
  writeSettings(body)
  // The real writer creates its temp file in this directory; a read-only
  // directory makes that creation fail before anything is published.
  custodyAction = () => fs.chmodSync(configDir, 0o500)
  const faulted = runLoad()
  expect(faulted.server).toBe(CANONICAL)
  expect(custodyCalls).toBe(1)
  expect(warningCalls().map((entry) => entry.text)).toEqual([[MIGRATION_WARN], [SAVE_FAILED_WARN]])
  expect(leaksMarker()).toBe(false)
  fs.chmodSync(configDir, 0o700)
  expect(fs.readFileSync(settingsPath, 'utf8')).toBe(body)

  // Retry with the fault removed: the same stale bytes now publish canonical.
  custodyAction = null
  const retried = runLoad()
  expect(retried.server).toBe(CANONICAL)
  expect(custodyCalls).toBe(1)
  expect(warningCalls().map((entry) => entry.text)).toEqual([[MIGRATION_WARN]])
  expect(readSettings()['server']).toBe(CANONICAL)
  const afterRetry = fs.readFileSync(settingsPath, 'utf8')

  // A third, canonical load neither rewrites nor warns.
  const again = runLoad()
  expect(again.server).toBe(CANONICAL)
  expect(custodyCalls).toBe(1)
  expect(warningCalls()).toEqual([])
  expect(fs.readFileSync(settingsPath, 'utf8')).toBe(afterRetry)
  completedTests++
})

test('a custody strip of the token is not resurrected and the fallback token is still returned', () => {
  writeSettings(JSON.stringify({ server: `wss://u:${MARK}@${STALE_SSLIP_HOST}/ws/daemon`, token: TOKEN, name: NAME }))
  custodyAction = () => writeSettings(JSON.stringify({ server: `wss://u:${MARK}@${STALE_SSLIP_HOST}/ws/daemon`, name: NAME }))
  assertOwnedSettingsPath()
  assertResolverSelectsOwnedFile()
  captured = []
  custodyCalls = 0
  const config = loadConfig()
  expect(custodyCalls).toBe(1)
  expect(config.server).toBe(CANONICAL)
  expect(config.token).toBe(TOKEN)
  expect(readSettings()).not.toHaveProperty('token')
  expect(leaksMarker()).toBe(false)
  completedTests++
})

test('query, fragment, wrong path and unparseable endpoints are rejected with an exact redacted event', () => {
  const cases: { server: string; code: string }[] = [
    { server: `wss://lcars.jerico.appnova.io/ws/daemon?${MARK}=1`, code: 'query' },
    { server: `wss://lcars.jerico.appnova.io/ws/daemon#${MARK}`, code: 'fragment' },
    { server: `wss://lcars.jerico.appnova.io/other/${MARK}`, code: 'path' },
    { server: `not a url ${MARK}`, code: 'unparseable' },
  ]
  for (const { server, code } of cases) {
    const body = JSON.stringify({ server, token: TOKEN, name: NAME })
    writeSettings(body)
    const result = runLoad()
    expect(result.server).toBe('')
    expect(result.rejected).toBe(true)
    expect(result.code).toBe(code)
    expect(custodyCalls).toBe(1)
    const events = endpointEvents()
    expect(events.length).toBe(1)
    const event = events[0]!
    expect(Object.keys(event).sort()).toEqual(['code', 'configPath', 'event', 'level', 'reason', 'remedy', 'server', 'ts'])
    expect(event['event']).toBe('config.endpoint_rejected')
    expect(event['server']).toBe('[redacted]')
    expect(event['code']).toBe(code)
    expect(event['reason']).toBe(EXPECTED_REASON[code])
    expect(event['configPath']).toBe(settingsPath)
    expect(warningCalls()).toEqual([])
    expect(leaksMarker()).toBe(false)
    expect(fs.readFileSync(settingsPath, 'utf8')).toBe(body)
  }
  completedTests++
})

test('a canonical endpoint is neither migrated, warned about nor rewritten', () => {
  const body = JSON.stringify({ server: CANONICAL, token: TOKEN, name: NAME })
  writeSettings(body)
  const result = runLoad()
  expect(result.server).toBe(CANONICAL)
  expect(custodyCalls).toBe(1)
  expect(warningCalls()).toEqual([])
  expect(fs.readFileSync(settingsPath, 'utf8')).toBe(body)
  completedTests++
})

test('nested and special metadata survives the migration rewrite; returned agent paths are normalized', () => {
  const meta = {
    server: `wss://u:${MARK}@${STALE_SSLIP_HOST}/ws/daemon`,
    token: TOKEN,
    name: 'fixture "agent" ✓ \\ tab\t',
    agentPaths: { gemini: '/opt/x y/agent' },
    projectPaths: { 'proj-α': '/work/proj' },
    projectPathSources: { 'proj-α': 'cli' },
    claudeTier: 'pro',
    constructor: { nested: [1, null, { k: 'v' }] },
  }
  writeSettings(JSON.stringify(meta))
  const result = runLoad()
  expect(result.server).toBe(CANONICAL)
  const config = result.config!
  expect(config.name).toBe(meta.name)
  expect(config.agentPaths).toEqual({ agy: '/opt/x y/agent' })
  expect(config.projectPaths).toEqual({ 'proj-α': '/work/proj' })
  expect(config.projectPathSources).toEqual({ 'proj-α': 'cli' })
  expect(config.claudeTier).toBe('pro')
  // The rewrite persists the latest parsed object with only server changed.
  expect(readSettings()).toEqual({ ...meta, server: CANONICAL })
  expect(leaksMarker()).toBe(false)
  completedTests++
})

test('still-malformed initial settings exit before custody and leave their bytes unchanged', () => {
  for (const body of ['', '   \n', 'null', `["${MARK}"]`, 'x'.repeat(64 * 1024) + MARK]) {
    writeSettings(body)
    const result = runLoad()
    expect(result.exited).toBe(1)
    expect(custodyCalls).toBe(0)
    expect(leaksMarker()).toBe(false)
    expect(fs.readFileSync(settingsPath, 'utf8')).toBe(body)
  }
  completedTests++
})
