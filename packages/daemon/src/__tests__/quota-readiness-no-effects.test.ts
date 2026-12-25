import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { quotaReadiness } from '../usage/readiness.js'
import { disableBackgroundAuth } from '../usage/background-auth.js'
import { __test_refreshOne, __test_setFetchOverride } from '../usage/refresher.js'
test('viewing a cached sample never invokes provider fetch or Keychain', async () => {
  const originalHome = process.env.HOME, originalBin = process.env.JERICO_TEST_SECURITY_BIN, originalPlatform = process.env.JERICO_TEST_KEYCHAIN_PLATFORM, originalFetch = globalThis.fetch
  const home = mkdtempSync(join(tmpdir(), 'readiness-fixture-')), counter = join(home, 'security-called'), stub = join(home, 'security')
  process.env.HOME = home; process.env.JERICO_TEST_SECURITY_BIN = stub; process.env.JERICO_TEST_KEYCHAIN_PLATFORM = 'darwin'
  writeFileSync(join(home, '.claude.json'), '{}'); writeFileSync(stub, `#!/bin/sh\nprintf x > '${counter}'\n`, { mode: 0o700 })
  let fetches = 0
  globalThis.fetch = async () => { fetches++; throw new Error('unexpected fetch') }
  __test_setFetchOverride(async () => ({ ok: true, snapshot: { agent: 'claude', windows: [], admission: { complete: true, windows: [] }, cost: null, identity: { plan: null, loginMethod: null, accountId: null }, fetchedAt: Date.now(), source: 'fixture', credentialSource: 'keychain' } }))
  try {
    disableBackgroundAuth(); await __test_refreshOne('claude', { allowInteractive: true })
    expect(quotaReadiness()).toEqual({ authorization: 'not_authorized', sampleAgeMs: null, sampleAvailable: true })
    expect(fetches).toBe(0); expect(existsSync(counter)).toBe(false)
  } finally {
    __test_setFetchOverride(null); disableBackgroundAuth(); globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries({ HOME: originalHome, JERICO_TEST_SECURITY_BIN: originalBin, JERICO_TEST_KEYCHAIN_PLATFORM: originalPlatform })) if (value === undefined) delete process.env[key]; else process.env[key] = value
  }
})
