/**
 * Desktop token-custody contract tests (SPEC-OPUS 4.4 & 4.5 + CONVERGED-SPEC point 3).
 *
 * Host safety: pure static / formula checks; never invokes the macOS security
 * CLI, `launchctl`, or any daemon binary, and never touches `~/.jerico` or `~/.bridge`.
 * Runtime `isSetupComplete()` tests with the in-process fake live in
 * `packages/daemon/src/__tests__/token-custody-callers.test.ts`.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { describeUninstallScope } from '../src/renderer/src/lib/platform.ts'

const here = path.dirname(fileURLToPath(import.meta.url))

test('desktop setup-check.ts confirms exit 44 after 50/200ms, checks _staging_<account>, and honors JERICO_FORBID_REAL_KEYCHAIN', () => {
  const src = fs.readFileSync(path.join(here, '../src/main/setup-check.ts'), 'utf8')
  assert.match(src, /const ABSENT_CONFIRM_DELAYS_MS = \[50, 200\] as const/)
  assert.match(src, /JERICO_FORBID_REAL_KEYCHAIN/)
  assert.match(src, /readKeychainConfirmed\(`_staging_\$\{account\}`\)/)
  assert.match(src, /process\.env\['NODE_ENV'\] !== 'test'/)
})

test('desktop spawn.ts removes JERICO_TRUSTED_BINS and exports paired Keychain timeout budgets', () => {
  const spawnSrc = fs.readFileSync(path.join(here, '../src/main/utils/spawn.ts'), 'utf8')
  assert.doesNotMatch(spawnSrc, /JERICO_TRUSTED_BINS/)
  assert.match(spawnSrc, /export const AUTH_KEYCHAIN_SECURITY_OPERATION_COUNT = 15/)
  assert.match(spawnSrc, /export const PROBE_KEYCHAIN_SECURITY_OPERATION_COUNT = 10/)
  assert.match(spawnSrc, /export const HEAL_KEYCHAIN_SECURITY_OPERATION_COUNT = 34/)
  assert.match(spawnSrc, /export const UNINSTALL_PER_PROFILE_KEYCHAIN_CALLS = 5/)
  assert.match(spawnSrc, /export const UNINSTALL_KEYCHAIN_SWEEP_BUDGET_MS = 60_000/)
  assert.match(spawnSrc, /export const UNINSTALL_KEYCHAIN_SWEEP_OVERHEAD_CALLS = 4/)
  assert.match(spawnSrc, /args\[0\] === 'uninstall'/)
})

test('desktop ipc-handlers.ts uses fixed messages by exit code and never logs or shows heal/auth stderr', () => {
  const ipcSrc = fs.readFileSync(path.join(here, '../src/main/ipc-handlers.ts'), 'utf8')
  assert.doesNotMatch(ipcSrc, /before the token could be stored/)
  assert.doesNotMatch(ipcSrc, /before the carried-over token could be stored/)
  assert.match(ipcSrc, /The token could not be confirmed in the Keychain\./)
  assert.match(ipcSrc, /healResult\.code === 3[\s\S]*Complete setup first\./)
  assert.match(ipcSrc, /healResult\.code === 75[\s\S]*Unlock the login keychain, choose Always Allow, and try again\. Nothing was changed\./)
  assert.match(ipcSrc, /Could not be verified; the existing copy was kept\./)
  assert.doesNotMatch(ipcSrc, /probeResult\.stderr/)
  assert.doesNotMatch(ipcSrc, /healResult\.stderr/)
})

test('B5: Manage.svelte confirmation text names all profiles on unnamed macOS only, while named profiles and Windows keep accurate text', () => {
  const manageSrc = fs.readFileSync(path.join(here, '../src/renderer/src/routes/Manage.svelte'), 'utf8')
  const preloadSrc = fs.readFileSync(path.join(here, '../src/preload/index.ts'), 'utf8')
  const ipcSrc = fs.readFileSync(path.join(here, '../src/main/ipc-handlers.ts'), 'utf8')

  assert.match(preloadSrc, /profile:\s*process\.env\['BRIDGE_PROFILE'\]\s*\|\|\s*null/)
  assert.match(ipcSrc, /profile:\s*process\.env\['BRIDGE_PROFILE'\]\s*\|\|\s*null/)
  assert.match(manageSrc, /describeUninstallScope/)
  assert.doesNotMatch(manageSrc, /<li>\{isWindows \? 'the stored token' : 'the Keychain token'\}<\/li>/)

  const macUnnamed = describeUninstallScope('darwin', null)
  assert.equal(macUnnamed.removesAllProfileTokens, true)
  assert.match(macUnnamed.summaryText, /every profile's Keychain token/)
  assert.match(macUnnamed.tokenBullet, /Keychain tokens for all profiles/)
  assert.match(macUnnamed.doneTokenPhrase, /every profile's Keychain token/)

  const macNamed = describeUninstallScope('darwin', 'dev')
  assert.equal(macNamed.removesAllProfileTokens, false)
  assert.match(macNamed.summaryText, /for this profile/)
  assert.doesNotMatch(macNamed.summaryText, /every profile|all profiles/)
  assert.equal(macNamed.tokenBullet, 'the Keychain token for this profile')

  const winUnnamed = describeUninstallScope('win32', null)
  assert.equal(winUnnamed.removesAllProfileTokens, false)
  assert.match(winUnnamed.summaryText, /for this profile/)
  assert.equal(winUnnamed.tokenBullet, 'the stored token')

  const winNamed = describeUninstallScope('win32', 'dev')
  assert.equal(winNamed.removesAllProfileTokens, false)
  assert.equal(winNamed.tokenBullet, 'the stored token')

  const linuxUnnamed = describeUninstallScope('linux', null)
  assert.equal(linuxUnnamed.removesAllProfileTokens, false)
  assert.doesNotMatch(linuxUnnamed.tokenBullet, /Keychain|all profiles/)
})
