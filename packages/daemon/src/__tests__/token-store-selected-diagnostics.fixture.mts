// Child fixture for runner-isolation.test.mts. It is NOT discovered by Bun's
// default same-process run: it installs process-global mocks (os, fs, child
// process, network), so it executes only as its own child process with a
// parent-owned HOME. It never deletes HOME and never reaches the real OS vault:
// the only subprocess path that runs is the in-memory keychain callback below.
import { afterAll, beforeEach, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import * as nodeFs from 'node:fs'
import path from 'node:path'
import { assertOwnedRunnerHome, writeOwnedRunnerReceipt } from './runner-isolation-guard.mts'
import { installColdBoundary } from './runner-cold-boundary.mts'

const realRenameSync = nodeFs.renameSync
const realFetch = globalThis.fetch
const originalEnv = {
  HOME: process.env['HOME'],
  BRIDGE_PROFILE: process.env['BRIDGE_PROFILE'],
  JERICO_ISOLATED_HARNESS: process.env['JERICO_ISOLATED_HARNESS'],
  JERICO_HARNESS_FILE_TOKEN_STORE: process.env['JERICO_HARNESS_FILE_TOKEN_STORE'],
}
// Parent-owned HOME: verified before any app or custody import. Read-only here.
const fixtureHome = assertOwnedRunnerHome()
const realFixtureHome = fs.realpathSync(fixtureHome)
// Permitted runtime keychain commands only (executed by app custody code).
const calls: { bin: string; args: string[] }[] = []
const keychain = new Map<string, string>()
const configPaths: string[] = []
let adversarialOutput = false
let failRenamePath = ''
let consoleEvents: Record<string, unknown>[] = []
let originalConsoleLog = console.log
let completedTestCount = 0
// Runtime inert events: each permitted in-memory keychain command that app code
// executed. Incremented ONLY inside securityExec, exactly once per call.
let inertBoundaryEvents = 0
// Positive binding probe events: permitted commands executed only by the probe
// below. Kept separate so the runtime count is measured, not mixed with probes.
let inertProbeEvents = 0
let inertProbing = false
const PERMITTED_SECURITY_COMMANDS: readonly string[] = ['find-generic-password', 'add-generic-password', 'delete-generic-password']

const boundaryRef: { current?: Awaited<ReturnType<typeof installColdBoundary>> } = {}
// The ONLY permitted subprocess behavior: an in-memory keychain over
// /usr/bin/security. Anything else is rejected FIRST, before any inert counting,
// and goes to the shared boundary's denial counters (probe while probing,
// unexpected otherwise). An unsupported security subcommand is rejected the same way.
// The callback accepts unknown inputs because the shared boundary's option type is
// `(...args: unknown[]) => unknown`; a non-string bin, a missing or non-string-array
// args, or any mixed array is rejected by the same counted denial before any counting.
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string')
const securityExec = (bin: unknown, args: unknown): string => {
  const command = isStringArray(args) ? (args[0] ?? '') : ''
  if (typeof bin !== 'string' || !isStringArray(args) || bin !== '/usr/bin/security' || !PERMITTED_SECURITY_COMMANDS.includes(command)) {
    return boundaryRef.current!.denySubprocess(bin, args) as string
  }
  if (inertProbing) {
    inertProbeEvents++
  } else {
    inertBoundaryEvents++
    calls.push({ bin, args: [...args] })
  }
  if (adversarialOutput) throw Object.assign(new Error('security failure'), { status: 1, stderr: 'secret-stderr-marker', stdout: 'secret-stdout-marker' })
  const account = args[args.indexOf('-a') + 1]
  if (command === 'find-generic-password') {
    const token = keychain.get(account)
    if (token !== undefined) return token
    throw Object.assign(new Error('missing'), { status: 44 })
  }
  if (command === 'add-generic-password') {
    if (!args.includes('-U') && keychain.has(account)) {
      throw Object.assign(new Error('duplicate'), { status: 45 })
    }
    keychain.set(account, args[args.indexOf('-w') + 1] ?? '')
    return ''
  }
  if (!keychain.delete(account)) throw Object.assign(new Error('missing'), { status: 44 })
  return ''
}

process.env['HOME'] = fixtureHome
process.env['BRIDGE_PROFILE'] = 'token-diagnostics-fixture'
delete process.env['JERICO_ISOLATED_HARNESS']
delete process.env['JERICO_HARNESS_FILE_TOKEN_STORE']

mock.module('node:fs', () => {
  const renameSync = (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === failRenamePath) throw Object.assign(new Error('injected rename failure'), { code: 'EIO' })
    return realRenameSync(from, to)
  }
  return {
    ...nodeFs,
    renameSync,
    default: { ...nodeFs.default, renameSync },
  }
})

// Cold boundary, including node:os / bare os / default homedir pinned to the
// owned HOME. Every binding is verified inside installColdBoundary before return.
const boundary = await installColdBoundary({ execFileSync: securityExec, homedir: fixtureHome })
boundaryRef.current = boundary

// Positive binding probes, before the token store is imported. The inert
// keychain callback must be the bound execFileSync through every form.
const boundChild = boundary.boundChildProcess
const bareChild = boundary.bareChildProcess
for (const ns of [boundChild, bareChild]) {
  expect(ns['execFileSync']).toBe(securityExec)
  expect((ns['default'] as Record<string, unknown>)['execFileSync']).toBe(securityExec)
}
const boundExec = boundChild['execFileSync'] as (bin: unknown, args: unknown) => unknown
const bareExec = bareChild['execFileSync'] as (bin: unknown, args: unknown) => unknown
// A permitted find on an empty keychain executes through the bound named form
// and the bare form: status-44 branch, probe event, no runtime event.
inertProbing = true
try {
  expect(() => boundExec('/usr/bin/security', ['find-generic-password', '-a', 'probe-account'])).toThrow('missing')
  expect(() => bareExec('/usr/bin/security', ['find-generic-password', '-a', 'probe-account'])).toThrow('missing')
} finally {
  inertProbing = false
}
expect(inertProbeEvents).toBe(2)
// Non-security and unsupported security commands through the bound name are
// denied and counted as denial probes; neither is ever counted as inert.
boundary.state.probing = true
try {
  expect(() => boundExec('/bin/sh', ['-c', 'probe'])).toThrow('DENIED subprocess')
  expect(() => boundExec('/usr/bin/security', ['dump-keychain'])).toThrow('DENIED subprocess')
} finally {
  boundary.state.probing = false
}
expect(inertProbeEvents).toBe(2)
expect(inertBoundaryEvents).toBe(0)
expect(calls).toEqual([])
// Invalid input shapes at the new unknown-typed boundary: non-string or missing
// bin, missing or non-string args, a mixed array and a nested array. Each must take
// the counted denial BEFORE any command check or inert counting. The two earlier
// denial probes leave the subprocess denial counter at 2, so six more gives 8.
boundary.state.probing = true
try {
  expect(() => boundExec(null, ['find-generic-password', '-a', 'probe-account'])).toThrow('DENIED subprocess')
  expect(() => boundExec(42, ['find-generic-password', '-a', 'probe-account'])).toThrow('DENIED subprocess')
  expect(() => boundExec('/usr/bin/security', undefined)).toThrow('DENIED subprocess')
  expect(() => boundExec('/usr/bin/security', 'find-generic-password')).toThrow('DENIED subprocess')
  expect(() => boundExec('/usr/bin/security', ['find-generic-password', '-a', 7])).toThrow('DENIED subprocess')
  expect(() => bareExec('/usr/bin/security', ['find-generic-password', ['-a'], 'x'])).toThrow('DENIED subprocess')
} finally {
  boundary.state.probing = false
}
expect(boundary.state.deniedSubprocessProbes).toBe(8)
expect(inertProbeEvents).toBe(2)
expect(inertBoundaryEvents).toBe(0)
expect(calls).toEqual([])
expect(boundary.state.unexpectedSubprocessCalls).toEqual([])
// Remaining denial table (network, other child_process names, Bun globals,
// fetch, WebSocket). Counts are measured at the real denials.
const probeCounts = boundary.runProbes()
expect(boundary.state.unexpectedSubprocessCalls).toEqual([])
expect(boundary.state.unexpectedNetworkCalls).toEqual([])
// The real fetch stays inaccessible for all app and custody execution; it is
// restored only in afterAll.

const [{ setToken, deleteToken }, { getConfigPath }, { setKeychainExecForTest, setKeychainSleepForTest }] = await Promise.all([
  import('../token-store.js'),
  import('../profile.js'),
  import('../keychain-cli.js'),
])
setKeychainSleepForTest(() => {})
const { parseSecurityInput, secretFromArgs } = await import('./token-custody-fake.ts')
setKeychainExecForTest((argv, _timeoutMs, input) => {
  let args = argv
  if (argv[0] === '-i') {
    const parsed = parseSecurityInput(input)
    args = [...parsed.slice(0, parsed.indexOf('-X')), '-w', secretFromArgs(parsed)]
  }
  try {
    const out = boundExec('/usr/bin/security', args) as string
    return { stdout: out.trim(), stderr: '', exitCode: 0 }
  } catch (err: unknown) {
    const e = err as { status?: number | null; stderr?: string; stdout?: string }
    return { stdout: '', stderr: String(e.stderr ?? ''), exitCode: typeof e.status === 'number' ? e.status : 1 }
  }
})

// Pre-custody: the resolved path is inside the owned HOME, and no custody call has run.
const preCustodyPath = getConfigPath()
expect(path.resolve(preCustodyPath).startsWith(realFixtureHome + path.sep)).toBe(true)
expect(calls).toEqual([])
expect(inertBoundaryEvents).toBe(0)

function setupSettings(token: string): string {
  const configPath = getConfigPath()
  expect(path.resolve(configPath).startsWith(realFixtureHome + path.sep)).toBe(true)
  configPaths.push(configPath)
  fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 })
  fs.chmodSync(path.dirname(configPath), 0o700)
  expect(fs.realpathSync(path.dirname(configPath)).startsWith(realFixtureHome + path.sep)).toBe(true)
  fs.writeFileSync(configPath, JSON.stringify({ server: 'wss://fixture.invalid', token }), { mode: 0o600 })
  return configPath
}

function withCapturedEvents<T>(run: () => T): { value: T; events: Record<string, unknown>[] } {
  consoleEvents = []
  originalConsoleLog = console.log
  console.log = (line: unknown) => {
    try { consoleEvents.push(JSON.parse(String(line))) }
    catch { consoleEvents.push({ raw: String(line) }) }
  }
  try { return { value: run(), events: consoleEvents } }
  finally { console.log = originalConsoleLog }
}

beforeEach(() => {
  keychain.clear()
  calls.length = 0
  adversarialOutput = false
  failRenamePath = ''
  boundary.state.unexpectedNetworkCalls.length = 0
  boundary.state.unexpectedSubprocessCalls.length = 0
})

afterAll(() => {
  setKeychainExecForTest(null)
  setKeychainSleepForTest(null)
  globalThis.fetch = realFetch
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  writeOwnedRunnerReceipt({
    fixture: 'token-diagnostics',
    completedTests: completedTestCount,
    deniedSubprocessProbes: probeCounts.deniedSubprocessProbes,
    deniedNetworkProbes: probeCounts.deniedNetworkProbes,
    handlerSubprocessCalls: boundary.state.unexpectedSubprocessCalls.length,
    handlerNetworkCalls: boundary.state.unexpectedNetworkCalls.length,
    inertBoundaryEvents,
    inertProbeEvents,
    configPaths,
  })
})

test('verified custody retains token and emits one truthful cleanup event after strip failure', () => {
  const configPath = setupSettings('fixture-custody-token')
  failRenamePath = configPath
  const { value, events } = withCapturedEvents(() => setToken('fixture-custody-token'))
  expect(value).toBe('keychain')
  const okEvents = events.filter(event => event['event'] === 'token_store.setToken.ok')
  expect(okEvents).toHaveLength(1)
  expect(okEvents[0]).toMatchObject({ fileCleanup: 'failed' })
  const cleanup = events.filter(event => event['event'] === 'token_store.file.cleanup_failed')
  expect(cleanup).toHaveLength(1)
  expect(cleanup[0]).toMatchObject({ operation: 'setToken', code: 'EIO' })
  expect(JSON.stringify(events)).not.toContain('fixture-custody-token')
  expect(fs.readFileSync(configPath, 'utf8')).toContain('fixture-custody-token')
  expect(calls.length).toBeGreaterThan(0)
  expect(calls.every(call => call.bin === '/usr/bin/security')).toBe(true)
  expect(boundary.state.unexpectedNetworkCalls).toEqual([])
  expect(boundary.state.unexpectedSubprocessCalls).toEqual([])
  completedTestCount++
})

test('delete failure records numeric status without raw security output', () => {
  const configPath = setupSettings('fixture-delete-token')
  adversarialOutput = true
  const { value, events } = withCapturedEvents(() => deleteToken())
  expect(value).toMatchObject({ file: { status: 'removed' }, keychain: 'failed' })
  const failure = events.find(event => event['event'] === 'token_store.keychain.delete_failed')
  expect(failure).toMatchObject({ exitCode: 1 })
  expect(JSON.stringify(events)).not.toContain('secret-stderr-marker')
  expect(JSON.stringify(events)).not.toContain('secret-stdout-marker')
  expect(fs.readFileSync(configPath, 'utf8')).not.toContain('fixture-delete-token')
  expect(calls.length).toBeGreaterThan(0)
  expect(calls.every(call => call.bin === '/usr/bin/security')).toBe(true)
  expect(boundary.state.unexpectedNetworkCalls).toEqual([])
  expect(boundary.state.unexpectedSubprocessCalls).toEqual([])
  completedTestCount++
})
