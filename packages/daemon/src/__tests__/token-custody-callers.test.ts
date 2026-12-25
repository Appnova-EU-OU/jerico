/**
 * Caller, start-gate, heal, probe, uninstall, and runtime-guard tests
 * (SPEC-OPUS 6.2.3–6.2.7 and 6.3).
 *
 * Host safety:
 * - Every Keychain call goes to `FakeKeychain` via `setKeychainExecForTest` /
 *   `setKeychainExecAsyncForTest`, backed by `JERICO_FORBID_REAL_KEYCHAIN=1` preload.
 * - Every `launchctl` / `execSync` / `process.kill` / `process.exit` / hook call
 *   in `runUninstall` goes through explicit `UninstallDeps` fakes.
 * - Every `runAuth` / `runHealKeychain` exit call goes through `spyOn(process, 'exit')`.
 * - Temporary `HOME` directories only — never `~/.jerico` or `~/.bridge`.
 * - HTTP stubs bind only ephemeral loopback `127.0.0.1:0`, closed in `afterEach`.
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  deleteEntry,
  readEntry,
  setKeychainExecAsyncForTest,
  setKeychainExecForTest,
  setKeychainNowForTest,
  setKeychainSleepAsyncForTest,
  setKeychainSleepForTest,
  sweepService,
} from '../keychain-cli.js'
import {
  deleteAllTokens,
  deleteToken,
  getToken,
  getTokenAsync,
  hasToken,
  healToken,
  probeKeychainAcl,
  setPlatformForTest,
  setToken,
  setTokenStoreNowForTest,
  setTokenWithResult,
} from '../token-store.js'
import { loadConfig } from '../config.js'
import { runAuth } from '../commands/auth.js'
import { runHealKeychain } from '../commands/heal-keychain.js'
import {
  TOKEN_STORE_UNAVAILABLE_RETRY_MS,
  evaluateStartupTokenGate,
  evaluateStartupTokenGateAsync,
  registerIdleSignalHandler,
  runStartupTokenGateWithRetry,
  startNonWindowsTokenGate,
  stopNonWindowsTokenGate,
  unregisterIdleSignalHandler,
  wireNonWindowsHealthStartup,
} from '../commands/start.js'
import { runUninstall, type UninstallDeps } from '../commands/uninstall.js'
import { getAuthFailedFlagPath, getConfigPath, getLegacyConfigPath, getLockPath } from '../profile.js'
import {
  isSetupComplete,
  setSetupCheckPlatformForTest,
  setSetupCheckSecurityExecForTest,
  setSetupCheckSleepForTest,
} from '../../../../apps/desktop/src/main/setup-check.ts'
import { FakeKeychain } from './token-custody-fake.js'

class ExitCaught extends Error {
  constructor(readonly code: number) {
    super(`process.exit(${code})`)
  }
}

const ENV_KEYS = [
  'HOME',
  'BRIDGE_PROFILE',
  'BRIDGE_REQUIRE_KEYCHAIN',
  'JERICO_ISOLATED_HARNESS',
  'JERICO_HARNESS_FILE_TOKEN_STORE',
  'BRIDGE_AUTH_TOKEN',
  'NODE_ENV',
] as const

let savedEnv: Record<string, string | undefined> = {}
let savedIsTTY: boolean | undefined
let tmpHome = ''
const spies: Array<{ mockRestore(): void }> = []
let stubServer: http.Server | null = null
const extraServers: http.Server[] = []

// Register cleanup before first use (SPEC-OPUS D3-SOL scope 5).
afterEach(async () => {
  stopNonWindowsTokenGate()
  unregisterIdleSignalHandler()
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: savedIsTTY })
  while (spies.length > 0) spies.pop()!.mockRestore()
  if (stubServer) {
    await new Promise<void>((resolve) => stubServer!.close(() => resolve()))
    stubServer = null
  }
  while (extraServers.length > 0) {
    const srv = extraServers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
  if (savedEnv['NODE_ENV'] !== undefined) process.env['NODE_ENV'] = savedEnv['NODE_ENV']
  else process.env['NODE_ENV'] = 'test'
  setKeychainExecForTest(null)
  setKeychainExecAsyncForTest(null)
  setKeychainSleepForTest(null)
  setKeychainSleepAsyncForTest(null)
  setKeychainNowForTest(null)
  setPlatformForTest(null)
  setTokenStoreNowForTest(null)
  setSetupCheckSecurityExecForTest(null)
  setSetupCheckSleepForTest(null)
  setSetupCheckPlatformForTest(null)
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  if (tmpHome) {
    // Restore permissions in case a test chmod'd a directory 0o000.
    try {
      const profilesDir = path.join(tmpHome, '.jerico', 'profiles')
      if (fs.existsSync(profilesDir)) fs.chmodSync(profilesDir, 0o700)
    } catch { /* ignore */ }
    fs.rmSync(tmpHome, { recursive: true, force: true })
    tmpHome = ''
  }
})

beforeEach(() => {
  savedIsTTY = process.stdin.isTTY
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false })
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-custody-callers-'))
  process.env['HOME'] = tmpHome
  delete process.env['BRIDGE_PROFILE']
  delete process.env['BRIDGE_REQUIRE_KEYCHAIN']
  delete process.env['JERICO_ISOLATED_HARNESS']
  delete process.env['JERICO_HARNESS_FILE_TOKEN_STORE']
  delete process.env['BRIDGE_AUTH_TOKEN']
  setPlatformForTest('darwin')
  setKeychainSleepForTest(() => {})
})

function writeJson(filePath: string, data: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  fs.writeFileSync(filePath, JSON.stringify(data), { mode: 0o600 })
}

async function startValidationStub(): Promise<string> {
  stubServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
  })
  await new Promise<void>((resolve) => stubServer!.listen(0, '127.0.0.1', () => resolve()))
  const addr = stubServer.address() as { port: number }
  return `http://127.0.0.1:${addr.port}`
}

function captureOutput(): { logs: string[]; warns: string[]; errors: string[] } {
  const logs: string[] = []
  const warns: string[] = []
  const errors: string[] = []
  spies.push(
    spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(' ')) }),
    spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { warns.push(args.map(String).join(' ')) }),
    spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(' ')) }),
    spyOn(process.stderr, 'write').mockImplementation(() => true),
  )
  return { logs, warns, errors }
}

function interceptExit(): void {
  spies.push(
    spyOn(process, 'exit').mockImplementation((code?: number) => {
      throw new ExitCaught(code ?? 0)
    }),
  )
}

describe('Path 7 regression & CONVERGED-SPEC points 3 & 4', () => {
  test('Path 7: single denied read with stale staging and file leaves primary A untouched and performs no writes', () => {
    const kc = new FakeKeychain({ default: 'A', _staging_default: 'X' })
    writeJson(getConfigPath(), { server: 'wss://example.invalid/ws/daemon', token: 'X' })
    kc.faultPlan = (idx) => (idx === 0 ? { kind: 'fail', exitCode: 51 } : null)
    setKeychainExecForTest(kc.exec)

    const result = getToken()
    expect(result).toEqual({ found: true, token: 'A', source: 'keychain', status: 'found' })
    expect(kc.entries.get('default')).toBe('A')
    const writeCalls = kc.calls.filter((c) => c.args[0] !== 'find-generic-password')
    expect(writeCalls).toEqual([])
  })

  test('CONVERGED-SPEC 3: false 44 retries after 50 ms and 200 ms before treating entry as absent', () => {
    const sleeps: number[] = []
    setKeychainSleepForTest((ms) => sleeps.push(ms))
    const kc = new FakeKeychain({ default: 'REAL_TOKEN' })
    // First two reads return false 44; third succeeds.
    kc.faultPlan = (idx) => (idx < 2 ? { kind: 'false_44' } : null)
    setKeychainExecForTest(kc.exec)

    const read = readEntry('default')
    expect(read).toEqual({ state: 'present', token: 'REAL_TOKEN' })
    expect(sleeps).toEqual([50, 200])
  })

  test('CONVERGED-SPEC 3: exit 45 on update retries and succeeds when retry commits, never deleting primary', () => {
    const kc = new FakeKeychain({ default: 'OLD_A' })
    // First update returns exit 45 (no effect); second update succeeds.
    kc.faultPlan = (idx, args) => (idx === 0 && args[0] === 'add-generic-password' ? { kind: 'exit45' } : null)
    setKeychainExecForTest(kc.exec)

    const res = setTokenWithResult('NEW_B')
    expect(res).toEqual({ storage: 'keychain' })
    expect(kc.entries.get('default')).toBe('NEW_B')
    const primaryDeletes = kc.calls.filter((c) => c.args[0] === 'delete-generic-password' && c.args.includes('default'))
    expect(primaryDeletes).toEqual([])
  })

  test('CONVERGED-SPEC 3: persistent exit 45 reports not_stored and keeps old token intact', () => {
    const kc = new FakeKeychain({ default: 'OLD_A' })
    kc.faultPlan = (_idx, args) => (args[0] === 'add-generic-password' ? { kind: 'exit45' } : null)
    setKeychainExecForTest(kc.exec)

    const res = setTokenWithResult('NEW_B')
    expect(res).toEqual({ storage: 'none', reason: 'not_stored' })
    expect(kc.entries.get('default')).toBe('OLD_A')
  })

  test('CONVERGED-SPEC 4: locked keychain timeout on read is unknown, never absent', () => {
    const kc = new FakeKeychain({ default: 'OLD_A' })
    kc.locked = true
    setKeychainExecForTest(kc.exec)

    expect(readEntry('default')).toEqual({ state: 'unknown', exitCode: null })
    expect(getToken()).toEqual({ found: false, token: null, source: 'none', status: 'unavailable' })
  })

  test('D-SOL 2: BRIDGE_REQUIRE_KEYCHAIN=1 overrides isolated harness file store', () => {
    const kc = new FakeKeychain()
    kc.locked = true
    setKeychainExecForTest(kc.exec)
    process.env['JERICO_ISOLATED_HARNESS'] = '1'
    process.env['JERICO_HARNESS_FILE_TOKEN_STORE'] = '1'
    process.env['BRIDGE_REQUIRE_KEYCHAIN'] = '1'

    expect(setToken('STRICT_B')).toBe('none')
    expect(fs.existsSync(getConfigPath())).toBe(false)
  })

  test('D3-SOL scope 2b: unreadable stale staging does not block writable primary during auth', () => {
    const kc = new FakeKeychain({ default: 'OLD_A', _staging_default: 'STALE_X' })
    kc.readDenied.add('_staging_default')
    setKeychainExecForTest(kc.exec)

    expect(setTokenWithResult('NEW_B')).toEqual({ storage: 'keychain' })
    expect(kc.entries.get('default')).toBe('NEW_B')
    expect(kc.entries.has('_staging_default')).toBe(false)
  })

  test('Rule 4 (state decides, not exit code): timeout/error after commit still succeeds, and exit 0 without effect fails', () => {
    // 1. Update commits NEW_B, then returns timeout (exitCode: null) -> read-back sees NEW_B -> success!
    const kcLate = new FakeKeychain({ default: 'OLD_A' })
    kcLate.faultPlan = (idx, args) => (idx === 0 && args[0] === 'add-generic-password' ? { kind: 'timeout_with_effect' } : null)
    setKeychainExecForTest(kcLate.exec)
    expect(setTokenWithResult('NEW_B')).toEqual({ storage: 'keychain' })
    expect(kcLate.entries.get('default')).toBe('NEW_B')

    // 2. Update returns exit 0 without modifying P (still OLD_A) -> read-back sees OLD_A -> not_stored!
    const kcSilent = new FakeKeychain({ default: 'OLD_A' })
    const inner = kcSilent.exec
    kcSilent.exec = (args, timeoutMs, input) => {
      if (args[0] === '-i') return { stdout: '', stderr: '', exitCode: 0 }
      return inner(args, timeoutMs, input)
    }
    setKeychainExecForTest(kcSilent.exec)
    expect(setTokenWithResult('NEW_B')).toEqual({ storage: 'none', reason: 'not_stored' })
    expect(kcSilent.entries.get('default')).toBe('OLD_A')
  })
})

describe('real runAuth caller tests (SPEC-OPUS 6.2.4)', () => {
  test('CLI auth when primary stays old exits 1 without success text, flag clear, or settings overwrite', async () => {
    const authUrl = await startValidationStub()
    const kc = new FakeKeychain({ default: 'OLD_A' })
    kc.writeDenied.add('default')
    setKeychainExecForTest(kc.exec)

    const flagPath = getAuthFailedFlagPath()
    fs.mkdirSync(path.dirname(flagPath), { recursive: true, mode: 0o700 })
    fs.writeFileSync(flagPath, JSON.stringify({ reason: 'token_invalid_or_expired' }))

    const out = captureOutput()
    interceptExit()

    let exitCode = -1
    try {
      await runAuth(authUrl, true, 'NEW_B', 'ws://127.0.0.1:3100/ws/daemon')
    } catch (err) {
      if (err instanceof ExitCaught) exitCode = err.code
      else throw err
    }

    expect(exitCode).toBe(1)
    expect(out.logs.join('\n')).not.toContain('Auth successful')
    expect(out.errors.join('\n')).toContain('The new token was not saved')
    expect(fs.existsSync(flagPath)).toBe(true)
    expect(fs.existsSync(getConfigPath())).toBe(false)
    expect(kc.entries.get('default')).toBe('OLD_A')
  })

  test('CLI auth when Keychain locked/unconfirmed exits 1 without success text and mentions Keychain Access', async () => {
    const authUrl = await startValidationStub()
    const kc = new FakeKeychain({ default: 'OLD_A' })
    kc.locked = true
    setKeychainExecForTest(kc.exec)

    const out = captureOutput()
    interceptExit()

    let exitCode = -1
    try {
      await runAuth(authUrl, true, 'NEW_B', 'ws://127.0.0.1:3100/ws/daemon')
    } catch (err) {
      if (err instanceof ExitCaught) exitCode = err.code
      else throw err
    }

    expect(exitCode).toBe(1)
    expect(out.logs.join('\n')).not.toContain('Auth successful')
    expect(out.errors.join('\n')).toContain('Keychain Access')
  })

  test('CLI auth falls back to file only when P is confirmed absent, and succeeds', async () => {
    const authUrl = await startValidationStub()
    const kc = new FakeKeychain()
    kc.writeDenied.add('default')
    setKeychainExecForTest(kc.exec)

    const out = captureOutput()
    interceptExit()

    let exitCode = -1
    try {
      await runAuth(authUrl, true, 'FALLBACK_B', 'ws://127.0.0.1:3100/ws/daemon')
    } catch (err) {
      if (err instanceof ExitCaught) exitCode = err.code
      else throw err
    }

    expect(exitCode).toBe(0)
    expect(out.warns.join('\n')).toContain('plaintext')
    expect(JSON.parse(fs.readFileSync(getConfigPath(), 'utf8')).token).toBe('FALLBACK_B')
  })

  test('strict auth stores in Keychain, strips settings + legacy file, deletes staging, and clears auth_failed flag', async () => {
    const authUrl = await startValidationStub()
    const kc = new FakeKeychain({ default: 'OLD_A', _staging_default: 'OLD_STG' })
    setKeychainExecForTest(kc.exec)
    process.env['BRIDGE_REQUIRE_KEYCHAIN'] = '1'
    writeJson(getConfigPath(), { server: 'ws://127.0.0.1:3100/ws/daemon', token: 'OLD_FILE' })
    writeJson(getLegacyConfigPath(), { server: 'ws://127.0.0.1:3100/ws/daemon', token: 'OLD_LEGACY' })
    const flagPath = getAuthFailedFlagPath()
    fs.writeFileSync(flagPath, JSON.stringify({ reason: 'token_missing' }))

    const out = captureOutput()
    interceptExit()

    let exitCode = -1
    try {
      await runAuth(authUrl, true, 'NEW_B', 'ws://127.0.0.1:3100/ws/daemon')
    } catch (err) {
      if (err instanceof ExitCaught) exitCode = err.code
      else throw err
    }

    expect(exitCode).toBe(0)
    expect(out.logs.join('\n')).toContain('Signed in, stored in the macOS Keychain')
    expect(kc.entries.get('default')).toBe('NEW_B')
    expect(kc.entries.has('_staging_default')).toBe(false)
    expect(JSON.parse(fs.readFileSync(getConfigPath(), 'utf8')).token).toBeUndefined()
    expect(JSON.parse(fs.readFileSync(getLegacyConfigPath(), 'utf8')).token).toBeUndefined()
    expect(fs.existsSync(flagPath)).toBe(false)
  })
})

describe('real runHealKeychain caller tests (SPEC-OPUS 3.3, 4.3, 6.2.4)', () => {
  function invokeHeal(): { code: number; logs: string[]; errors: string[] } {
    const out = captureOutput()
    interceptExit()
    let code = -1
    try {
      runHealKeychain()
    } catch (err) {
      if (err instanceof ExitCaught) code = err.code
      else throw err
    }
    return { code, logs: out.logs, errors: out.errors }
  }

  test('P present: exits 0 without writing, never claims ACL re-applied, clears token_missing flag only', () => {
    const kc = new FakeKeychain({ default: 'GOOD_A' })
    setKeychainExecForTest(kc.exec)
    const flagPath = getAuthFailedFlagPath()
    fs.mkdirSync(path.dirname(flagPath), { recursive: true, mode: 0o700 })
    fs.writeFileSync(flagPath, JSON.stringify({ reason: 'token_missing' }))

    const res = invokeHeal()
    expect(res.code).toBe(0)
    expect(res.logs.join('\n')).toContain('token is stored in the Keychain and readable')
    expect(res.logs.join('\n')).not.toContain('ACL re-applied')
    expect(kc.calls.every((c) => c.args[0] === 'find-generic-password')).toBe(true)
    expect(fs.existsSync(flagPath)).toBe(false)
  })

  test('P present with server-rejection flag: keeps server-rejection flag intact', () => {
    const kc = new FakeKeychain({ default: 'GOOD_A' })
    setKeychainExecForTest(kc.exec)
    const flagPath = getAuthFailedFlagPath()
    fs.mkdirSync(path.dirname(flagPath), { recursive: true, mode: 0o700 })
    fs.writeFileSync(flagPath, JSON.stringify({ failedAt: 1, reason: 'token_invalid_or_expired' }))

    const res = invokeHeal()
    expect(res.code).toBe(0)
    expect(fs.existsSync(flagPath)).toBe(true)
  })

  test('F and S without P: moves F to P (without -U), strips F, keeps S', () => {
    const kc = new FakeKeychain({ _staging_default: 'STG_OLD' })
    setKeychainExecForTest(kc.exec)
    writeJson(getConfigPath(), { server: 'wss://example.invalid/ws/daemon', token: 'FILE_A' })

    const res = invokeHeal()
    expect(res.code).toBe(0)
    expect(kc.entries.get('default')).toBe('FILE_A')
    expect(kc.entries.get('_staging_default')).toBe('STG_OLD')
    expect(JSON.parse(fs.readFileSync(getConfigPath(), 'utf8')).token).toBeUndefined()
    const addCall = kc.calls.find((c) => c.args[0] === 'add-generic-password')
    expect(addCall?.args.includes('-U')).toBe(false)
  })

  test('S only: promotes S to P, deletes S, exits 0', () => {
    const kc = new FakeKeychain({ _staging_default: 'STG_A' })
    setKeychainExecForTest(kc.exec)

    const res = invokeHeal()
    expect(res.code).toBe(0)
    expect(kc.entries.get('default')).toBe('STG_A')
    expect(kc.entries.has('_staging_default')).toBe(false)
  })

  test('no token anywhere exits 3', () => {
    const kc = new FakeKeychain()
    setKeychainExecForTest(kc.exec)
    expect(invokeHeal().code).toBe(3)
  })

  test('locked keychain exits 75 and changes nothing even if stale file exists', () => {
    const kc = new FakeKeychain({ default: 'GOOD_A' })
    kc.locked = true
    setKeychainExecForTest(kc.exec)
    writeJson(getConfigPath(), { token: 'STALE_F' })

    expect(invokeHeal().code).toBe(75)
    expect(kc.entries.get('default')).toBe('GOOD_A')
    expect(JSON.parse(fs.readFileSync(getConfigPath(), 'utf8')).token).toBe('STALE_F')
  })

  test('write failure during heal exits 1, keeps source copy, never writes plaintext', () => {
    const kc = new FakeKeychain({ _staging_default: 'STG_A' })
    kc.writeDenied.add('default')
    setKeychainExecForTest(kc.exec)

    expect(invokeHeal().code).toBe(1)
    expect(kc.entries.get('_staging_default')).toBe('STG_A')
    expect(fs.existsSync(getConfigPath())).toBe(false)
  })
})

describe('start gate tests (SPEC-OPUS 6.2.5)', () => {
  test('staging-only token connects and hasToken() agrees with getToken()', () => {
    const kc = new FakeKeychain({ _staging_default: 'STG_A' })
    setKeychainExecForTest(kc.exec)

    expect(hasToken()).toBe(true)
    const decision = evaluateStartupTokenGate({ platform: 'darwin', log: () => {} })
    expect(decision.action).toBe('connect')
    expect(decision.token).toEqual({ found: true, token: 'STG_A', source: 'staging', status: 'found' })
  })

  test('locked keychain writes NO auth_failed flag, logs unavailable, and connects once unlocked', () => {
    const kc = new FakeKeychain({ default: 'GOOD_A' })
    kc.locked = true
    setKeychainExecForTest(kc.exec)
    const events: string[] = []
    captureOutput()

    const first = evaluateStartupTokenGate({ platform: 'darwin', log: (e) => events.push(e) })
    expect(first.action).toBe('retry_unavailable')
    expect(events).toContain('lifecycle.start.token_store_unavailable')
    expect(fs.existsSync(getAuthFailedFlagPath())).toBe(false)

    kc.locked = false
    const second = evaluateStartupTokenGate({ platform: 'darwin', log: (e) => events.push(e) })
    expect(second.action).toBe('connect')
    expect(second.token.token).toBe('GOOD_A')
  })

  test('missing token writes JSON {"reason":"token_missing"} flag; token found clears empty and token_missing flags but never server rejection', () => {
    const kc = new FakeKeychain()
    setKeychainExecForTest(kc.exec)
    captureOutput()
    const flagPath = getAuthFailedFlagPath()
    fs.mkdirSync(path.dirname(flagPath), { recursive: true, mode: 0o700 })

    // Missing writes structured reason
    const missing = evaluateStartupTokenGate({ flagPath, platform: 'darwin', log: () => {} })
    expect(missing.action).toBe('auth_failed')
    expect(JSON.parse(fs.readFileSync(flagPath, 'utf8'))).toEqual({ reason: 'token_missing' })

    // Token found clears token_missing flag
    kc.entries.set('default', 'GOOD_A')
    const afterMissing = evaluateStartupTokenGate({ flagPath, platform: 'darwin', log: () => {} })
    expect(afterMissing.action).toBe('connect')
    expect(fs.existsSync(flagPath)).toBe(false)

    // Token found clears empty legacy flag
    fs.writeFileSync(flagPath, '')
    const afterEmpty = evaluateStartupTokenGate({ flagPath, platform: 'darwin', log: () => {} })
    expect(afterEmpty.action).toBe('connect')
    expect(fs.existsSync(flagPath)).toBe(false)

    // Token found does NOT clear server-rejection flag
    fs.writeFileSync(flagPath, JSON.stringify({ failedAt: 123, reason: 'token_invalid_or_expired' }))
    const afterReject = evaluateStartupTokenGate({ flagPath, platform: 'darwin', log: () => {} })
    expect(afterReject.action).toBe('auth_failed')
    expect(fs.existsSync(flagPath)).toBe(true)
  })
})

describe('uninstall tests (SPEC-OPUS 6.2.6)', () => {
  function createSafeUninstallDeps(overrides: Partial<UninstallDeps> = {}): {
    deps: UninstallDeps
    execCalls: string[]
    killCalls: Array<{ pid: number; signal?: string | number }>
  } {
    const execCalls: string[] = []
    const killCalls: Array<{ pid: number; signal?: string | number }> = []
    const deps: UninstallDeps = {
      execSync: ((cmd: string) => {
        execCalls.push(String(cmd))
        return Buffer.from('')
      }) as unknown as UninstallDeps['execSync'],
      killProcess: ((pid: number, signal?: string | number) => {
        killCalls.push({ pid, signal })
        return true
      }) as UninstallDeps['killProcess'],
      removeHookBlock: async () => 'installed',
      hasOtherLiveDaemonLock: () => false,
      sharedHelperIsReferenced: () => true,
      exit: (code: number) => {
        throw new ExitCaught(code)
      },
      ...overrides,
    }
    return { deps, execCalls, killCalls }
  }

  test('global uninstall removes named, orphaned, staged, probe, legacy, and temp residue via service sweep', async () => {
    const kc = new FakeKeychain({
      default: 'PROD_TOK',
      _staging_default: 'PROD_STG',
      dev: 'DEV_TOK',
      _staging_dev: 'DEV_STG',
      'orphaned-profile': 'ORPHAN_TOK',
      _permission_check: 'PROBE_TOK',
    })
    setKeychainExecForTest(kc.exec)
    writeJson(getConfigPath(null), { server: 'wss://a', token: 'PROD_FILE' })
    writeJson(getLegacyConfigPath(), { server: 'wss://a', token: 'LEG_FILE' })
    writeJson(getConfigPath('dev'), { server: 'ws://localhost:3100/ws/daemon', token: 'DEV_FILE' })
    const tmpResidue = path.join(path.dirname(getConfigPath(null)), '.settings.json.9999.deadbeef.tmp')
    fs.writeFileSync(tmpResidue, JSON.stringify({ token: 'TMP_TOK' }), { mode: 0o600 })

    captureOutput()
    const { deps, execCalls } = createSafeUninstallDeps()

    let exitCode = -1
    try {
      await runUninstall({ dryRun: false, force: true }, deps)
    } catch (err) {
      if (err instanceof ExitCaught) exitCode = err.code
      else throw err
    }

    expect(exitCode).toBe(0)
    expect(execCalls.some((c) => c.includes('launchctl bootout'))).toBe(true)
    expect(kc.entries.size).toBe(0)
    expect(fs.existsSync(tmpResidue)).toBe(false)
    expect(JSON.parse(fs.readFileSync(getLegacyConfigPath(), 'utf8')).token).toBeUndefined()
    expect(JSON.parse(fs.readFileSync(getConfigPath('dev'), 'utf8')).token).toBeUndefined()
  })

  test('unreadable profiles directory fails inventory yet still sweeps Keychain and exits 1', async () => {
    const kc = new FakeKeychain({ default: 'PROD_TOK', orphan: 'ORPHAN_TOK' })
    setKeychainExecForTest(kc.exec)
    const profilesDir = path.join(tmpHome, '.jerico', 'profiles')
    fs.mkdirSync(profilesDir, { recursive: true, mode: 0o700 })
    // Replace profiles directory with a regular file so strict inventory fails reliably even under root/macOS ACLs.
    fs.rmdirSync(profilesDir)
    fs.writeFileSync(profilesDir, 'not-a-dir')

    const out = captureOutput()
    const { deps } = createSafeUninstallDeps()

    let exitCode = -1
    try {
      await runUninstall({ dryRun: false, force: true }, deps)
    } catch (err) {
      if (err instanceof ExitCaught) exitCode = err.code
      else throw err
    }

    expect(exitCode).toBe(1)
    expect(kc.entries.size).toBe(0) // sweep still ran!
    expect(out.errors.join('\n')).toContain('inventory')
    expect(out.errors.join('\n')).not.toContain('PROD_TOK')
    expect(out.errors.join('\n')).not.toContain('ORPHAN_TOK')
  })

  test('named uninstall followed by global uninstall retry cleans everything cleanly', async () => {
    const kc = new FakeKeychain({ dev: 'DEV_TOK', _staging_dev: 'DEV_STG', default: 'PROD_TOK' })
    setKeychainExecForTest(kc.exec)
    writeJson(getConfigPath('dev'), { token: 'DEV_F' })
    writeJson(getConfigPath(null), { token: 'PROD_F' })

    captureOutput()
    const { deps } = createSafeUninstallDeps()

    // Named uninstall removes only dev
    process.env['BRIDGE_PROFILE'] = 'dev'
    let code1 = -1
    try { await runUninstall({ dryRun: false, force: true }, deps) }
    catch (err) { if (err instanceof ExitCaught) code1 = err.code; else throw err }
    expect(code1).toBe(0)
    expect(kc.entries.has('dev')).toBe(false)
    expect(kc.entries.has('_staging_dev')).toBe(false)
    expect(kc.entries.get('default')).toBe('PROD_TOK')

    // Global uninstall removes remaining prod
    delete process.env['BRIDGE_PROFILE']
    let code2 = -1
    try { await runUninstall({ dryRun: false, force: true }, deps) }
    catch (err) { if (err instanceof ExitCaught) code2 = err.code; else throw err }
    expect(code2).toBe(0)
    expect(kc.entries.size).toBe(0)
  })

  test('denied delete fails uninstall, names store without secret, and notes rerunning is safe', async () => {
    const kc = new FakeKeychain({ default: 'SECRET_TOKEN_123' })
    kc.deleteDenied.add('default')
    setKeychainExecForTest(kc.exec)

    const out = captureOutput()
    const { deps } = createSafeUninstallDeps()

    let exitCode = -1
    try { await runUninstall({ dryRun: false, force: true }, deps) }
    catch (err) { if (err instanceof ExitCaught) exitCode = err.code; else throw err }

    expect(exitCode).toBe(1)
    const errText = out.errors.join('\n')
    expect(errText).toContain('keychain')
    expect(errText).toContain('running uninstall again is safe')
    expect(errText).not.toContain('SECRET_TOKEN_123')
  })

  test('PR1-FIX2 item 2: unnamed macOS uninstall reports success (exit 0 and clean text) after transient first delete failure followed by clean sweep', async () => {
    for (const failAccount of ['default', '_staging_default'] as const) {
      const kc = new FakeKeychain({ default: 'PROD_TOK', _staging_default: 'STG_TOK' })
      let failedOnce = false
      kc.faultPlan = (_idx, args) => {
        if (!failedOnce && args[0] === 'delete-generic-password' && args.includes('-a') && args[args.indexOf('-a') + 1] === failAccount) {
          failedOnce = true
          return { kind: 'fail', exitCode: 36 }
        }
        return null
      }
      setKeychainExecForTest(kc.exec)
      const out = captureOutput()
      const { deps, execCalls } = createSafeUninstallDeps()

      let exitCode = -1
      try { await runUninstall({ dryRun: false, force: true }, deps) }
      catch (err) { if (err instanceof ExitCaught) exitCode = err.code; else throw err }

      expect(failedOnce).toBe(true)
      expect(execCalls.some((c) => c.includes('launchctl bootout'))).toBe(true)
      expect(kc.entries.size).toBe(0)
      expect(exitCode).toBe(0)
      const allOutput = [...out.logs, ...out.warns, ...out.errors].join('\n')
      expect(allOutput).not.toContain('Token cleanup incomplete')
      expect(allOutput).not.toContain('cleanup_failed')
      expect(allOutput).not.toContain('Global token cleanup incomplete')
      expect(out.logs.join('\n')).toContain('uninstall.token.cleanup_complete')
      expect(out.logs.join('\n')).toContain('uninstall.token.all_keychain_cleanup_complete')
    }
  })

  test('PR1-FIX2 item 2: unnamed macOS keeps file, legacy, inventory, and failed/unconfirmed sweep failures as exit 1 with matching text', async () => {
    // 1. File failure (symlinked settings.json) + transient Keychain failure + clean sweep -> exit 1 naming settings, NOT keychain.
    {
      const kc = new FakeKeychain({ default: 'PROD_TOK' })
      let failedOnce = false
      kc.faultPlan = (_idx, args) => {
        if (!failedOnce && args[0] === 'delete-generic-password' && args.includes('-a') && args[args.indexOf('-a') + 1] === 'default') {
          failedOnce = true
          return { kind: 'fail', exitCode: 36 }
        }
        return null
      }
      setKeychainExecForTest(kc.exec)
      const target = path.join(tmpHome, 'target-settings.json')
      writeJson(target, { server: 'wss://a', token: 'TOK_FILE' })
      const cfgPath = getConfigPath(null)
      fs.mkdirSync(path.dirname(cfgPath), { recursive: true, mode: 0o700 })
      fs.symlinkSync(target, cfgPath)

      const out = captureOutput()
      const { deps } = createSafeUninstallDeps()
      let exitCode = -1
      try { await runUninstall({ dryRun: false, force: true }, deps) }
      catch (err) { if (err instanceof ExitCaught) exitCode = err.code; else throw err }

      expect(exitCode).toBe(1)
      expect(kc.entries.size).toBe(0)
      expect(out.errors.join('\n')).toContain('settings')
      expect(out.errors.join('\n')).not.toContain('keychain')
      fs.unlinkSync(cfgPath)
    }

    // 2. Legacy file failure (symlinked ~/.bridge/config.json) + transient Keychain failure + clean sweep -> exit 1 naming legacy, NOT keychain.
    {
      const kc = new FakeKeychain({ default: 'PROD_TOK' })
      let failedOnce = false
      kc.faultPlan = (_idx, args) => {
        if (!failedOnce && args[0] === 'delete-generic-password' && args.includes('-a') && args[args.indexOf('-a') + 1] === 'default') {
          failedOnce = true
          return { kind: 'fail', exitCode: 36 }
        }
        return null
      }
      setKeychainExecForTest(kc.exec)
      const target = path.join(tmpHome, 'target-legacy.json')
      writeJson(target, { token: 'LEG_TOK' })
      const legPath = getLegacyConfigPath()
      fs.mkdirSync(path.dirname(legPath), { recursive: true, mode: 0o700 })
      fs.symlinkSync(target, legPath)

      const out = captureOutput()
      const { deps } = createSafeUninstallDeps()
      let exitCode = -1
      try { await runUninstall({ dryRun: false, force: true }, deps) }
      catch (err) { if (err instanceof ExitCaught) exitCode = err.code; else throw err }

      expect(exitCode).toBe(1)
      expect(kc.entries.size).toBe(0)
      expect(out.errors.join('\n')).toContain('legacy')
      expect(out.errors.join('\n')).not.toContain('keychain')
      fs.unlinkSync(legPath)
    }

    // 3. Inventory failure + transient Keychain failure + clean sweep -> exit 1 naming inventory, NOT keychain.
    {
      const kc = new FakeKeychain({ default: 'PROD_TOK' })
      let failedOnce = false
      kc.faultPlan = (_idx, args) => {
        if (!failedOnce && args[0] === 'delete-generic-password' && args.includes('-a') && args[args.indexOf('-a') + 1] === 'default') {
          failedOnce = true
          return { kind: 'fail', exitCode: 36 }
        }
        return null
      }
      setKeychainExecForTest(kc.exec)
      const profilesPath = path.join(tmpHome, '.jerico', 'profiles')
      fs.mkdirSync(path.dirname(profilesPath), { recursive: true, mode: 0o700 })
      fs.writeFileSync(profilesPath, 'not-a-dir')

      const out = captureOutput()
      const { deps } = createSafeUninstallDeps()
      let exitCode = -1
      try { await runUninstall({ dryRun: false, force: true }, deps) }
      catch (err) { if (err instanceof ExitCaught) exitCode = err.code; else throw err }

      expect(exitCode).toBe(1)
      expect(kc.entries.size).toBe(0)
      expect(out.errors.join('\n')).toContain('inventory')
      expect(out.errors.join('\n')).not.toContain('keychain')
      fs.unlinkSync(profilesPath)
    }

    // 4. Unconfirmed global sweep (final service-only find returns exit 36 instead of 44) -> exit 1 naming keychain.
    {
      const kc = new FakeKeychain({ default: 'PROD_TOK' })
      let failedOnce = false
      kc.faultPlan = (_idx, args) => {
        if (!failedOnce && args[0] === 'delete-generic-password' && args.includes('-a') && args[args.indexOf('-a') + 1] === 'default') {
          failedOnce = true
          return { kind: 'fail', exitCode: 36 }
        }
        if (args[0] === 'find-generic-password' && !args.includes('-a')) {
          return { kind: 'fail', exitCode: 36 }
        }
        return null
      }
      setKeychainExecForTest(kc.exec)
      const out = captureOutput()
      const { deps } = createSafeUninstallDeps()
      let exitCode = -1
      try { await runUninstall({ dryRun: false, force: true }, deps) }
      catch (err) { if (err instanceof ExitCaught) exitCode = err.code; else throw err }

      expect(exitCode).toBe(1)
      expect(out.errors.join('\n')).toContain('keychain')
    }
  })

  test('PR1-FIX2 item 2: named macOS, Linux, and Windows uninstall error semantics do not change', async () => {
    // Named macOS profile: no global sweep, transient first delete failure stays exit 1.
    {
      process.env['BRIDGE_PROFILE'] = 'dev'
      const kc = new FakeKeychain({ dev: 'DEV_TOK' })
      let failedOnce = false
      kc.faultPlan = (_idx, args) => {
        if (!failedOnce && args[0] === 'delete-generic-password' && args.includes('-a') && args[args.indexOf('-a') + 1] === 'dev') {
          failedOnce = true
          return { kind: 'fail', exitCode: 36 }
        }
        return null
      }
      setKeychainExecForTest(kc.exec)
      const out = captureOutput()
      const { deps } = createSafeUninstallDeps()
      let exitCode = -1
      try { await runUninstall({ dryRun: false, force: true }, deps) }
      catch (err) { if (err instanceof ExitCaught) exitCode = err.code; else throw err }

      expect(exitCode).toBe(1)
      expect(out.errors.join('\n')).toContain('keychain: 1')
      delete process.env['BRIDGE_PROFILE']
    }

    // Linux: symlinked settings.json stays exit 1.
    {
      setPlatformForTest('linux')
      const target = path.join(tmpHome, 'linux-target.json')
      writeJson(target, { token: 'LINUX_TOK' })
      const cfgPath = getConfigPath(null)
      fs.mkdirSync(path.dirname(cfgPath), { recursive: true, mode: 0o700 })
      fs.symlinkSync(target, cfgPath)
      const out = captureOutput()
      const { deps } = createSafeUninstallDeps()
      let exitCode = -1
      try { await runUninstall({ dryRun: false, force: true }, deps) }
      catch (err) { if (err instanceof ExitCaught) exitCode = err.code; else throw err }

      expect(exitCode).toBe(1)
      expect(out.warns.join('\n')).toContain('uninstall.token.cleanup_failed')
      fs.unlinkSync(cfgPath)
    }

    // Windows: failed DPAPI delete stays exit 1.
    {
      setPlatformForTest('win32')
      const out = captureOutput()
      const { deps } = createSafeUninstallDeps({
        winStopDaemon: () => ({ ok: true }),
        deleteToken: () => ({ file: { status: 'absent' }, keychain: 'not_applicable', dpapi: 'failed' }),
      })
      let exitCode = -1
      try { await runUninstall({ dryRun: false, force: true }, deps) }
      catch (err) { if (err instanceof ExitCaught) exitCode = err.code; else throw err }

      expect(exitCode).toBe(1)
      expect(out.warns.join('\n')).toContain('uninstall.token.cleanup_failed')
      setPlatformForTest('darwin')
    }
  })

  test('service sweep stops and fails after 64 deletions or 60 s budget', () => {
    // 65 entries -> hits 64 deletion cap -> fails
    const many: Record<string, string> = {}
    for (let i = 0; i < 65; i++) many[`acct-${i}`] = `tok-${i}`
    const kcCap = new FakeKeychain(many)
    setKeychainExecForTest(kcCap.exec)
    expect(sweepService()).toBe('failed')
    expect(kcCap.entries.size).toBe(1)

    // 60 s budget exceeded -> fails
    const kcBudget = new FakeKeychain({ a: '1', b: '2', c: '3' })
    setKeychainExecForTest(kcBudget.exec)
    let t = 1_000
    setKeychainNowForTest(() => { t += 40_000; return t })
    expect(sweepService()).toBe('failed')

    // deleteAllTokens also enforces budget
    const kcAll = new FakeKeychain({ a: '1', b: '2' })
    setKeychainExecForTest(kcAll.exec)
    let t2 = 1_000
    setTokenStoreNowForTest(() => { t2 += 40_000; return t2 })
    expect(deleteAllTokens().status).toBe('failed')
  })
})

describe('probeKeychainAcl tests (SPEC-OPUS 6.2.7)', () => {
  test('overwrites existing residue and succeeds even when cleanup delete is denied', () => {
    const kc = new FakeKeychain({ _permission_check: 'OLD_RESIDUE', _staging__permission_check: 'OLD_STG' })
    kc.deleteDenied.add('_permission_check')
    kc.deleteDenied.add('_staging__permission_check')
    setKeychainExecForTest(kc.exec)
    captureOutput()

    expect(probeKeychainAcl()).toBe(true)
    expect(kc.entries.get('_permission_check')).not.toBe('OLD_RESIDUE')
  })

  test('retries once when a concurrent probe overwrites _permission_check', () => {
    const kc = new FakeKeychain()
    // On the first readback (call index 1), simulate another probe's random value.
    const inner = kc.exec
    kc.exec = (args, timeoutMs, input) => {
      const res = inner(args, timeoutMs, input)
      if (kc.calls.length === 2 && args[0] === 'find-generic-password') {
        return { stdout: 'other-probe-random-token', stderr: '', exitCode: 0 }
      }
      return res
    }
    setKeychainExecForTest(kc.exec)
    captureOutput()

    expect(probeKeychainAcl()).toBe(true)
    expect(kc.entries.has('_permission_check')).toBe(false)
  })
})

describe('runtime and release guards (SPEC-OPUS 6.3 + host safety)', () => {
  test('preload sets JERICO_FORBID_REAL_KEYCHAIN=1 and refuses unmocked child calls', () => {
    expect(process.env['JERICO_FORBID_REAL_KEYCHAIN']).toBe('1')
    // Without a fake installed in-process, direct calls are refused immediately.
    setKeychainExecForTest(null)
    expect(readEntry('default')).toEqual({ state: 'unknown', exitCode: null })
    expect(deleteEntry('default')).toBe('failed')

    // Spawn a child inheriting JERICO_FORBID_REAL_KEYCHAIN=1 (like uninstall tests)
    // and assert it refuses before touching /usr/bin/security.
    const keychainCliPath = path.resolve(import.meta.dir, '../keychain-cli.ts')
    const tokenStorePath = path.resolve(import.meta.dir, '../token-store.ts')
    const child = Bun.spawnSync(
      [
        process.execPath,
        '-e',
        `const kc = await import(${JSON.stringify(keychainCliPath)});`
        + `const ts = await import(${JSON.stringify(tokenStorePath)});`
        + `console.log(JSON.stringify({ read: kc.readEntry('default'), del: kc.deleteEntry('default'), delTok: ts.deleteToken().keychain }));`,
      ],
      {
        env: { ...process.env, HOME: tmpHome, BRIDGE_PROFILE: '' },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    expect(child.exitCode).toBe(0)
    const lastLine = child.stdout.toString('utf8').trim().split('\n').at(-1)!
    const parsed = JSON.parse(lastLine) as { read: { state: string }; del: string; delTok: string }
    expect(parsed.read.state).toBe('unknown')
    expect(parsed.del).toBe('failed')
    if (process.platform === 'darwin') {
      expect(parsed.delTok).toBe('failed')
    }
  })

  test('test seams cannot be activated outside NODE_ENV=test', () => {
    process.env['NODE_ENV'] = 'production'
    expect(() => setKeychainExecForTest(() => ({ stdout: '', stderr: '', exitCode: 44 }))).toThrow()
    expect(() => setKeychainExecAsyncForTest(async () => ({ stdout: '', stderr: '', exitCode: 44 }))).toThrow()
    expect(() => setKeychainSleepForTest(() => {})).toThrow()
    expect(() => setKeychainSleepAsyncForTest(async () => {})).toThrow()
    expect(() => setPlatformForTest('darwin')).toThrow()
    expect(() => setSetupCheckSecurityExecForTest(() => ({ stdout: '', exitCode: 44 }))).toThrow()
  })
})

describe('desktop setup-check.ts runtime tests (SPEC-OPUS 4.5 + CONVERGED-SPEC 3)', () => {
  function prepareDesktopSettings(extra: Record<string, unknown> = {}): void {
    writeJson(getConfigPath(), { server: 'wss://example.invalid/ws/daemon', ...extra })
    const plistDir = path.join(tmpHome, 'Library', 'LaunchAgents')
    fs.mkdirSync(plistDir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(plistDir, 'com.jerico.bridge-agent.plist'), '<plist><key>ProgramArguments</key></plist>')
  }

  test('single false 44 recovers on retry after 50 ms', () => {
    prepareDesktopSettings()
    setSetupCheckPlatformForTest('darwin')
    const sleeps: number[] = []
    let calls = 0
    setSetupCheckSleepForTest((ms) => sleeps.push(ms))
    setSetupCheckSecurityExecForTest((args) => {
      const acct = args[args.indexOf('-a') + 1]
      if (acct === 'default') {
        calls++
        return calls === 1 ? { stdout: '', exitCode: 44 } : { stdout: 'PRIM_TOK', exitCode: 0 }
      }
      return { stdout: '', exitCode: 44 }
    })
    expect(isSetupComplete()).toBe(true)
    expect(sleeps).toEqual([50])
  })

  test('primary confirmed 44 checks _staging_<account> before deciding missing', () => {
    prepareDesktopSettings()
    setSetupCheckPlatformForTest('darwin')
    const sleeps: number[] = []
    const seen: string[] = []
    setSetupCheckSleepForTest((ms) => sleeps.push(ms))
    setSetupCheckSecurityExecForTest((args) => {
      const acct = args[args.indexOf('-a') + 1]!
      seen.push(acct)
      if (acct === '_staging_default') return { stdout: 'STG_TOK', exitCode: 0 }
      return { stdout: '', exitCode: 44 }
    })
    expect(isSetupComplete()).toBe(true)
    expect(seen).toEqual(['default', 'default', 'default', '_staging_default'])
    expect(sleeps).toEqual([50, 200])
  })

  test('primary unknown (locked timeout) falls back to file only and does not read _staging_', () => {
    prepareDesktopSettings()
    setSetupCheckPlatformForTest('darwin')
    captureOutput()
    const seen: string[] = []
    setSetupCheckSleepForTest(() => {})
    setSetupCheckSecurityExecForTest((args) => {
      seen.push(args[args.indexOf('-a') + 1]!)
      return { stdout: '', exitCode: null, reason: 'timeout' }
    })
    expect(isSetupComplete()).toBe(false)
    expect(seen).toEqual(['default'])
  })

  test('linux setup-check path is unchanged (settings.token only, never calls security)', () => {
    prepareDesktopSettings({ token: 'LINUX_TOK' })
    setSetupCheckPlatformForTest('linux')
    let securityCalled = false
    setSetupCheckSecurityExecForTest(() => { securityCalled = true; return { stdout: '', exitCode: 44 } })
    expect(isSetupComplete()).toBe(true)
    expect(securityCalled).toBe(false)
  })
})

describe('PR1-FIX1 regressions: B2 file reader, B3 heal-keychain, F2 clean sweep, F4 Linux auth warn, F7 help text', () => {
  test('B2: Linux follows symlinked settings.json and falls through to legacy config on unparseable settings.json', () => {
    setPlatformForTest('linux')
    const targetFile = path.join(tmpHome, 'real-settings.json')
    writeJson(targetFile, { server: 'wss://example.invalid/ws/daemon', token: 'LINUX_SYMLINK_TOK' })
    const cfgPath = getConfigPath()
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true, mode: 0o700 })
    fs.symlinkSync(targetFile, cfgPath)

    expect(getToken()).toEqual({ found: true, token: 'LINUX_SYMLINK_TOK', source: 'file' })

    // Replace with unparseable primary + valid legacy file -> falls through to legacy.
    fs.unlinkSync(cfgPath)
    fs.writeFileSync(cfgPath, '{not valid json', { mode: 0o600 })
    writeJson(getLegacyConfigPath(), { server: 'wss://example.invalid/ws/daemon', token: 'LINUX_LEGACY_TOK' })
    captureOutput()
    expect(getToken()).toEqual({ found: true, token: 'LINUX_LEGACY_TOK', source: 'file' })
  })

  test('B2: macOS follows symlinked settings.json for reading, refuses symlink for writing/stripping, and keeps absent vs unreadable', () => {
    const kc = new FakeKeychain()
    setKeychainExecForTest(kc.exec)
    captureOutput()

    const targetFile = path.join(tmpHome, 'real-mac-settings.json')
    writeJson(targetFile, { server: 'wss://example.invalid/ws/daemon', token: 'MAC_SYMLINK_TOK' })
    const cfgPath = getConfigPath()
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true, mode: 0o700 })
    fs.symlinkSync(targetFile, cfgPath)

    // Reading follows symlink.
    expect(getToken()).toEqual({ found: true, token: 'MAC_SYMLINK_TOK', source: 'file', status: 'found' })

    // Stripping still refuses symlink.
    const delRes = deleteToken()
    expect(delRes.file.status).toBe('failed')

    // Writing fallback still refuses symlink.
    kc.writeDenied.add('default')
    const writeRes = setTokenWithResult('NEW_TOK')
    expect(writeRes).toEqual({ storage: 'none', reason: 'store_unavailable' })

    // Unparseable regular file stays 'unavailable' (distinct from 'missing').
    kc.writeDenied.clear()
    fs.unlinkSync(cfgPath)
    fs.writeFileSync(cfgPath, '{broken json', { mode: 0o600 })
    expect(getToken()).toEqual({ found: false, token: null, source: 'none', status: 'unavailable' })
  })

  test('B3: heal-keychain never reports success or exits 0 on Linux or isolated harness (exits 1 with token, 3 without)', () => {
    // Linux with token present -> failed / exit 1
    setPlatformForTest('linux')
    writeJson(getConfigPath(), { token: 'LINUX_TOK' })
    expect(healToken()).toEqual({ status: 'failed' })
    {
      const out = captureOutput()
      interceptExit()
      let code = -1
      try { runHealKeychain() } catch (e) { if (e instanceof ExitCaught) code = e.code; else throw e }
      expect(code).toBe(1)
      expect(out.logs.join('\n')).not.toContain('stored in the Keychain')
    }

    // Linux with no token -> missing / exit 3
    fs.unlinkSync(getConfigPath())
    expect(healToken()).toEqual({ status: 'missing' })

    // Isolated harness on darwin with token present -> failed / exit 1
    setPlatformForTest('darwin')
    process.env['JERICO_ISOLATED_HARNESS'] = '1'
    process.env['JERICO_HARNESS_FILE_TOKEN_STORE'] = '1'
    writeJson(getConfigPath(), { token: 'HARNESS_TOK' })
    expect(healToken()).toEqual({ status: 'failed' })
    {
      const out = captureOutput()
      interceptExit()
      let code = -1
      try { runHealKeychain() } catch (e) { if (e instanceof ExitCaught) code = e.code; else throw e }
      expect(code).toBe(1)
      expect(out.logs.join('\n')).not.toContain('stored in the Keychain')
    }
  })

  test('F2: deleteAllTokens reports success after a clean sweep and confirmed absent even if an earlier per-account delete failed transiently', () => {
    const kc = new FakeKeychain({ default: 'PROD_TOK' })
    let sawAccountDelete = false
    kc.faultPlan = (_idx, args) => {
      // Fail the targeted delete-generic-password -a default once transiently; let the sweep remove it.
      if (!sawAccountDelete && args[0] === 'delete-generic-password' && args.includes('-a') && args[args.indexOf('-a') + 1] === 'default') {
        sawAccountDelete = true
        return { kind: 'fail', exitCode: 36 }
      }
      return null
    }
    setKeychainExecForTest(kc.exec)
    captureOutput()

    const res = deleteAllTokens()
    expect(sawAccountDelete).toBe(true)
    expect(kc.entries.size).toBe(0)
    expect(res).toEqual({ status: 'deleted', failedCount: 0 })
  })

  test('F4: Linux auth restores plaintext storage warning', async () => {
    setPlatformForTest('linux')
    const authUrl = await startValidationStub()
    const out = captureOutput()
    interceptExit()

    let exitCode = -1
    try {
      await runAuth(authUrl, true, 'LINUX_AUTH_TOK', 'ws://127.0.0.1:3100/ws/daemon')
    } catch (err) {
      if (err instanceof ExitCaught) exitCode = err.code
      else throw err
    }

    expect(exitCode).toBe(0)
    expect(out.warns.join('\n')).toContain('plaintext')
  })

  test('F7: heal-keychain CLI description omits -T ACL flags and documents exit 75', () => {
    const indexSrc = fs.readFileSync(path.resolve(import.meta.dir, '../index.ts'), 'utf8')
    const healBlock = indexSrc.slice(indexSrc.indexOf(".command('heal-keychain')"), indexSrc.indexOf(".command('probe-pty')"))
    expect(healBlock).not.toContain('-T ACL')
    expect(healBlock).toContain('75')
  })
})

describe('PR1-FIX1 B4: async locked-Keychain startup gate, post-completion 30s retry, and single lookup', () => {
  interface VirtualTimer {
    id: number
    at: number
    fn: () => void
    cancelled: boolean
  }

  function createVirtualClock() {
    let now = 0
    let nextId = 1
    const timers: VirtualTimer[] = []

    const setTimer = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
      const entry: VirtualTimer = { id: nextId++, at: now + Math.max(0, ms), fn, cancelled: false }
      timers.push(entry)
      return entry.id as unknown as ReturnType<typeof setTimeout>
    }
    const clearTimer = (handle: ReturnType<typeof setTimeout>): void => {
      const id = handle as unknown as number
      const t = timers.find((e) => e.id === id)
      if (t) t.cancelled = true
    }
    const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimer(resolve, ms) })

    const flushMicrotasks = async (): Promise<void> => {
      for (let i = 0; i < 8; i++) await Promise.resolve()
    }

    const advanceTo = async (targetMs: number): Promise<void> => {
      await flushMicrotasks()
      for (;;) {
        const next = timers
          .filter((t) => !t.cancelled && t.at <= targetMs)
          .sort((a, b) => a.at - b.at || a.id - b.id)[0]
        if (!next) break
        next.cancelled = true
        now = next.at
        next.fn()
        await flushMicrotasks()
      }
      now = targetMs
    }

    return {
      get now() { return now },
      setTimer,
      clearTimer,
      sleep,
      advanceTo,
      pendingCount: () => timers.filter((t) => !t.cancelled).length,
    }
  }

  test('attempt taking >30s (43s locked Keychain) waits a full 30s after finishing before the next attempt, never writes auth_failed, and connects once unlocked', async () => {
    const clock = createVirtualClock()
    const kc = new FakeKeychain({ default: 'UNLOCKED_TOK' })
    kc.locked = true
    captureOutput()

    // Each locked read waits full timeoutMs (10_000 ms) asynchronously via fake timers.
    setKeychainExecAsyncForTest(async (args, timeoutMs, input) => {
      await clock.sleep(kc.locked ? timeoutMs : 5)
      return kc.exec(args, timeoutMs, input)
    })
    setKeychainSleepAsyncForTest((ms) => clock.sleep(ms))

    const attemptWindows: Array<{ start: number; end: number; action: string }> = []
    const connected: Array<{ token: string | null; source: string; recovered: boolean; at: number }> = []
    let authFailedCount = 0

    const controller = runStartupTokenGateWithRetry({
      evaluateGate: async () => {
        const start = clock.now
        const decision = await evaluateStartupTokenGateAsync({ platform: 'darwin', log: () => {} })
        attemptWindows.push({ start, end: clock.now, action: decision.action })
        return decision
      },
      retryDelayMs: TOKEN_STORE_UNAVAILABLE_RETRY_MS,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      onConnect: (token, recovered) => {
        connected.push({ token: token.token, source: token.source, recovered, at: clock.now })
      },
      onAuthFailed: () => { authFailedCount++ },
    })

    // Attempt 1 runs for 43_000 ms (4 x 10s + 500 + 1000 + 1500 ms).
    await clock.advanceTo(43_000)
    expect(attemptWindows).toEqual([{ start: 0, end: 43_000, action: 'retry_unavailable' }])
    expect(fs.existsSync(getAuthFailedFlagPath())).toBe(false)

    // At 72_999 ms (29_999 ms after attempt 1 finished), attempt 2 MUST NOT have started.
    await clock.advanceTo(72_999)
    expect(attemptWindows.length).toBe(1)

    // Attempt 2 starts at 73_000 ms (30_000 ms AFTER attempt 1 finished) and finishes at 116_000 ms.
    await clock.advanceTo(116_000)
    expect(attemptWindows).toEqual([
      { start: 0, end: 43_000, action: 'retry_unavailable' },
      { start: 73_000, end: 116_000, action: 'retry_unavailable' },
    ])
    expect(fs.existsSync(getAuthFailedFlagPath())).toBe(false)

    // Unlock before attempt 3 (which starts at 116_000 + 30_000 = 146_000 ms).
    kc.locked = false
    await clock.advanceTo(146_010)
    expect(attemptWindows.length).toBe(3)
    expect(attemptWindows[2]).toEqual({ start: 146_000, end: 146_005, action: 'connect' })
    expect(connected).toEqual([{ token: 'UNLOCKED_TOK', source: 'keychain', recovered: true, at: 146_005 }])
    expect(authFailedCount).toBe(0)
    expect(clock.pendingCount()).toBe(0)
    controller.stop()
  })

  test('PR1-FIX2 item 3: idle signal handler is registered before health bind and first lookup, health answers while waiting, and SIGTERM stops the gate and cleans the owned lock', async () => {
    captureOutput()
    const signalTarget = new EventEmitter()
    const events: string[] = []
    const exitCodes: number[] = []
    let hardTimerCalled = false
    let markDownCalled = false
    let supervisorStopped = false
    let connectCount = 0
    let authFailedCount = 0
    let gateController: { stop: () => void; firstAttempt: Promise<void> } | null = null

    const lockPath = getLockPath()
    fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 })
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, healthReady: true }), { mode: 0o600 })

    let resolveBlockedLookup!: (res: { stdout: string; stderr: string; exitCode: number | null }) => void
    const blockedLookupStarted = new Promise<void>((resolveStarted) => {
      setKeychainExecAsyncForTest((_args, _timeoutMs) => {
        events.push(`first_lookup_started:sigterm=${signalTarget.listenerCount('SIGTERM')}`)
        resolveStarted()
        return new Promise((resolve) => {
          resolveBlockedLookup = (r) => resolve(r)
        })
      })
    })
    setKeychainSleepAsyncForTest(async () => {})

    stubServer = http.createServer((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'offline', healthReady: true }))
    })

    const fakeManager = { startLivenessCheck: () => {} } as unknown as import('../pty/manager.js').PtyManager
    wireNonWindowsHealthStartup({
      platform: 'darwin',
      endpointRejection: null,
      health: stubServer,
      healthPort: 0,
      enterEndpointRejected: () => {},
      onAddressInUse: () => {},
      onOtherHealthError: () => {},
      registerIdleSignal: () => {
        registerIdleSignalHandler({
          target: signalTarget as unknown as NodeJS.Process,
          log: (event) => { events.push(event) },
          getLockPath: () => lockPath,
          markShuttingDown: () => { markDownCalled = true },
          shutdownSupervisor: async () => { supervisorStopped = true },
          exit: (code) => { exitCodes.push(code) },
          setHardExitTimer: (() => { hardTimerCalled = true; return 0 as unknown as ReturnType<typeof setTimeout> }),
        })
        events.push('idle_signal_registered')
      },
      onListening: () => { events.push('health_bound') },
      startTokenGate: () => {
        gateController = startNonWindowsTokenGate(fakeManager, {
          evaluateGate: () => evaluateStartupTokenGateAsync({ platform: 'darwin', log: () => {} }),
          getEndpointRejection: () => null,
          resetConnectionState: () => {},
          connect: () => { connectCount++ },
          startLivenessCheck: () => {},
          startAuthFailedRetry: () => { authFailedCount++ },
          log: () => {},
        })
      },
    })

    await blockedLookupStarted
    expect(events).toEqual([
      'idle_signal_registered',
      'health_bound',
      'first_lookup_started:sigterm=1',
    ])

    // 1. /health answers while the async Keychain lookup is still blocked.
    const port = (stubServer.address() as { port: number }).port
    const healthReply = await new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const req = http.get(`http://127.0.0.1:${port}/health`, (res) => {
        let data = ''
        res.on('data', (chunk: string) => { data += chunk })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) }))
      })
      req.on('error', reject)
    })
    expect(healthReply.status).toBe(503)
    expect(healthReply.body['healthReady']).toBe(true)

    // 2. Deliver real SIGTERM through the registered idle signal handler while waiting.
    signalTarget.emit('SIGTERM')
    await Promise.resolve()
    await Promise.resolve()
    expect(events).toContain('lifecycle.idle.signal')
    expect(fs.existsSync(lockPath)).toBe(false)
    expect(markDownCalled).toBe(true)
    expect(supervisorStopped).toBe(true)
    expect(hardTimerCalled).toBe(true)
    expect(exitCodes).toEqual([0])

    // 3. Even if the in-flight Keychain lookup finishes later with a token, the stopped gate does NOT connect.
    resolveBlockedLookup({ stdout: 'LATE_TOK', stderr: '', exitCode: 0 })
    await gateController!.firstAttempt
    expect(connectCount).toBe(0)
    expect(authFailedCount).toBe(0)
  })

  test('PR1-FIX2 item 3: health port error (EADDRINUSE + repeated error) starts the non-Windows token gate once and only once', async () => {
    captureOutput()
    const kc = new FakeKeychain({ default: 'PORT_ERR_TOK' })
    setKeychainExecAsyncForTest(async (args, timeoutMs, input) => kc.exec(args, timeoutMs, input))
    setKeychainSleepAsyncForTest(async () => {})

    // Occupy an ephemeral loopback port so health2 gets a real EADDRINUSE.
    const blocker = http.createServer((_req, res) => { res.end('ok') })
    extraServers.push(blocker)
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()))
    const occupiedPort = (blocker.address() as { port: number }).port

    const health2 = http.createServer((_req, res) => { res.end('health2') })
    extraServers.push(health2)
    const signalTarget = new EventEmitter()
    let addressInUseCount = 0
    let otherErrorCount = 0
    let gateStartCalls = 0
    const connectedTokens: Array<string | null> = []
    let gateController: { stop: () => void; firstAttempt: Promise<void> } | null = null
    const fakeManager = { startLivenessCheck: () => {} } as unknown as import('../pty/manager.js').PtyManager

    const gateStarted = new Promise<void>((resolve) => {
      wireNonWindowsHealthStartup({
        platform: 'darwin',
        endpointRejection: null,
        health: health2,
        healthPort: occupiedPort,
        enterEndpointRejected: () => {},
        onListening: () => {},
        onAddressInUse: () => { addressInUseCount++ },
        onOtherHealthError: () => { otherErrorCount++ },
        registerIdleSignal: () => {
          registerIdleSignalHandler({
            target: signalTarget as unknown as NodeJS.Process,
            shutdownSupervisor: async () => {},
            exit: () => {},
            setHardExitTimer: () => 0 as unknown as ReturnType<typeof setTimeout>,
          })
        },
        startTokenGate: () => {
          gateStartCalls++
          gateController = startNonWindowsTokenGate(fakeManager, {
            evaluateGate: () => evaluateStartupTokenGateAsync({ platform: 'darwin', log: () => {} }),
            getEndpointRejection: () => null,
            resetConnectionState: () => {},
            connect: (token) => { connectedTokens.push(token.token) },
            startLivenessCheck: () => {},
            log: () => {},
          })
          resolve()
        },
      })
    })

    await gateStarted
    await gateController!.firstAttempt
    // Emit a second error event on the health server: gate must NOT start a second time.
    health2.emit('error', Object.assign(new Error('secondary health error'), { code: 'EACCES' }))

    expect(addressInUseCount).toBe(1)
    expect(otherErrorCount).toBe(1)
    expect(gateStartCalls).toBe(1)
    expect(connectedTokens).toEqual(['PORT_ERR_TOK'])
    // Normal connect cleanly removed the idle signal handler.
    expect(signalTarget.listenerCount('SIGTERM')).toBe(0)
  })

  test('PR1-FIX2 item 1: connect exception on first attempt and after recovered lookup is logged, cleans lock, keeps idle signal handler intact, and reaches the fatal unhandledRejection handler (exit 1)', async () => {
    captureOutput()
    const fakeManager = { startLivenessCheck: () => {} } as unknown as import('../pty/manager.js').PtyManager

    // 1. In-process check on first attempt: rejection propagates, lock is removed, idle signal handler is NOT half-stripped.
    {
      const kc = new FakeKeychain({ default: 'FIRST_TOK' })
      setKeychainExecAsyncForTest(async (args, timeoutMs, input) => kc.exec(args, timeoutMs, input))
      setKeychainSleepAsyncForTest(async () => {})
      const lockPath = getLockPath()
      fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 })
      fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, healthReady: true }), { mode: 0o600 })
      const signalTarget = new EventEmitter()
      registerIdleSignalHandler({
        target: signalTarget as unknown as NodeJS.Process,
        getLockPath: () => lockPath,
        shutdownSupervisor: async () => {},
        exit: () => {},
        setHardExitTimer: () => 0 as unknown as ReturnType<typeof setTimeout>,
      })
      const logged: Array<{ event: string; data?: Record<string, unknown> }> = []
      const ctrl = startNonWindowsTokenGate(fakeManager, {
        evaluateGate: () => evaluateStartupTokenGateAsync({ platform: 'darwin', log: () => {} }),
        getEndpointRejection: () => null,
        resetConnectionState: () => {},
        connect: () => { throw new Error('EACCES: permission denied, open settings.json') },
        startLivenessCheck: () => {},
        log: (event, data) => { logged.push({ event, data }) },
      })!

      await expect(ctrl.firstAttempt).rejects.toThrow('EACCES: permission denied')
      expect(logged.some((l) => l.event === 'lifecycle.start.token_store_reconnect_error')).toBe(true)
      expect(fs.existsSync(lockPath)).toBe(false)
      expect(signalTarget.listenerCount('SIGTERM')).toBe(1)
      unregisterIdleSignalHandler()
    }

    // 2. Real async-runner-to-fatal-handler subprocess proof (first attempt AND recovered lookup)
    //    with JERICO_FORBID_REAL_KEYCHAIN=1 + FakeKeychain (never touches real security/launchctl/daemon).
    const startPath = path.resolve(import.meta.dir, '../commands/start.ts')
    const kcCliPath = path.resolve(import.meta.dir, '../keychain-cli.ts')
    const tokenStorePath = path.resolve(import.meta.dir, '../token-store.ts')
    const profilePath = path.resolve(import.meta.dir, '../profile.ts')
    const fakePath = path.resolve(import.meta.dir, './token-custody-fake.ts')

    for (const mode of ['first', 'recovered'] as const) {
      const childHome = fs.mkdtempSync(path.join(os.tmpdir(), `jerico-fatal-${mode}-`))
      try {
        const script = `
          import fs from 'node:fs';
          import path from 'node:path';
          const startMod = await import(${JSON.stringify(startPath)});
          const kcCli = await import(${JSON.stringify(kcCliPath)});
          const ts = await import(${JSON.stringify(tokenStorePath)});
          const prof = await import(${JSON.stringify(profilePath)});
          const { FakeKeychain } = await import(${JSON.stringify(fakePath)});
          ts.setPlatformForTest('darwin');
          const kc = new FakeKeychain({ default: 'SUBPROC_TOK' });
          let attempts = 0;
          if (${JSON.stringify(mode)} === 'recovered') kc.locked = true;
          kcCli.setKeychainExecAsyncForTest(async (args, timeoutMs, input) => {
            if (${JSON.stringify(mode)} === 'recovered' && attempts >= 4) kc.locked = false;
            attempts++;
            return kc.exec(args, timeoutMs, input);
          });
          kcCli.setKeychainSleepAsyncForTest(async () => {});
          const lockPath = prof.getLockPath();
          fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
          fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, healthReady: true }), { mode: 0o600 });
          const events = [];
          startMod.registerFatalProcessHandlers({
            log: (ev, data) => {
              events.push(ev);
              console.log('EVENT:' + ev + ':' + JSON.stringify(data ?? {}));
            },
            exit: (code) => {
              console.log('LOCK_EXISTS_AT_EXIT:' + fs.existsSync(lockPath));
              process.exit(code);
            },
          });
          startMod.registerIdleSignalHandler({
            shutdownSupervisor: async () => {},
            setHardExitTimer: () => 0,
          });
          // Deliberately do NOT await firstAttempt — mirrors production runDaemonServices().
          startMod.startNonWindowsTokenGate(
            { startLivenessCheck: () => {} },
            {
              evaluateGate: () => startMod.evaluateStartupTokenGateAsync({ platform: 'darwin', log: () => {} }),
              retryDelayMs: 5,
              getEndpointRejection: () => null,
              resetConnectionState: () => {},
              connect: () => { throw new Error('EACCES: simulated ' + ${JSON.stringify(mode)} + ' connect throw'); },
              startLivenessCheck: () => {},
              log: (ev, data) => {
                events.push(ev);
                console.log('EVENT:' + ev + ':' + JSON.stringify(data ?? {}));
              },
            },
          );
          setTimeout(() => { console.log('TIMEOUT_SWALLOWED'); process.exit(99); }, 1500);
        `
        const child = Bun.spawnSync([process.execPath, '-e', script], {
          env: {
            ...process.env,
            HOME: childHome,
            BRIDGE_PROFILE: '',
            NODE_ENV: 'test',
            JERICO_FORBID_REAL_KEYCHAIN: '1',
          },
          stdout: 'pipe',
          stderr: 'pipe',
        })
        const combined = child.stdout.toString('utf8') + '\n' + child.stderr.toString('utf8')
        expect(child.exitCode, `${mode} mode output:\n${combined}`).toBe(1)
        expect(combined).toContain('EVENT:lifecycle.start.token_store_reconnect_error:')
        expect(combined).toContain('EVENT:lifecycle.unhandled_rejection:')
        expect(combined).toContain('[daemon] FATAL unhandledRejection — exiting 1:')
        expect(combined).toContain('LOCK_EXISTS_AT_EXIT:false')
        expect(combined).not.toContain('TIMEOUT_SWALLOWED')
      } finally {
        fs.rmSync(childHome, { recursive: true, force: true })
      }
    }
  })

  test('locked Keychain with file copy resolves once in the gate and loadConfig({ preloadedToken }) performs zero extra Keychain lookups', async () => {
    const clock = createVirtualClock()
    const kc = new FakeKeychain({ default: 'LOCKED_P' })
    kc.locked = true
    writeJson(getConfigPath(), { server: 'wss://lcars.jerico.appnova.io/ws/daemon', token: 'FILE_COPY_TOK' })
    captureOutput()

    setKeychainExecAsyncForTest(async (args, timeoutMs, input) => {
      await clock.sleep(timeoutMs)
      return kc.exec(args, timeoutMs, input)
    })
    setKeychainSleepAsyncForTest((ms) => clock.sleep(ms))
    // Also guard sync path: if loadConfig accidentally called getToken(), count would jump.
    setKeychainExecForTest(kc.exec)

    const gatePromise = evaluateStartupTokenGateAsync({ platform: 'darwin', log: () => {} })
    await clock.advanceTo(43_000)
    const decision = await gatePromise

    expect(decision.action).toBe('connect')
    expect(decision.token).toEqual({ found: true, token: 'FILE_COPY_TOK', source: 'file', status: 'found' })
    const callsAfterGate = kc.calls.length
    expect(callsAfterGate).toBe(4)
    expect(clock.now).toBe(43_000) // Within 75 s settle budget; health already bound at t=0 (< 30 s update budget).

    const cfg = loadConfig({ preloadedToken: decision.token })
    expect(cfg.token).toBe('FILE_COPY_TOK')
    expect(kc.calls.length).toBe(callsAfterGate) // Zero extra Keychain calls!
  })

  test('PR1-FIX2 item 3: wireNonWindowsHealthStartup skips token gate on endpoint rejection and on win32', async () => {
    captureOutput()
    // 1. Endpoint rejection enters rejected mode and does not launch the token gate.
    {
      const srv = http.createServer((_req, res) => { res.end('ok') })
      extraServers.push(srv)
      let rejectedCalls = 0
      let gateCalls = 0
      const listened = new Promise<void>((resolve) => {
        wireNonWindowsHealthStartup({
          platform: 'darwin',
          endpointRejection: { code: 'insecure_remote', reason: 'plain ws to remote', serverRedacted: 'ws://bad' } as unknown as import('@jerico/shared').EndpointRejection,
          health: srv,
          healthPort: 0,
          enterEndpointRejected: () => { rejectedCalls++ },
          onListening: () => { resolve() },
          onAddressInUse: () => {},
          onOtherHealthError: () => {},
          startTokenGate: () => { gateCalls++ },
        })
      })
      await listened
      expect(rejectedCalls).toBe(1)
      expect(gateCalls).toBe(0)
    }

    // 2. Windows platform binds health without launching the non-Windows token gate or idle signal handler.
    {
      const srv = http.createServer((_req, res) => { res.end('ok') })
      extraServers.push(srv)
      let idleRegistered = 0
      let gateCalls = 0
      const listened = new Promise<void>((resolve) => {
        wireNonWindowsHealthStartup({
          platform: 'win32',
          endpointRejection: null,
          health: srv,
          healthPort: 0,
          enterEndpointRejected: () => {},
          registerIdleSignal: () => { idleRegistered++ },
          onListening: () => { resolve() },
          onAddressInUse: () => {},
          onOtherHealthError: () => {},
          startTokenGate: () => { gateCalls++ },
        })
      })
      await listened
      expect(idleRegistered).toBe(0)
      expect(gateCalls).toBe(0)
    }
  })

  test('async getTokenAsync preserves present, absent, unknown, and file-copy rules identically to sync getToken', async () => {
    const kc = new FakeKeychain({ default: 'PRIM_TOK' })
    setKeychainExecAsyncForTest(async (args, timeoutMs, input) => kc.exec(args, timeoutMs, input))
    setKeychainSleepAsyncForTest(async () => {})
    captureOutput()

    // Present
    expect(await getTokenAsync()).toEqual({ found: true, token: 'PRIM_TOK', source: 'keychain', status: 'found' })

    // Locked without file -> unavailable
    kc.locked = true
    expect(await getTokenAsync()).toEqual({ found: false, token: null, source: 'none', status: 'unavailable' })

    // Locked with file -> file copy used
    writeJson(getConfigPath(), { token: 'FILE_TOK' })
    expect(await getTokenAsync()).toEqual({ found: true, token: 'FILE_TOK', source: 'file', status: 'found' })

    // Absent everywhere -> missing (writes token_missing flag in gate)
    kc.locked = false
    kc.entries.clear()
    fs.unlinkSync(getConfigPath())
    const flagPath = getAuthFailedFlagPath()
    fs.mkdirSync(path.dirname(flagPath), { recursive: true, mode: 0o700 })
    const decision = await evaluateStartupTokenGateAsync({ flagPath, platform: 'darwin', log: () => {} })
    expect(decision.action).toBe('auth_failed')
    expect(decision.token).toEqual({ found: false, token: null, source: 'none', status: 'missing' })
    expect(JSON.parse(fs.readFileSync(flagPath, 'utf8'))).toEqual({ reason: 'token_missing' })
  })
})

describe('PR1-FIX1 B5: CLI uninstall dry-run token scope text', () => {
  async function runDryRun(platform: NodeJS.Platform, profile: string | null, opts: { all?: boolean } = {}): Promise<string> {
    setPlatformForTest(platform)
    if (profile) process.env['BRIDGE_PROFILE'] = profile
    else delete process.env['BRIDGE_PROFILE']
    const out = captureOutput()
    let code = -1
    try {
      await runUninstall(
        { dryRun: true, force: true, ...opts },
        {
          execSync: (() => { throw new Error('dry-run must not call execSync') }) as unknown as UninstallDeps['execSync'],
          killProcess: (() => { throw new Error('dry-run must not call process.kill') }) as UninstallDeps['killProcess'],
          removeHookBlock: async () => { throw new Error('dry-run must not call removeHookBlock') },
          hasOtherLiveDaemonLock: () => false,
          sharedHelperIsReferenced: () => true,
          exit: (c: number) => { throw new ExitCaught(c) },
        },
      )
    } catch (err) {
      if (err instanceof ExitCaught) code = err.code
      else throw err
    }
    expect(code).toBe(0)
    return out.logs.join('\n')
  }

  test('unnamed macOS dry-run states every profile Keychain token is removed; named macOS, Linux, and Windows keep truthful text', async () => {
    const macUnnamed = await runDryRun('darwin', null)
    expect(macUnnamed).toContain('all profiles')
    expect(macUnnamed).toContain('Keychain')

    const macNamed = await runDryRun('darwin', 'dev')
    expect(macNamed).toContain('active profile')
    expect(macNamed).toContain('Keychain')
    expect(macNamed).not.toContain('all profiles')

    const linuxUnnamed = await runDryRun('linux', null)
    expect(linuxUnnamed).toContain('active profile')
    expect(linuxUnnamed).not.toContain('all profiles')
    expect(linuxUnnamed).not.toContain('Keychain')

    const winActive = await runDryRun('win32', null, { all: false })
    expect(winActive).toContain('would delete Windows token files for the active profile')

    const winAll = await runDryRun('win32', null, { all: true })
    expect(winAll).toContain('would delete Windows token files for all profiles')
  })
})
