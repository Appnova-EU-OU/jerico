import { test, expect } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const modulePath = path.resolve(import.meta.dir, '../profile.ts')
function run(home: string, profile: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('BRIDGE_'))) as Record<string, string>
  env.HOME = home
  env.BRIDGE_PROFILE = profile
  return spawnSync(process.execPath, ['-e', `import { getActiveProfile } from ${JSON.stringify(modulePath)}; console.log(getActiveProfile())`], { env, encoding: 'utf8' })
}
function home() { return mkdtempSync(path.join(tmpdir(), 'profile-admission-')) }
function artifact(h: string, name: string) {
  const p = path.join(h, name)
  mkdirSync(path.dirname(p), { recursive: true })
  writeFileSync(p, '')
}
for (const [label, location] of [
  ['orphan shim', '.bridge/bin/bridge-mcp-CaseProbe'],
  ['plist', 'Library/LaunchAgents/com.jerico.bridge-agent.CaseProbe.plist'],
  ['lock', '.bridge/CaseProbe.daemon.lock'],
  ['log', 'bridge-daemon-CaseProbe.err.log'],
  ['profile directory', '.jerico/profiles/CaseProbe/settings.json'],
] as const) {
  test(`rejects a case alias of ${label}`, () => {
    const h = home(); artifact(h, location)
    const result = run(h, 'caseprobe')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('profile.case_conflict')
  })
}
test('refuses ambiguous spellings', () => {
  const h = home(); artifact(h, '.bridge/bin/bridge-mcp-CaseProbe'); artifact(h, 'Library/LaunchAgents/com.jerico.bridge-agent.caseprobe.plist')
  const result = run(h, 'CaseProbe')
  expect(result.status).toBe(1); expect(result.stderr).toContain('profile.case_ambiguous')
})
test('refuses a new reserved off-case dev', () => {
  const result = run(home(), 'Dev')
  expect(result.status).toBe(1); expect(result.stderr).toContain('profile.invalid')
})
test('fails closed when an artifact directory cannot be scanned', () => {
  const h = home(); artifact(h, '.bridge')
  const result = run(h, 'CaseProbe')
  expect(result.status).toBe(1); expect(result.stderr).toContain('profile.scan_failed')
})
for (const [label, file, invocation] of [
  ['wrapper entry', '../commands/start.ts', 'setupMcpWrapper()'],
  ['launchd entry', '../commands/start.ts', "setupLaunchd('unused')"],
  ['uninstall dry run', '../commands/uninstall.ts', 'await runUninstall({ dryRun: true })'],
  ['desktop', '../../../../apps/desktop/src/main/utils/profile.ts', 'getProfileName()'],
  ['codegraph', '../../../codegraph/src/profile.ts', 'getCodegraphDir()'],
] as const) {
  test(`${label} refuses a case alias`, () => {
    const h = home(); artifact(h, '.bridge/bin/bridge-mcp-CaseProbe')
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('BRIDGE_'))) as Record<string, string>
    env.HOME = h; env.BRIDGE_PROFILE = 'caseprobe'
    const entry = path.resolve(import.meta.dir, file)
    const result = spawnSync(process.execPath, ['-e', `import * as m from ${JSON.stringify(entry)}; const { setupMcpWrapper, setupLaunchd, runUninstall, getProfileName, getCodegraphDir } = m; ${invocation}`], { env, encoding: 'utf8' })
    expect(result.status).toBe(1); expect(result.stderr).toContain('profile.case_conflict')
  })
}

test('existing owner and a new mixed-case profile work while aliases are refused', () => {
  const h = home(); artifact(h, '.bridge/bin/bridge-mcp-CaseProbe')
  expect(run(h, 'CaseProbe').status).toBe(0)
  expect(run(h, 'FreshName').status).toBe(0)
  expect(run(h, 'caseprobe').status).toBe(1)
})

test('an existing Dev owner works, but a new off-case dev is refused', () => {
  const h = home(); artifact(h, '.bridge/bin/bridge-mcp-Dev')
  expect(run(h, 'Dev').status).toBe(0)
  expect(run(home(), 'Dev').status).toBe(1)
})

for (const [label, args] of [
  ['start', ['start']],
  ['stop', ['stop']],
  ['uninstall', ['uninstall', '--force']],
  ['uninstall dry run', ['uninstall', '--dry-run']],
] as const) {
  test(`CLI ${label} refuses before changing the sibling shim`, () => {
    const h = home()
    const shim = path.join(h, '.bridge/bin/bridge-mcp-CaseProbe')
    artifact(h, '.bridge/bin/bridge-mcp-CaseProbe')
    writeFileSync(shim, 'owner')
    // Preload mocks before the CLI imports uninstall. PATH stubs alone cannot
    // intercept token-store's absolute /usr/bin/security executable.
    const harness = home()
    const calls = path.join(harness, 'calls')
    const preload = path.join(harness, 'preload.ts')
    const tokenModule = path.resolve(import.meta.dir, '../token-store.ts')
    writeFileSync(preload, `
      import { mock } from 'bun:test'
      // This preload runs in a standalone Bun subprocess, not the test runner.
      // Restore at process exit; bun:test's afterAll hook is unavailable here.
      const afterAll = (restore) => process.once('exit', restore)
      import { appendFileSync } from 'node:fs'
      const child = {...require('node:child_process')}
      const token = {...require(${JSON.stringify(tokenModule)})}
      afterAll(() => {
        mock.module('node:child_process', () => ({...child, default: child}))
        mock.module(${JSON.stringify(tokenModule)}, () => ({...token, default: token}))
      })
      const mark = (name) => appendFileSync(${JSON.stringify(calls)}, name + '\\n')
      const execSync = () => { mark('launchctl'); return Buffer.from('') }
      const execFileSync = () => { mark('security'); return Buffer.from('') }
      mock.module('node:child_process', () => ({ ...child, execSync, execFileSync,
        spawn: () => { throw new Error('unexpected spawn') },
        spawnSync: () => { throw new Error('unexpected spawnSync') },
        exec: () => { throw new Error('unexpected exec') },
        execFile: () => { throw new Error('unexpected execFile') } }))
      mock.module(${JSON.stringify(tokenModule)}, () => ({ ...token,
        deleteToken: () => { mark('keychain'); execFileSync(); return {file:{status:'missing'},keychain:'deleted'} },
        deleteAllTokens: () => { mark('keychain-all'); execFileSync(); return {status:'success',failedCount:0} } }))
      process.kill = () => { mark('kill'); throw Object.assign(new Error('no such process'), {code:'ESRCH'}) }
    `)
    const snapshot = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const file = path.join(dir, entry.name)
      return entry.isDirectory() ? [file, ...snapshot(file)] : [`${file}=${readFileSync(file, 'utf8')}`]
    }).sort()
    const before = snapshot(h)
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('BRIDGE_'))) as Record<string, string>
    env.HOME = h; env.BUN_RUNTIME_TRANSPILER_CACHE_PATH = '0'
    const entry = path.resolve(import.meta.dir, '../index.ts')
    const result = spawnSync(process.execPath, ['--preload', preload, entry, '--profile', 'caseprobe', ...args], { env, encoding: 'utf8', timeout: 5000 })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('profile.case_conflict')
    expect(readFileSync(shim, 'utf8')).toBe('owner')
    expect(snapshot(h)).toEqual(before)
    if (label === 'uninstall') {
      const control = home()
      artifact(control, '.bridge/CaseProbe.daemon.lock')
      writeFileSync(path.join(control, '.bridge/CaseProbe.daemon.lock'), JSON.stringify({pid: 123456789}))
      const controlResult = spawnSync(process.execPath, ['--preload', preload, entry, '--profile', 'CaseProbe', ...args], {
        env: {...env, HOME: control, JERICO_FORBID_REAL_KEYCHAIN: '1'}, encoding: 'utf8', timeout: 5000,
      })
      expect(controlResult.status).toBe(0)
      const allResult = spawnSync(process.execPath, ['--preload', preload, '-e', `const m=await import(${JSON.stringify(tokenModule)}); m.deleteAllTokens()`], {env, encoding: 'utf8'})
      expect(allResult.status).toBe(0)
      const used = readFileSync(calls, 'utf8')
      for (const name of ['launchctl', 'kill', 'keychain', 'keychain-all', 'security']) expect(used).toContain(`${name}\n`)
    }
  })
}
test('off-case dev is invalid when the built-in owner exists', () => {
  const h = home(); artifact(h, '.jerico/profiles/dev/settings.json')
  const result = run(h, 'Dev')
  expect(result.status).toBe(1); expect(result.stderr).toContain('profile.invalid')
})
