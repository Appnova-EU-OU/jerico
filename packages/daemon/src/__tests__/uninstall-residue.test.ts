import { test, expect, spyOn, mock, afterEach, afterAll, beforeEach } from 'bun:test'
import * as realFs from 'node:fs'
import * as realChildProcess from 'node:child_process'
import { userInfo } from 'node:os'
import path from 'node:path'
import { runUninstall } from '../commands/uninstall.js'
import * as installHooks from '../hooks/install.js'

// runUninstall-level behaviour against a REAL filesystem inside a throwaway
// HOME. Only the machine-touching edges are stubbed: launchctl (execSync),
// process.kill/exit, the Claude hook block, the token store (its Keychain path
// runs /usr/bin/security by absolute path, so a PATH shim cannot intercept it)
// and the recursive rmSync of the evidence root. Paths are spelled out literally
// rather than read from profile.ts so the assertions do not depend on the code
// under test.

const ENV_KEYS = ['HOME', 'BRIDGE_PROFILE'] as const
let savedEnv: Record<string, string | undefined>
let home: string
const spies: Array<{ mockRestore(): void }> = []

const realTokenStore = { ...require('../token-store.js') }
afterAll(() => {
  mock.module('../token-store.js', () => ({ ...realTokenStore, default: realTokenStore }))
})

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  home = realFs.realpathSync(realFs.mkdtempSync('/tmp/jerico-uninstall-residue-'))
  process.env['HOME'] = home

  spies.push(
    spyOn(realChildProcess, 'execSync').mockImplementation(() => Buffer.from('')),
    spyOn(realFs, 'rmSync').mockImplementation(() => {}),
    spyOn(process, 'kill').mockImplementation(() => true),
    spyOn(process, 'exit').mockImplementation(() => undefined as never),
    spyOn(installHooks, 'removeHookBlock').mockImplementation(async () => 'installed'),
  )
  mock.module('../token-store.js', () => ({ deleteToken: () => ({ file: { status: 'absent' }, keychain: 'not_applicable' }), deleteAllTokens: () => ({ status: 'not_applicable', failedCount: 0 }) }))
})

afterEach(() => {
  while (spies.length) spies.pop()!.mockRestore()
  mock.restore()
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  realFs.rmSync(home, { recursive: true, force: true })
})

function touch(rel: string): string {
  const p = path.join(home, rel)
  realFs.mkdirSync(path.dirname(p), { recursive: true })
  realFs.writeFileSync(p, 'x')
  return p
}

async function uninstall(profile: string | undefined): Promise<void> {
  if (profile) process.env['BRIDGE_PROFILE'] = profile
  else delete process.env['BRIDGE_PROFILE']
  // Last line of defence: never run a real uninstall against the real home.
  expect(process.env['HOME']).toBe(home)
  expect(home).not.toBe(userInfo().homedir)
  await runUninstall({ dryRun: false, force: true })
}

const SHARED_MCP = '.bridge/bin/bridge-mcp'

test('dev uninstall unlinks its lifecycle log, spawn manifest and intro marker', async () => {
  const residue = [
    touch('bridge-daemon-dev.lifecycle.log'),
    touch('.bridge/spawn-manifest-dev.json'),
    touch('.jerico/profiles/dev/intro-seen'),
  ]
  await uninstall('dev')
  for (const p of residue) expect({ p, exists: realFs.existsSync(p) }).toEqual({ p, exists: false })
})

test('default-profile uninstall unlinks its lifecycle log, spawn manifest and intro marker', async () => {
  const residue = [
    touch('bridge-daemon.lifecycle.log'),
    touch('.bridge/spawn-manifest.json'),
    touch('.jerico/intro-seen'),
  ]
  await uninstall(undefined)
  for (const p of residue) expect({ p, exists: realFs.existsSync(p) }).toEqual({ p, exists: false })
})

test('dev uninstall keeps the shared bridge-mcp wrapper while the prod profile is installed', async () => {
  const wrapper = touch(SHARED_MCP)
  touch('.jerico/settings.json')
  const manifest = touch('.bridge/spawn-manifest-dev.json')
  await uninstall('dev')
  expect(realFs.existsSync(manifest)).toBe(false) // the dev residue step did run
  expect(realFs.existsSync(wrapper)).toBe(true)
})

test('dev uninstall keeps the shared bridge-mcp wrapper while another named profile is installed', async () => {
  const wrapper = touch(SHARED_MCP)
  touch('.jerico/profiles/other/settings.json')
  const manifest = touch('.bridge/spawn-manifest-dev.json')
  await uninstall('dev')
  expect(realFs.existsSync(manifest)).toBe(false)
  expect(realFs.existsSync(wrapper)).toBe(true)
})

test('default-profile uninstall keeps the shared bridge-mcp wrapper while a named profile is installed', async () => {
  const wrapper = touch(SHARED_MCP)
  touch('.jerico/profiles/dev/settings.json')
  const manifest = touch('.bridge/spawn-manifest.json')
  await uninstall(undefined)
  expect(realFs.existsSync(manifest)).toBe(false)
  expect(realFs.existsSync(wrapper)).toBe(true)
})

test('the last profile that is removed also removes the shared wrapper', async () => {
  const shared = touch(SHARED_MCP)
  const wrapper = touch('.bridge/bin/bridge-mcp-dev')
  touch('.jerico/settings.json')
  touch('.jerico/profiles/dev/settings.json')
  await uninstall(undefined)
  expect(realFs.existsSync(shared)).toBe(true)
  expect(realFs.existsSync(wrapper)).toBe(true)
  process.env['BRIDGE_PROFILE'] = 'dev'
  await runUninstall({ dryRun: true, force: true })
  expect(realFs.existsSync(shared)).toBe(true)
  await uninstall('dev')
  expect(realFs.existsSync(wrapper)).toBe(false)
  expect(realFs.existsSync(shared)).toBe(false)
  expect(realFs.existsSync(path.join(home, '.bridge/bin'))).toBe(false)
})

test('with two named profiles only the last removal takes the shared wrapper', async () => {
  const shared = touch(SHARED_MCP)
  touch('.jerico/profiles/dev/settings.json')
  touch('.jerico/profiles/other/settings.json')
  await uninstall('dev')
  expect(realFs.existsSync(shared)).toBe(true)
  await uninstall('other')
  expect(realFs.existsSync(shared)).toBe(false)
})

for (const evidence of [
  'Library/LaunchAgents/com.jerico.bridge-agent.plist',
  '.bridge/bridge-agent-wrapper.sh',
  '.bridge/daemon.lock',
]) {
  test(`named uninstall keeps the shared wrapper while the default profile still has ${evidence}`, async () => {
    const shared = touch(SHARED_MCP)
    touch(evidence)
    touch('.jerico/profiles/dev/settings.json')
    await uninstall('dev')
    expect(realFs.existsSync(shared)).toBe(true)
  })
}

test('default-profile uninstall removes the shared bridge-mcp wrapper when no other profile remains', async () => {
  const wrapper = touch(SHARED_MCP)
  touch('.jerico/settings.json')
  await uninstall(undefined)
  expect(realFs.existsSync(wrapper)).toBe(false)
})

 test('named uninstall removes its own wrapper with sibling settings and dry-run preserves it', async () => {
  const shared = touch(SHARED_MCP)
  const own = touch('.bridge/bin/bridge-mcp-dev')
  const sibling = touch('.bridge/bin/bridge-mcp-other')
  touch('.jerico/profiles/other/settings.json')
  process.env['BRIDGE_PROFILE'] = 'dev'
  await runUninstall({ dryRun: true, force: true })
  expect(realFs.existsSync(own)).toBe(true)
  await uninstall('dev')
  expect(realFs.existsSync(own)).toBe(false)
  expect(realFs.existsSync(shared)).toBe(true)
  expect(realFs.existsSync(sibling)).toBe(true)
})

test('named uninstall preserves dangling shim on dry-run then removes only the link', async () => {
  const target = path.join(home, 'missing-target')
  const link = path.join(home, '.bridge/bin/bridge-mcp-dev')
  realFs.mkdirSync(path.dirname(link), { recursive: true }); realFs.symlinkSync(target, link)
  process.env['BRIDGE_PROFILE'] = 'dev'
  await runUninstall({ dryRun: true, force: true })
  expect(realFs.lstatSync(link).isSymbolicLink()).toBe(true)
  await uninstall('dev')
  expect(() => realFs.lstatSync(link)).toThrow()
  expect(realFs.existsSync(target)).toBe(false)
})

test('named uninstall unlinks a shim symlink without deleting its target', async () => {
  const target = touch('target')
  const link = path.join(home, '.bridge/bin/bridge-mcp-dev')
  realFs.mkdirSync(path.dirname(link), { recursive: true }); realFs.symlinkSync(target, link)
  await uninstall('dev')
  expect(() => realFs.lstatSync(link)).toThrow()
  expect(realFs.readFileSync(target, 'utf8')).toBe('x')
})
