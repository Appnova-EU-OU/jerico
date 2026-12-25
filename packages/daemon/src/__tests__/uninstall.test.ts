import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { test, expect, spyOn, mock, afterEach, afterAll, beforeEach } from 'bun:test'
import * as realFs from 'node:fs'
import * as realChildProcess from 'node:child_process'
import { runUninstall } from '../commands/uninstall.js'
import { canRemoveSharedMcpWrapper, getAllArtifactPaths } from '../profile.js'
import * as installHooks from '../hooks/install.js'
import * as legacyCleanup from '../hooks/legacy-cleanup.js'

let unlinkSyncSpy: ReturnType<typeof spyOn>
let rmdirSyncSpy: ReturnType<typeof spyOn>
let rmSyncSpy: ReturnType<typeof spyOn>
let existsSyncSpy: ReturnType<typeof spyOn>
let removeHookBlockSpy: ReturnType<typeof spyOn>
let exitSpy: ReturnType<typeof spyOn>
let execSyncSpy: ReturnType<typeof spyOn>
let processKillSpy: ReturnType<typeof spyOn>
let isolatedHome: string
let homeBeforeTest: string | undefined
let isolatedHarnessBeforeTest: string | undefined
let harnessFileStoreBeforeTest: string | undefined
let hookPathsBeforeTest: Record<string, string | undefined>

beforeEach(() => {
  homeBeforeTest = process.env['HOME']
  isolatedHarnessBeforeTest = process.env['JERICO_ISOLATED_HARNESS']
  harnessFileStoreBeforeTest = process.env['JERICO_HARNESS_FILE_TOKEN_STORE']
  isolatedHome = realFs.mkdtempSync('/tmp/jerico-uninstall-test-home-')
  process.env['HOME'] = isolatedHome
  process.env['JERICO_ISOLATED_HARNESS'] = '1'
  process.env['JERICO_HARNESS_FILE_TOKEN_STORE'] = '1'
  hookPathsBeforeTest = {}
  for (const [key, relative] of Object.entries({
    JERICO_CLAUDE_SETTINGS_PATH: '.claude/settings.json',
    JERICO_CODEX_HOOKS_PATH: '.codex/hooks.json',
    JERICO_AGY_HOOKS_PATH: '.gemini/config/hooks.json',
    JERICO_HOOK_SCRIPT_PATH_OVERRIDE: '.jerico/hooks/jerico-hook.sh',
    JERICO_CODEX_CONFIG_PATH: '.codex/config.toml',
    JERICO_CODEX_TRUST_LEDGER_PATH: '.codex/trust.json',
  })) {
    hookPathsBeforeTest[key] = process.env[key]
    process.env[key] = path.join(isolatedHome, relative)
  }
  rmSyncSpy = spyOn(realFs, 'rmSync').mockImplementation(() => {})
})

afterEach(() => {
  if (unlinkSyncSpy) unlinkSyncSpy.mockRestore()
  if (rmdirSyncSpy) rmdirSyncSpy.mockRestore()
  if (rmSyncSpy) rmSyncSpy.mockRestore()
  if (existsSyncSpy) existsSyncSpy.mockRestore()
  if (removeHookBlockSpy) removeHookBlockSpy.mockRestore()
  if (exitSpy) exitSpy.mockRestore()
  if (execSyncSpy) execSyncSpy.mockRestore()
  if (processKillSpy) processKillSpy.mockRestore()
  mock.restore()
  for (const [key, value] of Object.entries(hookPathsBeforeTest)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  if (homeBeforeTest) process.env['HOME'] = homeBeforeTest
  else delete process.env['HOME']
  // Restore, never blanket-delete: these markers must not leak to later files
  // in the same bun process, nor erase a value the outer harness set.
  if (isolatedHarnessBeforeTest === undefined) delete process.env['JERICO_ISOLATED_HARNESS']
  else process.env['JERICO_ISOLATED_HARNESS'] = isolatedHarnessBeforeTest
  if (harnessFileStoreBeforeTest === undefined) delete process.env['JERICO_HARNESS_FILE_TOKEN_STORE']
  else process.env['JERICO_HARNESS_FILE_TOKEN_STORE'] = harnessFileStoreBeforeTest
  realFs.rmSync(isolatedHome, { recursive: true, force: true })
})

// The tests below call mock.module('../token-store.js', ...) individually.
// Without this the last one registered leaks into every later test file in the
// same `bun test` process (#505 / #552). Snapshot via require(), never via
// `import * as` — mock.module mutates a namespace object in place.
const realTokenStore = { ...require('../token-store.js') }
afterAll(() => {
  mock.module('../token-store.js', () => ({ ...realTokenStore, default: realTokenStore }))
})

test('profile artifact inventory includes every uninstall residue and preserves a shared MCP wrapper for another profile', () => {
  const originalProfile = process.env['BRIDGE_PROFILE']
  const originalHome = process.env['HOME']
  const testHome = realFs.mkdtempSync('/tmp/jerico-uninstall-artifacts-')
  try {
    process.env['HOME'] = testHome
    process.env['BRIDGE_PROFILE'] = 'dev'
    const artifacts = getAllArtifactPaths()
    expect(artifacts.spawnManifest).toBe(`${testHome}/.bridge/spawn-manifest-dev.json`)
    expect(artifacts.introSeen).toBe(`${testHome}/.jerico/profiles/dev/intro-seen`)
    expect(artifacts.logLifecycle).toBe(`${testHome}/bridge-daemon-dev.lifecycle.log`)
    expect(artifacts.mcpWrapper).toBe(`${testHome}/.bridge/bin/bridge-mcp-dev`)
    expect(canRemoveSharedMcpWrapper()).toBe(true)

    realFs.mkdirSync(`${testHome}/.jerico/profiles/other`, { recursive: true })
    realFs.writeFileSync(`${testHome}/.jerico/profiles/other/settings.json`, '{}')
    expect(canRemoveSharedMcpWrapper()).toBe(false)
  } finally {
    if (originalProfile) process.env['BRIDGE_PROFILE'] = originalProfile
    else delete process.env['BRIDGE_PROFILE']
    if (originalHome) process.env['HOME'] = originalHome
    else delete process.env['HOME']
    realFs.rmSync(testHome, { recursive: true, force: true })
  }
})

test('profile-scoped uninstall does NOT remove the shared script', async () => {
  // Mock profile environment
  const originalProfile = process.env['BRIDGE_PROFILE']
  process.env['BRIDGE_PROFILE'] = 'dev'
  
  unlinkSyncSpy = spyOn(realFs, 'unlinkSync').mockImplementation(() => {})
  rmdirSyncSpy = spyOn(realFs, 'rmdirSync').mockImplementation(() => {})
  existsSyncSpy = spyOn(realFs, 'existsSync').mockImplementation(() => true)
  removeHookBlockSpy = spyOn(installHooks, 'removeHookBlock').mockImplementation(async () => 'installed')
  exitSpy = spyOn(process, 'exit').mockImplementation(() => undefined as never)
  execSyncSpy = spyOn(realChildProcess, 'execSync').mockImplementation(() => Buffer.from(''))
  processKillSpy = spyOn(process, 'kill').mockImplementation(() => true)

  mock.module('../token-store.js', () => ({
    deleteToken: () => ({ file: { status: 'absent' }, keychain: 'not_applicable' }),
    deleteAllTokens: () => ({ status: 'not_applicable', failedCount: 0 })
  }))

  const unlinked: string[] = []
  unlinkSyncSpy.mockImplementation((p: string) => { unlinked.push(p) })

  await runUninstall({ dryRun: false, force: true })

  // Ensure bootout was requested
  expect(execSyncSpy).toHaveBeenCalledWith(
    expect.stringContaining('launchctl bootout'),
    expect.any(Object)
  )

  // The hook script should NOT be unlinked
  const scriptRemoved = unlinked.some(p => p === `${isolatedHome}/.jerico/hooks/jerico-hook.sh`)
  expect(scriptRemoved).toBe(false)
  
  // The block should NOT be removed
  expect(removeHookBlockSpy).toHaveBeenCalledTimes(0)

  // Restore env
  if (originalProfile) process.env['BRIDGE_PROFILE'] = originalProfile
  else delete process.env['BRIDGE_PROFILE']
})

test('default-profile uninstall removes the block before the script', async () => {
  mkdirSync(path.join(isolatedHome, '.jerico/hooks'), { recursive: true })
  writeFileSync(path.join(isolatedHome, '.jerico/hooks/jerico-hook.sh'), 'fixture')
  // Default profile (no BRIDGE_PROFILE env)
  const originalProfile = process.env['BRIDGE_PROFILE']
  delete process.env['BRIDGE_PROFILE']
  
  unlinkSyncSpy = spyOn(realFs, 'unlinkSync').mockImplementation(() => {})
  rmdirSyncSpy = spyOn(realFs, 'rmdirSync').mockImplementation(() => {})
  existsSyncSpy = spyOn(realFs, 'existsSync').mockImplementation(() => true)
  removeHookBlockSpy = spyOn(installHooks, 'removeHookBlock').mockImplementation(async () => 'installed')
  exitSpy = spyOn(process, 'exit').mockImplementation(() => undefined as never)
  execSyncSpy = spyOn(realChildProcess, 'execSync').mockImplementation(() => Buffer.from(''))
  processKillSpy = spyOn(process, 'kill').mockImplementation(() => true)
  
  const orderOfEvents: string[] = []
  
  removeHookBlockSpy = spyOn(installHooks, 'removeHookBlock').mockImplementation(async () => {
    orderOfEvents.push('removeHookBlock')
    return 'installed'
  })

  unlinkSyncSpy.mockImplementation((p: string) => {
    if (typeof p === 'string' && p === `${isolatedHome}/.jerico/hooks/jerico-hook.sh`) {
      orderOfEvents.push('unlinkScript')
    }
  })

  mock.module('../token-store.js', () => ({
    deleteToken: () => ({ file: { status: 'absent' }, keychain: 'not_applicable' }),
    deleteAllTokens: () => ({ status: 'not_applicable', failedCount: 0 })
  }))

  await runUninstall({ dryRun: false, force: true })

  expect(execSyncSpy).toHaveBeenCalledWith(
    expect.stringContaining('launchctl bootout'),
    expect.any(Object)
  )

  expect(orderOfEvents).toEqual([...Array(5).fill('removeHookBlock'), 'unlinkScript'])

  if (originalProfile) process.env['BRIDGE_PROFILE'] = originalProfile
})

test('default-profile uninstall does NOT remove script when removeHookBlock throws', async () => {
  const originalProfile = process.env['BRIDGE_PROFILE']
  delete process.env['BRIDGE_PROFILE']
  
  unlinkSyncSpy = spyOn(realFs, 'unlinkSync').mockImplementation(() => {})
  rmdirSyncSpy = spyOn(realFs, 'rmdirSync').mockImplementation(() => {})
  existsSyncSpy = spyOn(realFs, 'existsSync').mockImplementation(() => true)
  exitSpy = spyOn(process, 'exit').mockImplementation(() => undefined as never)
  execSyncSpy = spyOn(realChildProcess, 'execSync').mockImplementation(() => Buffer.from(''))
  processKillSpy = spyOn(process, 'kill').mockImplementation(() => true)
  
  removeHookBlockSpy = spyOn(installHooks, 'removeHookBlock').mockImplementation(async () => {
    throw new Error('mock block error')
  })

  mock.module('../token-store.js', () => ({
    deleteToken: () => ({ file: { status: 'absent' }, keychain: 'not_applicable' }),
    deleteAllTokens: () => ({ status: 'not_applicable', failedCount: 0 })
  }))

  const unlinked: string[] = []
  unlinkSyncSpy.mockImplementation((p: string) => { unlinked.push(p) })

  let capturedJson: any = null
  const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation((data: any) => {
    if (typeof data === 'string' && data.includes('"errors":')) {
      try { capturedJson = JSON.parse(data) } catch (e) {}
    }
    return true
  })

  await runUninstall({ dryRun: false, force: true, json: true })
  stdoutSpy.mockRestore()

  expect(execSyncSpy).toHaveBeenCalledWith(
    expect.stringContaining('launchctl bootout'),
    expect.any(Object)
  )

  const scriptRemoved = unlinked.some(p => p === `${isolatedHome}/.jerico/hooks/jerico-hook.sh`)
  expect(scriptRemoved).toBe(false)
  expect(capturedJson).toBeDefined()
  
  const blockError = capturedJson.errors.find((e: any) => e.step === 'hook_block')
  expect(blockError).toBeDefined()
  expect(blockError.error).toContain('mock block error')

  if (originalProfile) process.env['BRIDGE_PROFILE'] = originalProfile
})

test('default-profile uninstall does NOT remove script when removeHookBlock resolves with refusal', async () => {
  const originalProfile = process.env['BRIDGE_PROFILE']
  delete process.env['BRIDGE_PROFILE']
  
  unlinkSyncSpy = spyOn(realFs, 'unlinkSync').mockImplementation(() => {})
  rmdirSyncSpy = spyOn(realFs, 'rmdirSync').mockImplementation(() => {})
  existsSyncSpy = spyOn(realFs, 'existsSync').mockImplementation(() => true)
  exitSpy = spyOn(process, 'exit').mockImplementation(() => undefined as never)
  execSyncSpy = spyOn(realChildProcess, 'execSync').mockImplementation(() => Buffer.from(''))
  processKillSpy = spyOn(process, 'kill').mockImplementation(() => true)
  
  removeHookBlockSpy = spyOn(installHooks, 'removeHookBlock').mockImplementation(async () => {
    return 'refused-malformed'
  })

  mock.module('../token-store.js', () => ({
    deleteToken: () => ({ file: { status: 'absent' }, keychain: 'not_applicable' }),
    deleteAllTokens: () => ({ status: 'not_applicable', failedCount: 0 })
  }))

  const unlinked: string[] = []
  unlinkSyncSpy.mockImplementation((p: string) => { unlinked.push(p) })

  let capturedJson: any = null
  const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation((data: any) => {
    if (typeof data === 'string' && data.includes('"errors":')) {
      try { capturedJson = JSON.parse(data) } catch (e) {}
    }
    return true
  })

  await runUninstall({ dryRun: false, force: true, json: true })
  stdoutSpy.mockRestore()

  expect(execSyncSpy).toHaveBeenCalledWith(
    expect.stringContaining('launchctl bootout'),
    expect.any(Object)
  )

  const scriptRemoved = unlinked.some(p => p === `${isolatedHome}/.jerico/hooks/jerico-hook.sh`)
  expect(scriptRemoved).toBe(false)
  expect(capturedJson).toBeDefined()
  
  const blockError = capturedJson.errors.find((e: any) => e.step === 'hook_block')
  expect(blockError).toBeDefined()
  expect(blockError.error).toContain('refused-malformed')

  if (originalProfile) process.env['BRIDGE_PROFILE'] = originalProfile
})

test('fault injection (c): default uninstall retains every legacy block and shared script while dev is live', async () => {
  const originalProfile = process.env.BRIDGE_PROFILE
  delete process.env.BRIDGE_PROFILE
  realFs.mkdirSync(`${isolatedHome}/.bridge`, { recursive: true })
  realFs.mkdirSync(`${isolatedHome}/.jerico/hooks`, { recursive: true })
  realFs.writeFileSync(`${isolatedHome}/.bridge/dev.daemon.lock`, JSON.stringify({ pid: process.pid }))
  const script = `${isolatedHome}/.jerico/hooks/jerico-hook.sh`
  realFs.writeFileSync(script, '#!/bin/sh\nexit 0\n')
  removeHookBlockSpy = spyOn(installHooks, 'removeHookBlock').mockImplementation(async () => 'installed')
  exitSpy = spyOn(process, 'exit').mockImplementation(() => undefined as never)
  execSyncSpy = spyOn(realChildProcess, 'execSync').mockImplementation(() => Buffer.from(''))
  processKillSpy = spyOn(process, 'kill').mockImplementation(() => true)
  mock.module('../token-store.js', () => ({
    deleteToken: () => ({ file: { status: 'absent' }, keychain: 'not_applicable' }),
    deleteAllTokens: () => ({ status: 'not_applicable', failedCount: 0 }),
  }))
  try {
    await runUninstall({ force: true })
    expect(removeHookBlockSpy).not.toHaveBeenCalled()
    expect(realFs.readFileSync(script, 'utf8')).toContain('exit 0')
  } finally { if (originalProfile === undefined) delete process.env.BRIDGE_PROFILE; else process.env.BRIDGE_PROFILE = originalProfile }
})

test('uninstall retains a script still referenced by a foreign hook after managed blocks are stripped', async () => {
  const originalProfile = process.env.BRIDGE_PROFILE
  delete process.env.BRIDGE_PROFILE
  realFs.mkdirSync(`${isolatedHome}/.bridge`, { recursive: true })
  realFs.mkdirSync(`${isolatedHome}/.jerico/hooks`, { recursive: true })
  realFs.mkdirSync(`${isolatedHome}/.codex`, { recursive: true })
  realFs.writeFileSync(`${isolatedHome}/.codex/hooks.json`, JSON.stringify({ foreign: { command: `${isolatedHome}/.jerico/hooks/jerico-hook.sh` } }))
  const script = `${isolatedHome}/.jerico/hooks/jerico-hook.sh`
  realFs.writeFileSync(script, '#!/bin/sh\nexit 0\n')
  removeHookBlockSpy = spyOn(installHooks, 'removeHookBlock').mockImplementation(async () => 'installed')
  exitSpy = spyOn(process, 'exit').mockImplementation(() => undefined as never)
  execSyncSpy = spyOn(realChildProcess, 'execSync').mockImplementation(() => Buffer.from(''))
  processKillSpy = spyOn(process, 'kill').mockImplementation(() => true)
  mock.module('../token-store.js', () => ({
    deleteToken: () => ({ file: { status: 'absent' }, keychain: 'not_applicable' }),
    deleteAllTokens: () => ({ status: 'not_applicable', failedCount: 0 }),
  }))
  try {
    await runUninstall({ force: true })
    expect(removeHookBlockSpy).toHaveBeenCalledTimes(5)
    expect(realFs.readFileSync(script, 'utf8')).toContain('exit 0')
  } finally { if (originalProfile === undefined) delete process.env.BRIDGE_PROFILE; else process.env.BRIDGE_PROFILE = originalProfile }
})

test('R1 barrier: a sibling admitted during the first removal retains remaining blocks and shared helpers', async () => {
  const originalProfile = process.env.BRIDGE_PROFILE
  delete process.env.BRIDGE_PROFILE
  const realRemove = installHooks.removeHookBlock
  execSyncSpy = spyOn(realChildProcess, 'execSync').mockImplementation(() => Buffer.from('mocked lifecycle'))
  exitSpy = spyOn(process, 'exit').mockImplementation(() => undefined as never)
  processKillSpy = spyOn(process, 'kill').mockImplementation((_pid, signal) => {
    if (signal !== 0) throw new Error('fixture forbids real signals')
    return true
  })
  mock.module('../token-store.js', () => ({
    deleteToken: () => ({ file: { status: 'absent' }, keychain: 'not_applicable' }),
    deleteAllTokens: () => ({ status: 'not_applicable', failedCount: 0 }),
  }))
  try {
    await installHooks.assertHookBlock('codex')
    await installHooks.assertHookBlock('agy')
    const codex = `${isolatedHome}/.codex/hooks.json`
    const agy = `${isolatedHome}/.gemini/config/hooks.json`
    const remaining = [codex, agy].map(file => realFs.readFileSync(file, 'utf8'))
    const stop = JSON.parse(remaining[0]!).hooks.Stop[0].hooks[0].command
    realFs.mkdirSync(`${isolatedHome}/.bridge`, { recursive: true })
    removeHookBlockSpy = spyOn(installHooks, 'removeHookBlock').mockImplementation(async target => {
      const status = await realRemove(target)
      // Suspend at the first destructive step, then admit a real live-lock owner.
      await Promise.resolve()
      realFs.writeFileSync(`${isolatedHome}/.bridge/dev.daemon.lock`, JSON.stringify({ pid: process.pid }))
      return status
    })
    await runUninstall({ force: true })
    expect(removeHookBlockSpy).toHaveBeenCalledTimes(1)
    expect([codex, agy].map(file => realFs.readFileSync(file, 'utf8'))).toEqual(remaining)
    expect(realFs.existsSync(`${isolatedHome}/.jerico/hooks/jerico-hook.sh`)).toBe(true)
    expect(realFs.existsSync(`${isolatedHome}/.jerico/hooks/jerico-rules-hook.sh`)).toBe(true)
    expect(realChildProcess.spawnSync('/bin/sh', ['-c', stop], { env: { HOME: isolatedHome, PATH: process.env.PATH } }).status).toBe(0)
  } finally {
    if (originalProfile === undefined) delete process.env.BRIDGE_PROFILE
    else process.env.BRIDGE_PROFILE = originalProfile
  }
})

test('R1 barrier: a sibling admitted by the final removal prevents shared helper unlink', async () => {
  const originalProfile = process.env.BRIDGE_PROFILE
  delete process.env.BRIDGE_PROFILE
  realFs.mkdirSync(`${isolatedHome}/.jerico/hooks`, { recursive: true })
  const script = `${isolatedHome}/.jerico/hooks/jerico-hook.sh`
  realFs.writeFileSync(script, '#!/bin/sh\nexit 0\n')
  realFs.mkdirSync(`${isolatedHome}/.bridge`, { recursive: true })
  let removals = 0
  removeHookBlockSpy = spyOn(installHooks, 'removeHookBlock').mockImplementation(async () => {
    if (++removals === 5) realFs.writeFileSync(`${isolatedHome}/.bridge/dev.daemon.lock`, JSON.stringify({ pid: process.pid }))
    return 'installed'
  })
  exitSpy = spyOn(process, 'exit').mockImplementation(() => undefined as never)
  execSyncSpy = spyOn(realChildProcess, 'execSync').mockImplementation(() => Buffer.from(''))
  processKillSpy = spyOn(process, 'kill').mockImplementation(() => true)
  try {
    await runUninstall({ force: true })
    expect(removeHookBlockSpy).toHaveBeenCalledTimes(5)
    expect(realFs.existsSync(script)).toBe(true)
  } finally {
    if (originalProfile === undefined) delete process.env.BRIDGE_PROFILE
    else process.env.BRIDGE_PROFILE = originalProfile
  }
})

test('uninstall (c): a live sibling lock prevents shared cleanup; foreign references retain scripts', async () => {
  const originalProfile = process.env.BRIDGE_PROFILE
  process.env.BRIDGE_PROFILE = 'test'
  try {
    const { hasOtherLiveDaemonLock, sharedHelperIsReferenced } = await import('../hooks/legacy-cleanup.js')
    mkdirSync(path.join(isolatedHome, '.bridge'), { recursive: true })
    writeFileSync(path.join(isolatedHome, '.bridge/dev.daemon.lock'), JSON.stringify({ pid: process.pid }))
    expect(hasOtherLiveDaemonLock()).toBe(true)
    mkdirSync(path.join(isolatedHome, '.codex'), { recursive: true })
    const script = path.join(isolatedHome, '.jerico/hooks/jerico-hook.sh')
    writeFileSync(path.join(isolatedHome, '.codex/hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: script }] }] } }))
    expect(sharedHelperIsReferenced(script)).toBe(true)
    writeFileSync(path.join(isolatedHome, '.codex/hooks.json'), '{}')
    expect(sharedHelperIsReferenced(script)).toBe(false)
    // A lock from a profile without settings.json is still a live owner.
    writeFileSync(path.join(isolatedHome, '.bridge/dev.daemon.lock'), 'malformed')
    expect(hasOtherLiveDaemonLock()).toBe(true)
  } finally { if (originalProfile === undefined) delete process.env.BRIDGE_PROFILE; else process.env.BRIDGE_PROFILE = originalProfile }
})

test('R1 helper fence: recheck ownership after the reference scan immediately before unlink', async () => {
  const originalProfile = process.env.BRIDGE_PROFILE
  delete process.env.BRIDGE_PROFILE
  realFs.mkdirSync(`${isolatedHome}/.jerico/hooks`, { recursive: true })
  realFs.mkdirSync(`${isolatedHome}/.bridge`, { recursive: true })
  const script = `${isolatedHome}/.jerico/hooks/jerico-hook.sh`
  realFs.writeFileSync(script, '#!/bin/sh\nexit 0\n')
  removeHookBlockSpy = spyOn(installHooks, 'removeHookBlock').mockImplementation(async () => 'installed')
  const referenceSpy = spyOn(legacyCleanup, 'sharedHelperIsReferenced').mockImplementation(() => {
    realFs.writeFileSync(`${isolatedHome}/.bridge/dev.daemon.lock`, JSON.stringify({ pid: process.pid }))
    return false
  })
  exitSpy = spyOn(process, 'exit').mockImplementation(() => undefined as never)
  execSyncSpy = spyOn(realChildProcess, 'execSync').mockImplementation(() => Buffer.from(''))
  processKillSpy = spyOn(process, 'kill').mockImplementation(() => true)
  try {
    await runUninstall({ force: true })
    expect(referenceSpy).toHaveBeenCalled()
    expect(realFs.existsSync(script)).toBe(true)
  } finally {
    referenceSpy.mockRestore()
    if (originalProfile === undefined) delete process.env.BRIDGE_PROFILE
    else process.env.BRIDGE_PROFILE = originalProfile
  }
})
