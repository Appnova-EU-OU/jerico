import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectSidecar, writeSidecar, powerShellDpapiProvider as provider } from '@jerico/shared/windows-token'
import { loadConfig, mergeSettings, saveConfig } from '../config.js'
import { getConfigPath } from '../profile.js'
import { deleteAllTokens, deleteToken, getToken, hasToken, setToken } from '../token-store.js'

import { home, server, setPlatform, sidecar, legacy, write, read, fakeProtect, fakeUnprotect, registerTokenFixture } from './windows-token.fixture.js'

registerTokenFixture()

test('Windows auth writes a profile-bound envelope and config saves never copy the bearer', () => {
  process.env.BRIDGE_PROFILE = 'CaseSensitive'
  write(getConfigPath(), { server, token: 'old-token' })
  expect(setToken('new-token')).toBe('dpapi')
  expect(read(sidecar())).toEqual({
    v: 1, provider: 'windows-dpapi', scope: 'CurrentUser', profileKey: 'named:casesensitive',
    ciphertext: expect.any(String),
  })
  expect(fs.readFileSync(sidecar(), 'utf8')).not.toContain('new-token')
  mergeSettings({ name: 'update', token: 'ignored' })
  saveConfig({ server, name: 'update', token: 'ignored' })
  expect(read(getConfigPath())).toEqual({ server, name: 'update' })
  expect(loadConfig().token).toBe('new-token')
})

test('a legacy-only installation migrates without losing its endpoint or token', () => {
  write(legacy(), { server, token: 'fixture', name: 'legacy' })
  expect(hasToken()).toBe(true)
  expect(fs.existsSync(sidecar())).toBe(false)
  expect(getToken()).toMatchObject({ status: 'found', token: 'fixture', source: 'dpapi' })
  expect(read(legacy())).toEqual({ server, name: 'legacy' })
  expect(loadConfig().token).toBe('fixture')
  expect(loadConfig().server).toBe(server)
})

test('migration verifies the published bytes and strips both copies, including a stale old-writer snapshot', () => {
  write(getConfigPath(), { server, token: 'active' })
  write(legacy(), { server, token: 'old-global' })
  const oldWriter = read(getConfigPath())
  expect(getToken()).toMatchObject({ status: 'found', token: 'active', source: 'dpapi' })
  expect(read(getConfigPath())).toEqual({ server })
  expect(read(legacy())).toEqual({ server })
  const original = fs.readFileSync(sidecar())
  write(getConfigPath(), { ...oldWriter, token: 'stale', name: 'racing-writer' })
  expect(getToken().token).toBe('active')
  expect(read(getConfigPath())).toEqual({ server, name: 'racing-writer' })
  expect(fs.readFileSync(sidecar())).toEqual(original)
})

test.each([
  ['malformed JSON', '{', 'corrupt'],
  ['oversized data', 'x'.repeat(64 * 1024 + 1), 'corrupt'],
  ['noncanonical base64', JSON.stringify({ v: 1, provider: 'windows-dpapi', scope: 'CurrentUser', profileKey: 'unnamed', ciphertext: 'Zh==' }), 'corrupt'],
  ['different profile', JSON.stringify({ v: 1, provider: 'windows-dpapi', scope: 'CurrentUser', profileKey: 'named:default', ciphertext: 'Zg==' }), 'corrupt'],
  ['foreign ciphertext', JSON.stringify({ v: 1, provider: 'windows-dpapi', scope: 'CurrentUser', profileKey: 'unnamed', ciphertext: 'Zg==' }), 'unavailable'],
])('present sidecar fails closed with %s and settings writers keep the only plaintext', (_title, contents, status) => {
  write(getConfigPath(), { server, token: 'legacy' })
  fs.writeFileSync(sidecar(), contents)
  expect(getToken()).toMatchObject({ status, found: false, token: null })
  expect(hasToken()).toBe(false)
  mergeSettings({ name: 'merge' })
  saveConfig({ server, name: 'save', token: 'ignored' })
  expect(read(getConfigPath())).toEqual({ server, name: 'save', token: 'legacy' })
  expect(fs.readFileSync(sidecar(), 'utf8')).toBe(contents)
})

test('an unsafe sidecar path is an I/O failure, even when plaintext exists', () => {
  write(getConfigPath(), { token: 'legacy' })
  fs.symlinkSync(path.join(home, 'missing-target'), sidecar())
  expect(getToken()).toMatchObject({ status: 'io_error', found: false, token: null })
  expect(read(getConfigPath()).token).toBe('legacy')
})

test.each(['protect', 'fsync', 'rename'] as const)(
  'migration interruption at %s retains plaintext and can retry',
  (step) => {
    write(getConfigPath(), { server, token: 'legacy' })
    let fault: { mockRestore(): void } | undefined
    const fail = () => { throw Object.assign(new Error('injected failure'), { code: 'EIO' }) }
    if (step === 'protect') provider.protect = fail
    if (step === 'fsync') fault = spyOn(fs, 'fsyncSync').mockImplementationOnce(fail)
    if (step === 'rename') fault = spyOn(fs, 'renameSync').mockImplementationOnce(fail)
    try {
      expect(getToken()).toMatchObject({ found: true, token: 'legacy', source: 'file' })
      expect(read(getConfigPath()).token).toBe('legacy')
      expect(fs.existsSync(sidecar())).toBe(false)
    } finally {
      fault?.mockRestore()
      provider.protect = fakeProtect
    }
    expect(getToken()).toMatchObject({ found: true, token: 'legacy', source: 'dpapi' })
    expect(read(getConfigPath())).not.toHaveProperty('token')
  },
)

test('a final read failure cannot erase the published copy another writer has verified', () => {
  write(getConfigPath(), { server, token: 'legacy' })
  let published = false
  provider.unprotect = (ciphertext, entropy) => {
    if (fs.existsSync(sidecar()) && !published) {
      published = true
      mergeSettings({ name: 'concurrent' })
      expect(read(getConfigPath())).not.toHaveProperty('token')
      throw new Error('final read interrupted')
    }
    return fakeUnprotect(ciphertext, entropy)
  }
  expect(getToken()).toMatchObject({ found: true, token: 'legacy', source: 'dpapi' })
  expect(read(getConfigPath())).toEqual({ server, name: 'concurrent' })
  expect(fs.existsSync(sidecar())).toBe(true)
})

test('a failed auth readback keeps the replacement after a concurrent reader removes plaintext', () => {
  write(getConfigPath(), { server, token: 'legacy' })
  write(sidecar(), {
    v: 1, provider: 'windows-dpapi', scope: 'CurrentUser', profileKey: 'unnamed', ciphertext: 'Zg==',
  })
  expect(getToken()).toMatchObject({ status: 'unavailable', found: false })
  expect(read(getConfigPath()).token).toBe('legacy')

  let concurrentRead: ReturnType<typeof getToken> | undefined
  let failedReadback = false
  provider.unprotect = (ciphertext, entropy) => {
    if (!failedReadback && read(sidecar()).ciphertext === ciphertext.toString('base64')) {
      failedReadback = true
      concurrentRead = getToken()
      throw new Error('final read interrupted')
    }
    return fakeUnprotect(ciphertext, entropy)
  }

  expect(setToken('legacy')).toBe('none')
  expect(concurrentRead).toMatchObject({ status: 'found', token: 'legacy', source: 'dpapi' })
  expect(read(getConfigPath())).toEqual({ server })
  expect(getToken()).toMatchObject({ status: 'found', token: 'legacy', source: 'dpapi' })
})

test('a final read failure leaves plaintext intact until DPAPI is available again', () => {
  write(getConfigPath(), { server, token: 'legacy' })
  provider.unprotect = (ciphertext, entropy) => {
    if (fs.existsSync(sidecar())) throw new Error('final read interrupted')
    return fakeUnprotect(ciphertext, entropy)
  }
  expect(getToken()).toMatchObject({ found: false, status: 'unavailable' })
  expect(read(getConfigPath()).token).toBe('legacy')
  expect(fs.existsSync(sidecar())).toBe(true)
  provider.unprotect = fakeUnprotect
  expect(getToken()).toMatchObject({ token: 'legacy', source: 'dpapi' })
  expect(read(getConfigPath())).not.toHaveProperty('token')
})

test('an interrupted plaintext cleanup leaves both copies until the next read', () => {
  write(getConfigPath(), { server, token: 'legacy' })
  const rename = fs.renameSync
  const fault = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (to === getConfigPath()) throw Object.assign(new Error('cleanup interrupted'), { code: 'EIO' })
    rename(from, to)
  })
  try {
    expect(getToken()).toMatchObject({ token: 'legacy', source: 'dpapi' })
    expect(read(getConfigPath()).token).toBe('legacy')
    expect(fs.existsSync(sidecar())).toBe(true)
  } finally {
    fault.mockRestore()
  }
  expect(getToken().token).toBe('legacy')
  expect(read(getConfigPath())).not.toHaveProperty('token')
})

test('rotation keeps the replacement and reports failure if final readback differs', () => {
  expect(setToken('retained')).toBe('dpapi')
  expect(getToken()).toMatchObject({ token: 'retained', source: 'dpapi' })
  const previous = fs.readFileSync(sidecar())
  provider.unprotect = (ciphertext, entropy) => {
    const result = fakeUnprotect(ciphertext, entropy)
    if (!fs.readFileSync(sidecar()).equals(previous) && result.toString() === 'replacement') {
      provider.unprotect = fakeUnprotect
      return Buffer.from('mismatch')
    }
    return result
  }
  expect(setToken('replacement')).toBe('none')
  expect(getToken()).toMatchObject({ token: 'replacement', source: 'dpapi' })
})

test('fresh lock makes auth wait then report contention; a stale lock can be taken over', () => {
  write(getConfigPath(), { token: 'legacy' })
  const lock = path.join(path.dirname(sidecar()), 'token.dpapi.lock')
  fs.writeFileSync(lock, '')
  expect(() => setToken('concurrent')).toThrow('Another Jerico process is updating the token')
  expect(fs.existsSync(sidecar())).toBe(false)
  expect(read(getConfigPath()).token).toBe('legacy')
  const old = new Date(Date.now() - 10 * 60_000)
  fs.utimesSync(lock, old, old)
  expect(setToken('concurrent')).toBe('dpapi')
  expect(getToken().token).toBe('concurrent')
  expect(fs.existsSync(lock)).toBe(false)
})

test('deleteToken selects one profile; deleteAllTokens includes sidecar-only profiles', () => {
  expect(setToken('global')).toBe('dpapi')
  const globalSidecar = sidecar()
  process.env.BRIDGE_PROFILE = 'default'
  expect(setToken('named-default')).toBe('dpapi')
  const namedSidecar = sidecar()
  process.env.BRIDGE_PROFILE = 'other'
  expect(setToken('other')).toBe('dpapi')
  const otherSidecar = sidecar()
  expect(deleteToken()).toMatchObject({ dpapi: 'deleted' })
  expect(fs.existsSync(otherSidecar)).toBe(false)
  expect(fs.existsSync(namedSidecar)).toBe(true)
  expect(fs.existsSync(globalSidecar)).toBe(true)
  expect(deleteAllTokens()).toEqual({ status: 'deleted', failedCount: 0 })
  expect(fs.existsSync(namedSidecar)).toBe(false)
  expect(fs.existsSync(globalSidecar)).toBe(false)
})

test('unnamed deletion removes plaintext legacy data so it cannot be read back', () => {
  write(legacy(), { server, token: 'legacy' })
  expect(setToken('global')).toBe('dpapi')
  write(legacy(), { server, token: 'stale' })
  expect(deleteToken()).toMatchObject({ dpapi: 'deleted' })
  expect(read(legacy())).toEqual({ server })
  expect(getToken()).toMatchObject({ status: 'missing', found: false })
})

test('profile names differing only by case share one key; a legacy mixed-case sidecar stays readable', () => {
  process.env.BRIDGE_PROFILE = 'ZZR1'
  expect(setToken('mixed')).toBe('dpapi')
  expect(read(sidecar()).profileKey).toBe('named:zzr1')
  process.env.BRIDGE_PROFILE = 'zzr1'
  // Same directory on NTFS, same key and entropy: the lowercase spelling reads it.
  expect(getToken()).toMatchObject({ status: 'found', token: 'mixed' })
  // A sidecar written before the fix carries the name as typed, with entropy derived from that key.
  process.env.BRIDGE_PROFILE = 'LegacyCase'
  const legacyEnvelope = {
    v: 1, provider: 'windows-dpapi', scope: 'CurrentUser', profileKey: 'named:LegacyCase',
    ciphertext: fakeProtect(Buffer.from('old-token'), Buffer.from('com.jerico.bridge-agent/windows-token/v1\0named:LegacyCase')).toString('base64'),
  }
  write(sidecar(), legacyEnvelope)
  expect(getToken()).toMatchObject({ status: 'found', token: 'old-token' })
})

test('auth reports lock contention after a bounded wait and names the sidecar on a profile mismatch', () => {
  const lock = path.join(path.dirname(sidecar()), 'token.dpapi.lock')
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  fs.writeFileSync(lock, '')
  const started = Date.now()
  let busy: NodeJS.ErrnoException | undefined
  try { setToken('x') } catch (error) { busy = error as NodeJS.ErrnoException }
  expect(busy?.code).toBe('JERICO_TOKEN_LOCK_BUSY')
  expect(busy?.message).toContain('Another Jerico process is updating the token')
  expect(Date.now() - started).toBeLessThan(10_000)
  fs.rmSync(lock)

  write(sidecar(), { v: 1, provider: 'windows-dpapi', scope: 'CurrentUser', profileKey: 'named:other', ciphertext: 'Zg==' })
  let mismatch: NodeJS.ErrnoException | undefined
  try { setToken('y') } catch (error) { mismatch = error as NodeJS.ErrnoException }
  expect(mismatch?.code).toBe('JERICO_TOKEN_PROFILE_MISMATCH')
  expect(mismatch?.message).toContain(sidecar())
})

test('an uninstall winning the sidecar lock prevents a queued migration from resurrecting a token', () => {
  write(getConfigPath(), { server, token: 'legacy' })
  const open = fs.openSync
  const lock = path.join(path.dirname(sidecar()), 'token.dpapi.lock')
  let uninstallWon = false
  const fault = spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
    if (file === lock && !uninstallWon) {
      uninstallWon = true
      expect(deleteToken()).toMatchObject({ dpapi: 'deleted' })
    }
    return open(file, flags, mode)
  })
  try {
    expect(getToken()).toMatchObject({ found: false, status: 'missing' })
    expect(read(getConfigPath())).toEqual({ server })
    expect(fs.existsSync(sidecar())).toBe(false)
  } finally {
    fault.mockRestore()
  }
})

test('a mismatched profile envelope cannot be replaced or deleted by selected-profile auth or uninstall', () => {
  process.env.BRIDGE_PROFILE = 'First'
  expect(setToken('first-profile')).toBe('dpapi')
  const first = sidecar()
  const original = fs.readFileSync(first)
  process.env.BRIDGE_PROFILE = 'second'
  // Model a foreign envelope copied into another profile's directory.
  fs.mkdirSync(path.dirname(sidecar()), { recursive: true })
  if (!fs.existsSync(sidecar())) fs.linkSync(first, sidecar())
  expect(getToken()).toMatchObject({ status: 'corrupt', found: false })
  expect(() => setToken('other-profile')).toThrow(sidecar())
  expect(deleteToken()).toMatchObject({ dpapi: 'failed' })
  expect(fs.readFileSync(sidecar())).toEqual(original)
  expect(deleteAllTokens()).toEqual({ status: 'deleted', failedCount: 0 })
  expect(fs.existsSync(first)).toBe(false)
  expect(fs.existsSync(sidecar())).toBe(false)
})

test('desktop legacy import cannot replace a sidecar created after its selection', () => {
  write(legacy(), { server, token: 'stale-import' })
  expect(setToken('current')).toBe('dpapi')
  write(legacy(), { server, token: 'stale-import' })
  expect(setToken('stale-import', { legacyWindowsMigration: true })).toBe('none')
  expect(getToken().token).toBe('current')
})

test('Windows uninstall also removes exclusively named ciphertext stage files', () => {
  expect(setToken('fixture')).toBe('dpapi')
  const dir = path.dirname(sidecar())
  const interrupted = path.join(dir, '.token.dpapi.json.12345.0123456789abcdeffedcba9876543210.tmp')
  fs.copyFileSync(sidecar(), interrupted)
  const unrelated = path.join(dir, 'keep.tmp')
  fs.writeFileSync(unrelated, 'keep')
  expect(deleteToken()).toMatchObject({ dpapi: 'deleted' })
  expect(fs.existsSync(interrupted)).toBe(false)
  expect(fs.existsSync(unrelated)).toBe(true)
})

test('all-profile uninstall reports an unsafe inventory and leaves redirected files intact', () => {
  const root = path.dirname(getConfigPath())
  const redirected = path.join(home, 'redirected-profiles')
  const fixture = path.join(redirected, 'other', 'token.dpapi.json')
  write(fixture, { sentinel: 'keep' })
  fs.mkdirSync(root, { recursive: true })
  fs.symlinkSync(redirected, path.join(root, 'profiles'), 'junction')
  expect(deleteAllTokens()).toEqual({ status: 'failed', failedCount: 1 })
  expect(read(fixture)).toEqual({ sentinel: 'keep' })
  fs.unlinkSync(fixture)
  fs.rmdirSync(path.dirname(fixture))
  expect(deleteAllTokens()).toEqual({ status: 'failed', failedCount: 1 })
})

// PR #773 fix round 2, item 2: two processes judge the same lock stale; the loser's reopen hits EEXIST.
function staleReopenRace(winnerReleases: boolean): () => void {
  const lock = path.join(path.dirname(sidecar()), 'token.dpapi.lock')
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  fs.writeFileSync(lock, '')
  const old = new Date(Date.now() - 10 * 60_000)
  fs.utimesSync(lock, old, old)
  const open = fs.openSync
  let calls = 0
  const fault = spyOn(fs, 'openSync').mockImplementation(((file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
    if (file === lock) {
      calls++
      if (calls === 2) { fs.writeFileSync(lock, 'winner') } // the other process wins the reopen
      if (calls === 3 && winnerReleases) fs.rmSync(lock)
    }
    return open(file, flags, mode)
  }) as typeof fs.openSync)
  return () => fault.mockRestore()
}

test('stale-lock reopen race: losing the reopen re-evaluates instead of leaking EEXIST', () => {
  write(getConfigPath(), { token: 'legacy' })
  const restore = staleReopenRace(true)
  try {
    expect(setToken('raced')).toBe('dpapi')
    expect(getToken().token).toBe('raced')
  } finally { restore() }
})

test('stale-lock reopen race: a winner that keeps the lock yields the bounded busy error', () => {
  write(getConfigPath(), { token: 'legacy' })
  const restore = staleReopenRace(false)
  let failure: (Error & { code?: string }) | undefined
  try { setToken('raced') } catch (err) { failure = err as Error & { code?: string } } finally { restore() }
  expect(failure?.code).toBe('JERICO_TOKEN_LOCK_BUSY')
})

// PR #773 round 2 A3: lock and sidecar identity is compared as bigint (NTFS ids can exceed 2^53).
test('A3: sidecar and lock stat calls ask for bigint identity', () => {
  const lstat = fs.lstatSync
  const seen: boolean[] = []
  const note = (target: unknown, options: unknown) => {
    // Only calls made by windows-token itself (settings-file.ts has its own, separate stat calls).
    const caller = (new Error().stack?.split(/\r?\n/).slice(1, 8) ?? []).find((frame) => /windows-token\.(ts|js)|settings-file\.(ts|js)/.test(frame)) ?? ''
    if (/windows-token\.(ts|js)/.test(caller) && typeof target === 'string' && /token\.dpapi\.(json|lock)$/.test(target)) seen.push((options as { bigint?: boolean } | undefined)?.bigint === true)
  }
  const a = spyOn(fs, 'lstatSync').mockImplementation(((target: fs.PathLike, options?: fs.StatOptions) => { note(String(target), options); return lstat(target, options as never) }) as never)
  try {
    expect(setToken('bigint')).toBe('dpapi')
    // A Number fstat against the bigint lstat would read as io_error, so a found token proves both are bigint.
    expect(getToken().token).toBe('bigint')
  } finally { a.mockRestore() }
  expect(seen.length).toBeGreaterThan(0)
  expect(seen.every(Boolean)).toBe(true)
})

// A4: a sidecar's profile key matches case-insensitively; entropy always comes from the envelope's own key.
test('A4: a mixed-case legacy key reads under any spelling and rewrites without a mismatch', () => {
  const envelope = {
    v: 1, provider: 'windows-dpapi', scope: 'CurrentUser', profileKey: 'named:LegacyCase',
    ciphertext: fakeProtect(Buffer.from('old-token'), Buffer.from('com.jerico.bridge-agent/windows-token/v1\0named:LegacyCase')).toString('base64'),
  }
  for (const name of ['legacycase', 'LEGACYCASE']) {
    process.env.BRIDGE_PROFILE = name
    write(sidecar(), envelope)
    expect(getToken()).toMatchObject({ status: 'found', token: 'old-token' })
    expect(setToken('rewritten')).toBe('dpapi')
    expect(getToken().token).toBe('rewritten')
    expect(deleteToken()).toMatchObject({ dpapi: 'deleted' })
  }
})

test('A4: unnamed never matches a named profile and a different profile still mismatches', () => {
  process.env.BRIDGE_PROFILE = 'Named'
  write(sidecar(), { v: 1, provider: 'windows-dpapi', scope: 'CurrentUser', profileKey: 'unnamed',
    ciphertext: fakeProtect(Buffer.from('t'), Buffer.from('com.jerico.bridge-agent/windows-token/v1\0unnamed')).toString('base64') })
  expect(inspectSidecar({ name: 'Named', configPath: getConfigPath() })).toMatchObject({ status: 'corrupt', profileMismatch: true })
  write(sidecar(), { v: 1, provider: 'windows-dpapi', scope: 'CurrentUser', profileKey: 'named:other',
    ciphertext: fakeProtect(Buffer.from('t'), Buffer.from('com.jerico.bridge-agent/windows-token/v1\0named:other')).toString('base64') })
  expect(inspectSidecar({ name: 'Named', configPath: getConfigPath() })).toMatchObject({ status: 'corrupt', profileMismatch: true })
})

// A8: lock-loop hardening.
test('A8: a lock path that is not a regular file fails fast with a non-busy error', () => {
  const lock = path.join(path.dirname(sidecar()), 'token.dpapi.lock')
  fs.mkdirSync(lock, { recursive: true })
  const open = fs.openSync
  // Force the EEXIST path so the classification of what occupies the lock path is what is under test.
  const o = spyOn(fs, 'openSync').mockImplementation(((file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
    if (file === lock) throw Object.assign(new Error('exists'), { code: 'EEXIST' })
    return open(file, flags, mode)
  }) as typeof fs.openSync)
  const started = Date.now()
  let failure: (Error & { code?: string }) | undefined
  try { writeSidecar({ name: null, configPath: getConfigPath() }, 'x') } catch (error) { failure = error as Error & { code?: string } } finally { o.mockRestore() }
  expect(failure?.code).toBe('JERICO_TOKEN_LOCK_INVALID')
  expect(Date.now() - started).toBeLessThan(1500)
  fs.rmSync(lock, { recursive: true })
})

test('A8: a lock that keeps vanishing between open and stat still honours the wait deadline', () => {
  const lock = path.join(path.dirname(sidecar()), 'token.dpapi.lock')
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  const open = fs.openSync
  const lstat = fs.lstatSync
  let spins = 0
  const o = spyOn(fs, 'openSync').mockImplementation(((file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
    if (file === lock) {
      if (++spins > 3_000_000) throw new Error('RUNAWAY')
      throw Object.assign(new Error('exists'), { code: 'EEXIST' })
    }
    return open(file, flags, mode)
  }) as typeof fs.openSync)
  const s = spyOn(fs, 'lstatSync').mockImplementation(((target: fs.PathLike, options?: fs.StatOptions) => {
    if (target === lock) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
    return lstat(target, options as never)
  }) as never)
  let failure: (Error & { code?: string }) | undefined
  try { setToken('x') } catch (error) { failure = error as Error & { code?: string } } finally { o.mockRestore(); s.mockRestore() }
  expect(failure?.code).toBe('JERICO_TOKEN_LOCK_BUSY')
})

// PR #773 round 3 item 5: an unusable lock path must reach auth, not be swallowed into the generic 'none'.
test('setToken rethrows JERICO_TOKEN_LOCK_INVALID instead of returning none', () => {
  const lock = path.join(path.dirname(sidecar()), 'token.dpapi.lock')
  fs.mkdirSync(lock, { recursive: true })
  const open = fs.openSync
  const o = spyOn(fs, 'openSync').mockImplementation(((file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
    if (file === lock) throw Object.assign(new Error('exists'), { code: 'EEXIST' })
    return open(file, flags, mode)
  }) as typeof fs.openSync)
  let failure: (Error & { code?: string }) | undefined
  try { setToken('invalid-lock') } catch (error) { failure = error as Error & { code?: string } } finally { o.mockRestore() }
  expect(failure?.code).toBe('JERICO_TOKEN_LOCK_INVALID')
  expect(failure?.message).toContain('not a regular file')
  fs.rmSync(lock, { recursive: true })
})
