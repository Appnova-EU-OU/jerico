// PR #773 follow-up item 3: `bridge-agent token status` is a read-only diagnostic.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Command } from 'commander'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeSidecar, powerShellDpapiProvider as provider, type DpapiProvider, type WindowsTokenProfile } from '@jerico/shared/windows-token'
import { EXIT_CONFIG_ERROR, EXIT_TEMPORARY_FAILURE } from '../supervisor/decision.js'
import { collectTokenStatus, registerTokenStatusCommand, runTokenStatus, tokenStatusExitCode } from '../commands/token-status.js'

const realProvider = { ...provider }
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const SECRET = 'jerico-secret-token-DO-NOT-PRINT'
let home: string
let profile: WindowsTokenProfile
let calls: { protect: number; unprotect: number }

const fake: DpapiProvider = {
  protect: (token, entropy) => { calls.protect++; return Buffer.concat([entropy, Buffer.from([0]), token]).reverse() },
  unprotect: (ciphertext, entropy) => {
    calls.unprotect++
    const decoded = Buffer.from(ciphertext).reverse()
    const prefix = Buffer.concat([entropy, Buffer.from([0])])
    if (!decoded.subarray(0, prefix.length).equals(prefix)) throw new Error('wrong entropy')
    return decoded.subarray(prefix.length)
  },
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'token-status-'))
  profile = { name: 'ts', configPath: path.join(home, '.jerico', 'profiles', 'ts', 'settings.json') }
  fs.mkdirSync(path.dirname(profile.configPath), { recursive: true })
  calls = { protect: 0, unprotect: 0 }
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  Object.assign(provider, fake)
})
afterEach(() => {
  Object.assign(provider, realProvider)
  Object.defineProperty(process, 'platform', platform)
  fs.rmSync(home, { recursive: true, force: true })
})

const sidecar = () => path.join(path.dirname(profile.configPath), 'token.dpapi.json')
const lock = () => path.join(path.dirname(profile.configPath), 'token.dpapi.lock')
const status = (extra: Partial<Parameters<typeof collectTokenStatus>[0]> = {}) =>
  collectTokenStatus({ profile, legacyConfigPath: null, verify: false, ...extra })

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { out[p] = 'dir'; walk(p) } else out[p] = createHash('sha256').update(fs.readFileSync(p)).digest('hex') + ':' + fs.statSync(p).mtimeMs
    }
  }
  walk(dir)
  return out
}

test('nothing stored: missing, exit 2, no PowerShell/DPAPI call', () => {
  const r = status()
  expect(r).toMatchObject({ schema: 1, profile: 'ts', store: 'none', status: 'missing', plaintextPresent: false, decrypt: 'not_checked' })
  expect(tokenStatusExitCode(r)).toBe(2)
  expect(calls).toEqual({ protect: 0, unprotect: 0 })
})

test('a DPAPI sidecar is found without decrypting and exits 0', () => {
  expect(writeSidecar(profile, SECRET)).not.toBeNull()
  calls = { protect: 0, unprotect: 0 }
  const r = status()
  expect(r).toMatchObject({ store: 'dpapi', status: 'found', decrypt: 'not_checked', lock: { state: 'none' } })
  expect(tokenStatusExitCode(r)).toBe(0)
  expect(calls.unprotect).toBe(0)
})

test('--verify performs one real decrypt and reports ok', () => {
  writeSidecar(profile, SECRET); calls = { protect: 0, unprotect: 0 }
  const r = status({ verify: true })
  expect(r).toMatchObject({ status: 'found', decrypt: 'ok' })
  expect(calls.unprotect).toBe(1)
  expect(JSON.stringify(r)).not.toContain(SECRET)
})

test('--verify with an unavailable DPAPI is transient (75)', () => {
  writeSidecar(profile, SECRET)
  const r = status({ verify: true, provider: { protect: fake.protect, unprotect: () => { throw new Error('powershell missing') } } })
  expect(r).toMatchObject({ status: 'unavailable', decrypt: 'unavailable' })
  expect(tokenStatusExitCode(r)).toBe(EXIT_TEMPORARY_FAILURE)
})

test('legacy plaintext only is reported as plaintext, usable (0), and is not migrated', () => {
  fs.writeFileSync(profile.configPath, JSON.stringify({ token: SECRET, server: 'x' }))
  const before = snapshot(home)
  const r = status()
  expect(r).toMatchObject({ store: 'plaintext', status: 'found', plaintextPresent: true })
  expect(tokenStatusExitCode(r)).toBe(0)
  expect(fs.existsSync(sidecar())).toBe(false)
  expect(snapshot(home)).toEqual(before)
  expect(JSON.stringify(r)).not.toContain(SECRET)
})

test('the unnamed profile also sees the legacy config path', () => {
  const unnamed: WindowsTokenProfile = { name: null, configPath: path.join(home, '.jerico', 'settings.json') }
  const legacy = path.join(home, '.bridge', 'config.json')
  fs.mkdirSync(path.dirname(legacy), { recursive: true }); fs.writeFileSync(legacy, JSON.stringify({ token: SECRET }))
  expect(collectTokenStatus({ profile: unnamed, legacyConfigPath: legacy, verify: false })).toMatchObject({ profile: null, store: 'plaintext', status: 'found' })
})

test('a corrupt sidecar is persistent (78)', () => {
  fs.writeFileSync(sidecar(), '{not json')
  const r = status()
  expect(r.status).toBe('corrupt')
  expect(tokenStatusExitCode(r)).toBe(EXIT_CONFIG_ERROR)
})

test('a sidecar written for another profile is profileMismatch (78)', () => {
  writeSidecar(profile, SECRET)
  const other: WindowsTokenProfile = { name: 'other', configPath: path.join(home, '.jerico', 'profiles', 'other', 'settings.json') }
  fs.mkdirSync(path.dirname(other.configPath), { recursive: true })
  fs.copyFileSync(sidecar(), path.join(path.dirname(other.configPath), 'token.dpapi.json'))
  const r = status({ profile: other })
  expect(r.status).toBe('profileMismatch')
  expect(tokenStatusExitCode(r)).toBe(EXIT_CONFIG_ERROR)
})

test('an unreadable sidecar (a directory) is transient (75)', () => {
  fs.mkdirSync(sidecar())
  const r = status()
  expect(r.status).toBe('io_error')
  expect(tokenStatusExitCode(r)).toBe(EXIT_TEMPORARY_FAILURE)
})

test('lock states: fresh is transient, stale is healed (0), a non-file is persistent', () => {
  writeSidecar(profile, SECRET)
  fs.writeFileSync(lock(), '')
  expect(status().lock.state).toBe('fresh')
  expect(tokenStatusExitCode(status())).toBe(EXIT_TEMPORARY_FAILURE)

  const old = new Date(Date.now() - 10 * 60_000)
  fs.utimesSync(lock(), old, old)
  const stale = status()
  expect(stale.lock.state).toBe('stale')
  expect(stale.lock.ageMs).toBeGreaterThan(2 * 60_000)
  expect(tokenStatusExitCode(stale)).toBe(0)
  expect(fs.existsSync(lock())).toBe(true) // never taken over or deleted

  fs.rmSync(lock()); fs.mkdirSync(lock())
  expect(status().lock.state).toBe('invalid')
  expect(tokenStatusExitCode(status())).toBe(EXIT_CONFIG_ERROR)
})

test('status never changes any file and never reveals ciphertext or token', () => {
  writeSidecar(profile, SECRET)
  fs.writeFileSync(profile.configPath, JSON.stringify({ token: SECRET }))
  const ciphertext = (JSON.parse(fs.readFileSync(sidecar(), 'utf8')) as { ciphertext: string }).ciphertext
  const before = snapshot(home)
  const out: string[] = []
  runTokenStatus({ json: false, verify: true }, { profile, legacyConfigPath: null, out: (s) => out.push(s), setExitCode: () => {} })
  runTokenStatus({ json: true, verify: false }, { profile, legacyConfigPath: null, out: (s) => out.push(s), setExitCode: () => {} })
  expect(snapshot(home)).toEqual(before)
  const all = out.join('')
  expect(all).not.toContain(SECRET)
  expect(all).not.toContain(ciphertext)
})

test('--json prints exactly one JSON object and sets the exit code', () => {
  const out: string[] = []; let code = -1
  runTokenStatus({ json: true, verify: false }, { profile, legacyConfigPath: null, out: (s) => out.push(s), setExitCode: (c) => { code = c } })
  const text = out.join('')
  expect(text.trim().split('\n').length).toBe(1)
  expect(JSON.parse(text)).toMatchObject({ schema: 1, status: 'missing' })
  expect(code).toBe(2)
})

test('an internal failure exits 1', () => {
  let code = -1
  runTokenStatus({ json: true, verify: false }, { profile, legacyConfigPath: null, out: () => { throw new Error('boom') }, setExitCode: (c) => { code = c } })
  expect(code).toBe(1)
})

test('registration: `token status` is added only through the win32 block in index.ts', () => {
  const program = new Command()
  registerTokenStatusCommand(program)
  const token = program.commands.find((c) => c.name() === 'token')!
  expect(token.commands.map((c) => c.name())).toEqual(['status'])
  const src = fs.readFileSync(path.join(import.meta.dir, '..', 'index.ts'), 'utf8').replace(/\r\n/g, '\n')
  const block = src.match(/if \(process\.platform === 'win32'\) \{\n([\s\S]*?)\n\}\n/)![1]
  expect(block).toContain('registerTokenStatusCommand(program)')
  expect(src.split('registerTokenStatusCommand(program)').length - 1).toBe(1)
})

test('human hints use the profile-qualified auth command for a named profile and the bare one otherwise', () => {
  const render = (prof: WindowsTokenProfile, legacy: string | null) => {
    const out: string[] = []
    runTokenStatus({ json: false, verify: false }, { profile: prof, legacyConfigPath: legacy, out: (s) => out.push(s), setExitCode: () => {} })
    return out.join('')
  }
  expect(render(profile, null)).toContain('run `bridge-agent --profile ts auth`')
  const unnamed: WindowsTokenProfile = { name: null, configPath: path.join(home, 'unnamed-settings.json') }
  const text = render(unnamed, null)
  expect(text).toContain('run `bridge-agent auth`')
  expect(text).not.toContain('--profile')
})
