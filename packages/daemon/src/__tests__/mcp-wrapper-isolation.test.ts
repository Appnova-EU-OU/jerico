import { test, expect, afterEach, spyOn } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, existsSync, rmSync, chmodSync, symlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { setupMcpWrapper } from '../commands/start.js'
import { resolveMcpBin, resolveMcpArgs } from '../ws/client.js'

const home = mkdtempSync(path.join(process.env.HOME!, 'mcp-test-'))
const original = { home: process.env.HOME, profile: process.env.BRIDGE_PROFILE, pkg: (process as any).pkg, execPath: process.execPath, platform: process.platform }
process.env.HOME = home
;(process as any).pkg = {}
function profile(name?: string) { if (name) process.env.BRIDGE_PROFILE = name; else delete process.env.BRIDGE_PROFILE }
function shim(name?: string) { return path.join(home, '.bridge/bin', `bridge-mcp${name ? `-${name}` : ''}`) }
function executable(value: string) { Object.defineProperty(process, 'execPath', { value, configurable: true }) }
afterEach(() => { profile(); Object.defineProperty(process, 'platform', { value: original.platform, configurable: true }) })

 test('profile wrappers remain independent in both start orders', () => {
  for (const order of [[undefined, 'dev', 'other'], ['other', 'dev', undefined]]) {
    rmSync(path.join(home, '.bridge'), { recursive: true, force: true })
    mkdirSync(path.dirname(shim()), { recursive: true })
    writeFileSync(shim(), 'seed', { mode: 0o640 }); chmodSync(shim(), 0o640)
    for (const name of order) {
      profile(name); executable(`/binary/${name ?? 'default'}`); setupMcpWrapper()
      if (name && !order.slice(0, order.indexOf(name)).includes(undefined)) {
        expect(readFileSync(shim(), 'utf8')).toBe('seed'); expect(statSync(shim()).mode & 0o777).toBe(0o640)
      }
    }
    for (const name of order) expect(readFileSync(shim(name), 'utf8')).toContain(`/binary/${name ?? 'default'}`)
  }
})
test('named-first creates only its wrapper and resolver never falls back to default', () => {
  rmSync(path.join(home, '.bridge'), { recursive: true, force: true }); profile('dev'); executable('/nonexistent/daemon')
  setupMcpWrapper(); expect(existsSync(shim('dev'))).toBe(true); expect(existsSync(shim())).toBe(false)
  expect(resolveMcpBin()).toBe(shim('dev'))
  rmSync(shim('dev')); writeFileSync(shim(), 'default')
  expect(() => resolveMcpBin()).toThrow('mcp.unavailable')
})
test('quoted executable forwards arguments and replaces symlinks without following them', () => {
  profile('quote'); const bin = path.join(home, `binary space\"$'\`name`)
  writeFileSync(bin, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 })
  mkdirSync(path.dirname(shim('quote')), { recursive: true }); const victim = path.join(home, 'victim'); writeFileSync(victim, 'safe')
  symlinkSync(victim, shim('quote')); executable(bin); setupMcpWrapper()
  expect(readFileSync(victim, 'utf8')).toBe('safe')
  expect(execFileSync(shim('quote'), ['a b', '$x', "q'v"], { encoding: 'utf8' })).toBe("bridge-mcp\na b\n$x\nq'v\n")
  expect(statSync(shim('quote')).mode & 0o777).toBe(0o755)
})
test('Windows packaged daemon does not write wrapper and passes subcommand', () => {
  profile('windows'); Object.defineProperty(process, 'platform', { value: 'win32', configurable: true }); setupMcpWrapper()
  expect(existsSync(shim('windows'))).toBe(false); expect(resolveMcpArgs()).toEqual(['bridge-mcp'])
})
import { afterAll } from 'bun:test'
afterAll(() => { process.env.HOME = original.home; if (original.profile) process.env.BRIDGE_PROFILE = original.profile; else delete process.env.BRIDGE_PROFILE; (process as any).pkg = original.pkg; executable(original.execPath); rmSync(home, { recursive: true, force: true }) })

for (const kind of ['symlink', 'directory']) {
  test(`named resolver rejects ${kind} after writer failure`, () => {
    profile('invalid'); const binDir = path.dirname(shim()); mkdirSync(binDir, { recursive: true }); executable('/nonexistent/daemon')
    writeFileSync(shim(), 'default'); rmSync(shim('invalid'), { recursive: true, force: true })
    if (kind === 'symlink') symlinkSync(shim(), shim('invalid')); else mkdirSync(shim('invalid'))
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      chmodSync(binDir, 0o555)
      try { setupMcpWrapper() } finally { chmodSync(binDir, 0o755) }
      expect(warn.mock.calls.some(call => String(call[0]).includes('mcp.wrapper.write.failed'))).toBe(true)
      expect(() => resolveMcpBin()).toThrow('mcp.unavailable')
    } finally { chmodSync(binDir, 0o755); warn.mockRestore(); rmSync(shim('invalid'), { recursive: true, force: true }) }
  })
}
test('named resolver accepts only regular shim or bundled fallback', () => {
  profile('invalid'); const bundleDir = path.join(home, 'bundle'); mkdirSync(bundleDir, { recursive: true }); executable(path.join(bundleDir, 'daemon'))
  const bundled = path.join(bundleDir, 'bridge-mcp.cjs'); symlinkSync(shim(), bundled)
  expect(() => resolveMcpBin()).toThrow('mcp.unavailable')
  rmSync(bundled); mkdirSync(bundled); expect(() => resolveMcpBin()).toThrow('mcp.unavailable')
  rmSync(bundled, { recursive: true }); writeFileSync(bundled, 'bundle'); expect(resolveMcpBin()).toBe(bundled)
  writeFileSync(shim('invalid'), 'named'); expect(resolveMcpBin()).toBe(shim('invalid'))
})
