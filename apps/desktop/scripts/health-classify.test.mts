import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyHealth } from '../src/main/utils/health-classify.ts'

const alarming = {
  status: 'auth_failed', connected: false, authFailed: true,
  activePanels: 3, reconnectAttempts: 7, protectedFoldersReadable: false,
}

test('our own daemon is believed', () => {
  const r = classifyHealth({ ...alarming, profile: 'smoke' }, 'smoke', 503)
  assert.equal(r.foreign, undefined)
  assert.equal(r.authFailed, true)
  assert.equal(r.activePanels, 3)
  assert.equal(r.state, 'yellow')
})

test('Documents readability prefers the truthful field and accepts the legacy alias', () => {
  const current = classifyHealth({ connected: true, documentsFolderReadable: false, protectedFoldersReadable: true }, null, 200)
  assert.equal(current.documentsFolderReadable, false)

  const legacy = classifyHealth({ connected: true, protectedFoldersReadable: true }, null, 200)
  assert.equal(legacy.documentsFolderReadable, true)
})

// The bug this exists for: two profiles shared port 3102, so the app read
// another daemon's health and threw a working setup back to sign-in.
test("another profile's daemon is refused, and none of its state leaks", () => {
  const r = classifyHealth({ ...alarming, profile: 'dev' }, 'smoke', 503)
  assert.equal(r.foreign, true)
  assert.equal(r.authFailed, false, "must not inherit the stranger's auth_failed")
  assert.equal(r.activePanels, 0, "must not inherit the stranger's panels")
  assert.equal(r.reconnectAttempts, 0)
  assert.equal(r.state, 'red', 'an answer we cannot use is the same as no answer')
})

test('prod (unnamed) and a named profile are not the same daemon', () => {
  assert.equal(classifyHealth({ profile: null }, 'dev', 200).foreign, true)
  assert.equal(classifyHealth({ profile: 'dev' }, null, 200).foreign, true)
  assert.equal(classifyHealth({ profile: null }, null, 200).foreign, undefined)
})

// A version skew must never lock someone out of their own daemon.
test('a daemon too old to report a profile is trusted, as before', () => {
  const r = classifyHealth({ ...alarming }, 'smoke', 503)
  assert.equal(r.foreign, undefined)
  assert.equal(r.authFailed, true)
})

test('green needs both 200 and connected', () => {
  assert.equal(classifyHealth({ profile: null, connected: true }, null, 200).state, 'green')
  assert.equal(classifyHealth({ profile: null, connected: true }, null, 503).state, 'yellow')
  assert.equal(classifyHealth({ profile: null, connected: false }, null, 200).state, 'yellow')
})

// Guarding the 64KB body cap's shape, since the reader that enforces it lives
// in health.ts (which needs Electron's module resolution) and cannot be
// imported here — this at least pins the contract classifyHealth relies on.
test('a body we refused to read is the same as no answer', () => {
  const r = classifyHealth({}, null, 0)
  assert.equal(r.activePanels, 0)
  assert.equal(r.authFailed, false)
})

test('background readiness is sanitized and foreign profiles remain hidden', () => {
  const row = { agent: 'claude', windows: [], backgroundAuth: { state: 'authorized', lastSampleAgeMs: 1234, token: 'synthetic-secret' } }
  const ours = classifyHealth({ profile: 'dev', connected: true, usage: [row] }, 'dev', 200)
  assert.deepEqual(ours.usage?.[0]?.backgroundAuth, { state: 'authorized', lastSampleAgeMs: 1234 })
  assert.equal(JSON.stringify(ours).includes('synthetic-secret'), false)
  const foreign = classifyHealth({ profile: 'dev', usage: [row] }, 'other', 200)
  assert.equal(foreign.usage, null)
})

// Windows profile names are case-insensitive (NTFS): `ZZR1` and `zzr1` are one profile.
function withPlatform<T>(platform: NodeJS.Platform, run: () => T): T {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: platform })
  try { return run() } finally { Object.defineProperty(process, 'platform', real) }
}

test('win32: a differently-cased spelling of our own profile is not foreign', () => {
  const r = withPlatform('win32', () => classifyHealth({ connected: true, profile: 'ZZR1' }, 'zzr1', 200))
  assert.equal(r.foreign, undefined)
  assert.equal(r.state, 'green')
  assert.equal(withPlatform('win32', () => classifyHealth({ connected: true, profile: 'dev' }, 'zzr1', 200)).foreign, true)
})

test('non-win32: profile names stay case-sensitive', () => {
  assert.equal(withPlatform('darwin', () => classifyHealth({ connected: true, profile: 'ZZR1' }, 'zzr1', 200)).foreign, true)
  assert.equal(withPlatform('linux', () => classifyHealth({ connected: true, profile: 'ZZR1' }, 'zzr1', 200)).foreign, true)
})
