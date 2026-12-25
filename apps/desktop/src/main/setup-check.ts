import * as fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { inspectSidecar } from '@jerico/shared/windows-token'
import { getConfigPath, getKeychainAccount, getLegacyConfigPath, getProfileName, isLoginServiceRegistered } from './utils/profile.js'

const KEYCHAIN_SERVICE = 'com.jerico.bridge-agent'
const ABSENT_CONFIRM_DELAYS_MS = [50, 200] as const

interface JericoSettings {
  server?: string
  token?: string
  [key: string]: unknown
}

type KeychainReadState =
  | { state: 'present' }
  | { state: 'absent' }
  | { state: 'unknown'; status: number | undefined; reason: string }

export type SetupCheckSecurityExecFn = (args: string[]) => { stdout: string; exitCode: number | null; reason?: string }

let testSecurityExec: SetupCheckSecurityExecFn | null = null
let testSleep: ((ms: number) => void) | null = null
let testPlatform: NodeJS.Platform | null = null

export function setSetupCheckSecurityExecForTest(fn: SetupCheckSecurityExecFn | null): void {
  if (process.env['NODE_ENV'] !== 'test') {
    throw new Error('setSetupCheckSecurityExecForTest is only allowed when NODE_ENV === "test"')
  }
  testSecurityExec = fn
}

export function setSetupCheckSleepForTest(fn: ((ms: number) => void) | null): void {
  if (process.env['NODE_ENV'] !== 'test') {
    throw new Error('setSetupCheckSleepForTest is only allowed when NODE_ENV === "test"')
  }
  testSleep = fn
}

export function setSetupCheckPlatformForTest(platform: NodeJS.Platform | null): void {
  if (process.env['NODE_ENV'] !== 'test') {
    throw new Error('setSetupCheckPlatformForTest is only allowed when NODE_ENV === "test"')
  }
  testPlatform = platform
}

function effectivePlatform(): NodeJS.Platform {
  return process.env['NODE_ENV'] === 'test' && testPlatform !== null
    ? testPlatform
    : process.platform
}

function sleepMs(ms: number): void {
  if (ms <= 0) return
  if (process.env['NODE_ENV'] === 'test' && testSleep) {
    testSleep(ms)
    return
  }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function readKeychainRaw(account: string): KeychainReadState {
  const args = ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account, '-w']
  if (process.env['NODE_ENV'] === 'test' && testSecurityExec) {
    const res = testSecurityExec(args)
    if (res.exitCode === 0 && res.stdout.trim().length > 0) return { state: 'present' }
    if (res.exitCode === 44) return { state: 'absent' }
    return { state: 'unknown', status: res.exitCode ?? undefined, reason: res.reason ?? `exit ${String(res.exitCode)}` }
  }
  if (process.env['JERICO_FORBID_REAL_KEYCHAIN'] === '1') {
    return { state: 'unknown', status: undefined, reason: 'real keychain forbidden by JERICO_FORBID_REAL_KEYCHAIN' }
  }
  try {
    const result = execFileSync('/usr/bin/security', args, {
      timeout: 5000,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    if (result.trim().length > 0) return { state: 'present' }
    return { state: 'unknown', status: 0, reason: 'empty keychain output' }
  } catch (err) {
    const status = (err as { status?: number | null }).status ?? undefined
    if (status === 44) return { state: 'absent' }
    const reason = err instanceof Error ? err.message : String(err)
    return { state: 'unknown', status, reason }
  }
}

function readKeychainConfirmed(account: string): KeychainReadState {
  let result = readKeychainRaw(account)
  for (const delayMs of ABSENT_CONFIRM_DELAYS_MS) {
    if (result.state !== 'absent') return result
    sleepMs(delayMs)
    result = readKeychainRaw(account)
  }
  return result
}

function hasAuthToken(settings: JericoSettings, settingsPath: string): boolean {
  const platform = effectivePlatform()
  if (platform === 'win32') {
    const sidecar = inspectSidecar({ configPath: settingsPath, name: getProfileName() })
    return sidecar.status === 'found' || (sidecar.status === 'missing' && typeof settings.token === 'string' && !!settings.token)
  }
  if (platform === 'darwin') {
    // Keychain is the source of truth on macOS. A single exit 44 is confirmed
    // after 50 ms and 200 ms; when absent, also check leftover `_staging_<account>`
    // before deciding there is no token (SPEC-OPUS 4.5 + CONVERGED-SPEC 3).
    const account = getKeychainAccount()
    const primary = readKeychainConfirmed(account)
    if (primary.state === 'present') return true
    if (primary.state === 'unknown') {
      console.warn('[jerico-desktop] keychain token read failed unexpectedly, using file fallback', {
        status: primary.status,
        reason: primary.reason,
      })
      return !!settings['token']
    }
    // Primary confirmed absent (three 44s): check file fallback, then leftover staging.
    if (settings['token']) return true
    const staging = readKeychainConfirmed(`_staging_${account}`)
    if (staging.state === 'present') return true
    if (staging.state === 'unknown') {
      console.warn('[jerico-desktop] keychain staging token read failed unexpectedly', {
        status: staging.status,
        reason: staging.reason,
      })
    }
    return false
  }
  // Linux / others: token lives in the file
  return !!settings['token']
}

export function isSetupComplete(): boolean {
  const settingsPath = getConfigPath()
  let endpointSettingsPath = settingsPath
  if (!fs.existsSync(settingsPath)) {
    // The unnamed daemon can already have migrated its token while it still
    // reads the server endpoint from the pre-profile config.
    if (effectivePlatform() !== 'win32' || getProfileName() !== null ||
        inspectSidecar({ configPath: settingsPath, name: null }).status !== 'found') return false
    endpointSettingsPath = getLegacyConfigPath()
  }

  let settings: JericoSettings
  try {
    settings = JSON.parse(fs.readFileSync(endpointSettingsPath, 'utf-8')) as JericoSettings
  } catch {
    return false
  }

  // Truthiness accepted `server: 42` and `server: {}` as configured. The gate's
  // job is to decide whether this machine is actually set up, and a number is
  // not a server URL — this is the check being wrong, not merely lenient.
  const server = settings['server']
  if (typeof server !== 'string' || server.trim() === '') return false
  if (!hasAuthToken(settings, settingsPath)) return false

  // The plist FILE, not the loaded registration. This question is "has this machine
  // been through setup", and it has: the file is ours and the token is there.
  //
  // It therefore returns true on a machine with a foreign launchd registration
  // (#577), where the file is correct and launchd is nonetheless holding a
  // different install's program under the same label — so such a machine skips the
  // wizard and goes to the tray. That is the intended route: the wizard cannot
  // repair a registration (launchd does not re-read the plist file of a
  // bootstrapped label), and the tray can — it surfaces the daemon's
  // `foreign_registration_running` verdict as the popover's foreignregistration
  // phase with a "Re-register login service" action. See permission-gate.ts's
  // checkLaunchAgent() for the same deliberate limit.
  return isLoginServiceRegistered()
}
