/**
 * Platform-specific token storage for the bridge-agent daemon.
 *
 * On macOS (darwin), the auth token is stored in the login Keychain via
 * `keychain-cli.ts` (update-in-place `-U`, no `-T`).
 * Windows uses a per-profile CurrentUser DPAPI sidecar.
 * Linux keeps the token in settings.json (mode 0o600).
 *
 * macOS custody invariants (CONVERGED-SPEC + SPEC-OPUS):
 * - Updates happen in place (`-U`, no `-T`); the primary entry is never
 *   deleted by `auth` or `heal-keychain`.
 * - Reads never write: `getToken()` and `hasToken()` are pure reads.
 * - Three read states (`present`, `absent`, `unknown`); `unknown` never
 *   authorises overwriting a token or writing a sticky auth_failed flag.
 * - A single exit 44 is confirmed after ~50 ms and ~200 ms before treating
 *   an entry as `absent`.
 * - State (read-back), not exit code, decides write success.
 */

import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  getActiveProfile,
  getAllProfileNames,
  getAuthFailedFlagPath,
  getConfigPath,
  getKeychainAccount,
  getLegacyConfigPath,
} from './profile.js'
import {
  ABSENT_CONFIRM_DELAYS_MS,
  SWEEP_BUDGET_MS,
  SWEEP_MAX_DELETIONS,
  deleteEntry,
  execCreateEntry,
  execCreateEntryAsync,
  execDeleteAnyEntry,
  execDeleteAnyEntryAsync,
  execDeleteEntry,
  execDeleteEntryAsync,
  execFindAnyEntry,
  execFindAnyEntryAsync,
  execUpdateEntry,
  execUpdateEntryAsync,
  readEntry,
  readEntryRaw,
  readEntryRawAsync,
  sleepMs,
  sleepMsAsync,
  updateEntry,
  type KeychainExecResult,
  type KeychainRead,
} from './keychain-cli.js'
import {
  readSidecar,
  writeSidecar,
  deleteSidecar,
  TOKEN_LOCK_BUSY,
  TOKEN_LOCK_INVALID,
  TOKEN_PROFILE_MISMATCH,
  type SidecarRead,
  type WindowsTokenProfile,
} from '@jerico/shared/windows-token'
import {
  readSettingsFile,
  writeSettingsFile,
  stripSettingsToken,
  type StripResult,
} from '@jerico/shared/settings-file'

const UNKNOWN_READ_RETRY_DELAYS_MS = [500, 1_000, 1_500] as const
const UPDATE_RETRY_DELAYS_MS = [50, 200] as const

export interface TokenResult {
  found: boolean
  token: string | null
  source: 'keychain' | 'dpapi' | 'file' | 'staging' | 'none'
  status?: SidecarRead['status']
}

export type TokenStorage = 'keychain' | 'dpapi' | 'file' | 'none'

export type SetTokenFailureReason = 'not_stored' | 'unconfirmed' | 'store_unavailable' | 'empty_token'

export type SetTokenResult =
  | { storage: 'keychain' | 'dpapi' | 'file' }
  | { storage: 'none'; reason: SetTokenFailureReason }

export type HealTokenResult =
  | { status: 'healed'; token: string; wrote: boolean }
  | { status: 'missing' }
  | { status: 'unavailable' }
  | { status: 'failed' }

export interface TempResidueResult {
  status: 'removed' | 'absent' | 'failed'
  removedCount: number
  failedCount: number
}

export interface RemainingStoreCount {
  store: 'keychain' | 'settings' | 'legacy' | 'inventory'
  count: number
}

export interface DeleteTokenResult {
  file: StripResult
  legacyFile?: StripResult
  tempResidue?: TempResidueResult
  keychain: 'deleted' | 'failed' | 'not_applicable'
  dpapi?: 'deleted' | 'failed'
  remainingStores?: RemainingStoreCount[]
}

export interface DeleteAllTokensResult {
  status: 'deleted' | 'failed' | 'not_applicable'
  failedCount: number
  remainingStores?: RemainingStoreCount[]
}

// ── test seams (NODE_ENV === 'test' only, never via env in release) ─────────

let testPlatform: NodeJS.Platform | null = null
let testNow: (() => number) | null = null

export function setPlatformForTest(platform: NodeJS.Platform | null): void {
  if (process.env['NODE_ENV'] !== 'test') {
    throw new Error('setPlatformForTest is only allowed when NODE_ENV === "test"')
  }
  testPlatform = platform
}

export function setTokenStoreNowForTest(fn: (() => number) | null): void {
  if (process.env['NODE_ENV'] !== 'test') {
    throw new Error('setTokenStoreNowForTest is only allowed when NODE_ENV === "test"')
  }
  testNow = fn
}

function effectivePlatform(): NodeJS.Platform {
  return process.env['NODE_ENV'] === 'test' && testPlatform !== null
    ? testPlatform
    : process.platform
}

function nowMs(): number {
  return process.env['NODE_ENV'] === 'test' && testNow !== null
    ? testNow()
    : Date.now()
}

export function getTokenStorePlatform(): NodeJS.Platform {
  return effectivePlatform()
}

function isDarwin(): boolean {
  return effectivePlatform() === 'darwin'
}

/** Set by the desktop before spawning `bridge-agent auth`. In this mode the
 *  file fallback is NOT allowed: a Keychain failure must surface as a failure. */
function keychainRequired(): boolean {
  return process.env['BRIDGE_REQUIRE_KEYCHAIN'] === '1'
}

/**
 * The disposable scheduled-duty harness deliberately has no macOS Keychain.
 * Its nonce HOME is deleted at teardown, so its token may live only in that
 * 0600 settings file.  Requiring both markers keeps this unavailable to every
 * normal CLI, desktop, launchd, dev, and production invocation.
 * `BRIDGE_REQUIRE_KEYCHAIN=1` always overrides this (SPEC-OPUS 4.2 / D-SOL 2).
 */
function useIsolatedHarnessFileStore(): boolean {
  if (keychainRequired()) return false
  return process.env['JERICO_ISOLATED_HARNESS'] === '1'
    && process.env['JERICO_HARNESS_FILE_TOKEN_STORE'] === '1'
}

// ── structured logging ──────────────────────────────────────────────────────

function logEvent(event: string, extra?: Record<string, unknown>): void {
  const profile = process.env['BRIDGE_PROFILE'] || 'default'
  const level =
    event.includes('_failed') || event.includes('critic') || event.includes('verify_failed')
      ? 'error'
      : event.includes('missing') || event.includes('locked') || event.includes('unavailable')
        ? 'warn'
        : 'info'
  console.log(
    JSON.stringify({
      ts: Date.now(),
      level,
      event: `token_store.${event}`,
      profile,
      ...extra,
    }),
  )
}

function reportFileCleanupFailure(operation: string, cleanup: { status: string; code?: string; cleanupCode?: string }): void {
  if (cleanup.status !== 'failed') return
  logEvent('file.cleanup_failed', {
    operation,
    ...(cleanup.code ? { code: cleanup.code } : {}),
    ...(cleanup.cleanupCode ? { cleanupCode: cleanup.cleanupCode } : {}),
  })
}

// ── auth-failed flag helper ─────────────────────────────────────────────────

/** True only for empty legacy start flags or explicit `{"reason":"token_missing"}` flags.
 * Server rejections write JSON with another reason (`token_invalid_or_expired`),
 * so real rejections are never cleared by start or heal-keychain. */
export function isTokenMissingOrEmptyAuthFlag(flagPath = getAuthFailedFlagPath()): boolean {
  try {
    const raw = fs.readFileSync(flagPath, 'utf8').trim()
    if (raw === '') return true
    const parsed: unknown = JSON.parse(raw)
    return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      && (parsed as Record<string, unknown>)['reason'] === 'token_missing'
  } catch {
    return false
  }
}

export function clearTokenMissingAuthFailedFlag(flagPath = getAuthFailedFlagPath()): boolean {
  if (!isTokenMissingOrEmptyAuthFlag(flagPath)) return false
  try {
    fs.unlinkSync(flagPath)
    return true
  } catch {
    return false
  }
}

// ── file helpers ────────────────────────────────────────────────────────────

export type FileTokenRead =
  | { state: 'present'; token: string; path: string }
  | { state: 'absent' }
  | { state: 'unreadable' }

function readTokenFromSingleFile(filePath: string, logLegacy: boolean): FileTokenRead {
  try {
    const st = fs.statSync(filePath)
    if (!st.isFile()) return { state: 'unreadable' }
    const raw = fs.readFileSync(filePath, 'utf-8')
    const obj: unknown = JSON.parse(raw)
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return { state: 'unreadable' }
    }
    const token = (obj as Record<string, unknown>)['token']
    if (typeof token === 'string' && token) {
      if (logLegacy) logEvent('legacy_token_read', { path: filePath })
      return { state: 'present', token, path: filePath }
    }
    return { state: 'absent' }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'absent' }
    return { state: 'unreadable' }
  }
}

function readTokenFromFileDetailed(): FileTokenRead {
  const configPath = getConfigPath()
  const primary = readTokenFromSingleFile(configPath, false)
  if (primary.state !== 'absent') return primary

  // Prod-only legacy fallback to ~/.bridge/config.json.
  if (!process.env['BRIDGE_PROFILE']) {
    const legacyPath = getLegacyConfigPath()
    return readTokenFromSingleFile(legacyPath, true)
  }
  return { state: 'absent' }
}

/** Soft-read helper used by Windows and Linux paths (base behaviour: follows
 * symlinks and falls through to the legacy file when settings cannot be parsed). */
function readTokenFromFile(): string | null {
  const configPath = getConfigPath()
  try {
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, 'utf-8')
      const obj: unknown = JSON.parse(raw)
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        const token = (obj as Record<string, unknown>)['token']
        if (typeof token === 'string' && token) return token
      }
    }
  } catch { /* pure probe preserves historic soft-read behavior */ }

  // Prod-only legacy fallback to ~/.bridge/config.json so users whose token
  // lives only in the legacy file are not wrongly seen as unauthenticated.
  if (!process.env['BRIDGE_PROFILE']) {
    const legacyPath = getLegacyConfigPath()
    try {
      if (!fs.existsSync(legacyPath)) return null
      const raw = fs.readFileSync(legacyPath, 'utf-8')
      const obj: unknown = JSON.parse(raw)
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        const token = (obj as Record<string, unknown>)['token']
        if (typeof token === 'string' && token) {
          logEvent('legacy_token_read', { path: legacyPath })
          return token
        }
      }
    } catch { /* pure probe preserves historic soft-read behavior */ }
  }

  return null
}

function stripTokenAtPath(filePath: string): StripResult {
  const result = stripSettingsToken(filePath)
  if (result.status === 'removed') logEvent('file.token_stripped')
  else if (result.status === 'failed') logEvent('file.strip_failed', { code: result.code, cleanupCode: result.cleanupCode })
  return result
}

function stripTokenAtPathIfEqual(filePath: string, expectedToken: string): StripResult {
  const current = readTokenFromSingleFile(filePath, false)
  if (current.state === 'absent') return { status: 'absent' }
  if (current.state === 'unreadable') return { status: 'failed', code: 'UNREADABLE' }
  if (current.token !== expectedToken) return { status: 'absent' }
  return stripTokenAtPath(filePath)
}

function writeTokenToFile(token: string): void {
  const configPath = getConfigPath()
  let existing: Record<string, unknown> = {}
  try { existing = readSettingsFile(configPath) } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
  }
  existing['token'] = token
  writeSettingsFile(configPath, existing)
}

/** Remove `.settings.json.<pid>.<hex>.tmp` (or legacy `.config.json.*.tmp`) residue
 * left by an interrupted atomic settings write (SPEC-OPUS 3.4 step 2 / path 17). */
export function removeSettingsTempResidue(settingsFilePath: string): TempResidueResult {
  const dir = path.dirname(settingsFilePath)
  const base = path.basename(settingsFilePath)
  const prefix = `.${base}.`
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'absent', removedCount: 0, failedCount: 0 }
    }
    logEvent('file.temp_residue_scan_failed', { code: (err as NodeJS.ErrnoException).code ?? 'UNKNOWN' })
    return { status: 'failed', removedCount: 0, failedCount: 1 }
  }

  let removedCount = 0
  let failedCount = 0
  for (const entry of entries) {
    if (!entry.name.startsWith(prefix) || !entry.name.endsWith('.tmp')) continue
    const full = path.join(dir, entry.name)
    try {
      const st = fs.lstatSync(full)
      if (!st.isFile() || st.isSymbolicLink()) {
        failedCount++
        continue
      }
      fs.unlinkSync(full)
      removedCount++
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      failedCount++
    }
  }
  if (failedCount > 0) {
    logEvent('file.temp_residue_cleanup_failed', { removedCount, failedCount })
    return { status: 'failed', removedCount, failedCount }
  }
  if (removedCount > 0) {
    logEvent('file.temp_residue_removed', { removedCount })
    return { status: 'removed', removedCount, failedCount: 0 }
  }
  return { status: 'absent', removedCount: 0, failedCount: 0 }
}

// ── Windows DPAPI helpers (unchanged) ───────────────────────────────────────

function windowsTokenProfile(name = getActiveProfile()): WindowsTokenProfile {
  return { name, configPath: getConfigPath(name) }
}

function stripWindowsPlaintext(file: string, verifiedToken?: string): ReturnType<typeof stripSettingsToken> {
  if (verifiedToken !== undefined) {
    try {
      const staleToken = readSettingsFile(file)['token']
      if (typeof staleToken === 'string' && staleToken !== verifiedToken) logEvent('dpapi.stale_plaintext')
    } catch { /* stripSettingsToken handles read errors below */ }
  }
  const cleanup = stripSettingsToken(file)
  reportFileCleanupFailure('dpapi.strip', cleanup)
  return cleanup
}

function stripWindowsTokenFiles(profile: WindowsTokenProfile, verifiedToken: string): void {
  stripWindowsPlaintext(profile.configPath, verifiedToken)
  if (profile.name === null) stripWindowsPlaintext(getLegacyConfigPath(), verifiedToken)
}

function windowsTokenResult(profile: WindowsTokenProfile, read: SidecarRead): TokenResult {
  if (read.status === 'found') {
    stripWindowsTokenFiles(profile, read.token)
    return { status: 'found', found: true, token: read.token, source: 'dpapi' }
  }
  return { status: read.status, found: false, token: null, source: 'none' }
}

function getWindowsToken(): TokenResult {
  const profile = windowsTokenProfile()
  const sidecar = readSidecar(profile)
  if (sidecar.status !== 'missing') return windowsTokenResult(profile, sidecar)

  if (!readTokenFromFile()) return windowsTokenResult(profile, sidecar)
  try {
    const migrated = writeSidecar(profile, readTokenFromFile)
    if (migrated) {
      logEvent('dpapi.migrated')
      return windowsTokenResult(profile, { status: 'found', token: migrated })
    }
  } catch {
    logEvent('dpapi.migration_failed')
  }
  // A concurrent writer may have won the lock. Only a still-absent sidecar
  // allows use of the legacy credential.
  const current = readSidecar(profile)
  if (current.status !== 'missing') return windowsTokenResult(profile, current)
  const plaintext = readTokenFromFile()
  return plaintext
    ? { status: 'found', found: true, token: plaintext, source: 'file' }
    : windowsTokenResult(profile, current)
}

function deleteWindowsToken(profile: WindowsTokenProfile, allProfiles = false): {
  file: ReturnType<typeof stripSettingsToken>
  dpapi: 'deleted' | 'failed'
} {
  let file: ReturnType<typeof stripSettingsToken> = { status: 'absent' }
  try {
    const deleted = deleteSidecar(profile, () => {
      file = stripWindowsPlaintext(profile.configPath)
      const legacy = profile.name === null ? stripWindowsPlaintext(getLegacyConfigPath()) : undefined
      return file.status !== 'failed' && legacy?.status !== 'failed'
    }, allProfiles)
    return { file, dpapi: deleted ? 'deleted' : 'failed' }
  } catch {
    return { file, dpapi: 'failed' }
  }
}

// ── macOS custody generator state machine (SPEC-OPUS 3.1–3.4 + 6.2.2) ──────

export type CustodyOp =
  | { op: 'kc_find'; account: string }
  | { op: 'kc_add'; account: string; token: string }
  | { op: 'kc_add_u'; account: string; token: string }
  | { op: 'kc_del'; account: string }
  | { op: 'kc_del_any' }
  | { op: 'kc_find_any' }
  | { op: 'sleep'; ms: number }
  | { op: 'file_read' }
  | { op: 'file_write'; token: string }
  | { op: 'file_strip'; path: string }
  | { op: 'file_strip_if'; path: string; expected: string }
  | { op: 'file_clean_tmp'; path: string }
  | { op: 'clear_token_missing_flag' }

function execCustodyOp(step: CustodyOp): unknown {
  switch (step.op) {
    case 'kc_find':
      return readEntryRaw(step.account)
    case 'kc_add':
      return execCreateEntry(step.account, step.token)
    case 'kc_add_u':
      return execUpdateEntry(step.account, step.token)
    case 'kc_del': {
      const res = execDeleteEntry(step.account)
      if (res.exitCode === 0 || res.exitCode === 44) {
        logEvent('keychain.deleted')
        return 'gone'
      }
      logEvent('keychain.delete_failed', { exitCode: res.exitCode })
      return 'failed'
    }
    case 'kc_del_any':
      return execDeleteAnyEntry()
    case 'kc_find_any':
      return execFindAnyEntry()
    case 'sleep':
      sleepMs(step.ms)
      return undefined
    case 'file_read':
      return readTokenFromFileDetailed()
    case 'file_write':
      try {
        writeTokenToFile(step.token)
        return 'ok'
      } catch (err) {
        logEvent('file.write_failed', { code: (err as NodeJS.ErrnoException).code ?? 'UNKNOWN' })
        return 'failed'
      }
    case 'file_strip':
      return stripTokenAtPath(step.path)
    case 'file_strip_if':
      return stripTokenAtPathIfEqual(step.path, step.expected)
    case 'file_clean_tmp':
      return removeSettingsTempResidue(step.path)
    case 'clear_token_missing_flag':
      return clearTokenMissingAuthFailedFlag()
  }
}

function runCustody<T>(gen: Generator<CustodyOp, T, unknown>): T {
  let step = gen.next()
  while (!step.done) {
    step = gen.next(execCustodyOp(step.value))
  }
  return step.value
}

async function execCustodyOpAsync(step: CustodyOp): Promise<unknown> {
  switch (step.op) {
    case 'kc_find':
      return readEntryRawAsync(step.account)
    case 'kc_add':
      return execCreateEntryAsync(step.account, step.token)
    case 'kc_add_u':
      return execUpdateEntryAsync(step.account, step.token)
    case 'kc_del': {
      const res = await execDeleteEntryAsync(step.account)
      if (res.exitCode === 0 || res.exitCode === 44) {
        logEvent('keychain.deleted')
        return 'gone'
      }
      logEvent('keychain.delete_failed', { exitCode: res.exitCode })
      return 'failed'
    }
    case 'kc_del_any':
      return execDeleteAnyEntryAsync()
    case 'kc_find_any':
      return execFindAnyEntryAsync()
    case 'sleep':
      await sleepMsAsync(step.ms)
      return undefined
    default:
      return execCustodyOp(step)
  }
}

export async function runCustodyAsync<T>(gen: Generator<CustodyOp, T, unknown>): Promise<T> {
  let step = gen.next()
  while (!step.done) {
    step = gen.next(await execCustodyOpAsync(step.value))
  }
  return step.value
}

/** Read an account entry, confirming exit 44 after ~50 ms and ~200 ms. */
function* readEntryConfirmedGen(account: string): Generator<CustodyOp, KeychainRead, unknown> {
  let result = (yield { op: 'kc_find', account }) as KeychainRead
  for (const delayMs of ABSENT_CONFIRM_DELAYS_MS) {
    if (result.state !== 'absent') return result
    yield { op: 'sleep', ms: delayMs }
    result = (yield { op: 'kc_find', account }) as KeychainRead
  }
  return result
}

/** Read primary with bounded retries on `unknown` (500 ms, 1 s, 1.5 s). */
function* readPrimaryWithUnknownRetriesGen(account: string): Generator<CustodyOp, KeychainRead, unknown> {
  let result = yield* readEntryConfirmedGen(account)
  for (const delayMs of UNKNOWN_READ_RETRY_DELAYS_MS) {
    if (result.state !== 'unknown') return result
    yield { op: 'sleep', ms: delayMs }
    result = yield* readEntryConfirmedGen(account)
  }
  return result
}

/** Pure read-only macOS token lookup (SPEC-OPUS 3.1). Exported for two-process
 * enumeration tests driving the real production state machine. */
export function* getDarwinTokenGen(account: string): Generator<CustodyOp, TokenResult, unknown> {
  const p = yield* readPrimaryWithUnknownRetriesGen(account)
  if (p.state === 'present') {
    logEvent('keychain.read_ok')
    return { found: true, token: p.token, source: 'keychain', status: 'found' }
  }

  if (p.state === 'unknown') {
    logEvent('keychain.read_failed', { exitCode: p.exitCode })
    const f = (yield { op: 'file_read' }) as FileTokenRead
    if (f.state === 'present') {
      return { found: true, token: f.token, source: 'file', status: 'found' }
    }
    // Do not consult _staging_ when P is unknown: staging may be older than P.
    return { found: false, token: null, source: 'none', status: 'unavailable' }
  }

  // P is confirmed absent (three 44s).
  logEvent('keychain.missing')
  const f = (yield { op: 'file_read' }) as FileTokenRead
  if (f.state === 'present') {
    return { found: true, token: f.token, source: 'file', status: 'found' }
  }
  if (f.state === 'unreadable') {
    return { found: false, token: null, source: 'none', status: 'unavailable' }
  }

  const s = yield* readEntryConfirmedGen(`_staging_${account}`)
  if (s.state === 'present') {
    logEvent('keychain.staging_read_ok')
    return { found: true, token: s.token, source: 'staging', status: 'found' }
  }
  if (s.state === 'unknown') {
    logEvent('keychain.staging_read_failed', { exitCode: s.exitCode })
    return { found: false, token: null, source: 'none', status: 'unavailable' }
  }
  return { found: false, token: null, source: 'none', status: 'missing' }
}

/** Update-in-place macOS token writer (SPEC-OPUS 3.2 + CONVERGED-SPEC point 3). */
export function* setDarwinTokenGen(
  account: string,
  token: string,
  strict: boolean,
  configPath: string,
  legacyPath: string | null,
): Generator<CustodyOp, SetTokenResult, unknown> {
  let readback: KeychainRead = { state: 'unknown', exitCode: null }
  for (let attempt = 0; attempt <= UPDATE_RETRY_DELAYS_MS.length; attempt++) {
    const updateRes = (yield { op: 'kc_add_u', account, token }) as KeychainExecResult
    readback = yield* readEntryConfirmedGen(account)
    if (readback.state === 'present' && readback.token === token) {
      break
    }
    // An update returning exit 45 or another error is not a verdict; retry a
    // small fixed number of times if the new value is not there. If exit was 0
    // and another value is present, a concurrent writer won: do not clobber it.
    if (updateRes.exitCode !== 0 && attempt < UPDATE_RETRY_DELAYS_MS.length) {
      yield { op: 'sleep', ms: UPDATE_RETRY_DELAYS_MS[attempt]! }
      continue
    }
    break
  }

  if (readback.state === 'present' && readback.token === token) {
    // a3: stored in P — strip plaintext copies and delete leftover staging.
    const fileCleanup = (yield { op: 'file_strip', path: configPath }) as StripResult
    reportFileCleanupFailure('setToken', fileCleanup)
    if (legacyPath) {
      const legacyCleanup = (yield { op: 'file_strip', path: legacyPath }) as StripResult
      reportFileCleanupFailure('setToken.legacy', legacyCleanup)
    }
    const stagingDel = (yield { op: 'kc_del', account: `_staging_${account}` }) as 'gone' | 'failed'
    if (stagingDel === 'failed') {
      logEvent('keychain.staging_cleanup_failed')
    }
    logEvent('setToken.ok', { fileCleanup: fileCleanup.status })
    return { storage: 'keychain' }
  }

  if (readback.state === 'present') {
    logEvent('setToken.not_stored')
    return { storage: 'none', reason: 'not_stored' }
  }

  if (readback.state === 'unknown') {
    logEvent('setToken.unconfirmed', { exitCode: readback.exitCode })
    return { storage: 'none', reason: 'unconfirmed' }
  }

  // readback.state === 'absent'
  if (strict) {
    logEvent('setToken.keychain_required_refusing_file')
    return { storage: 'none', reason: 'store_unavailable' }
  }

  // a4: CLI fallback only when P is confirmed absent.
  const writeStatus = (yield { op: 'file_write', token }) as 'ok' | 'failed'
  if (writeStatus !== 'ok') {
    return { storage: 'none', reason: 'store_unavailable' }
  }

  // a5: confirm P is still absent and F holds the intended token.
  const pAfter = yield* readEntryConfirmedGen(account)
  const fAfter = (yield { op: 'file_read' }) as FileTokenRead
  if (pAfter.state === 'absent' && fAfter.state === 'present' && fAfter.token === token) {
    logEvent('setToken.fallback_to_file')
    return { storage: 'file' }
  }
  if (pAfter.state === 'present' && pAfter.token !== token) {
    logEvent('setToken.not_stored')
    return { storage: 'none', reason: 'not_stored' }
  }
  logEvent('setToken.unconfirmed')
  return { storage: 'none', reason: 'unconfirmed' }
}

/** macOS heal-keychain state machine (SPEC-OPUS 3.3). Never writes plaintext. */
export function* healDarwinTokenGen(
  account: string,
  configPath: string,
  legacyPath: string | null,
): Generator<CustodyOp, HealTokenResult, unknown> {
  // h0: read P first with unknown retries.
  const p0 = yield* readPrimaryWithUnknownRetriesGen(account)
  if (p0.state === 'present') {
    yield { op: 'clear_token_missing_flag' }
    return { status: 'healed', token: p0.token, wrote: false }
  }
  if (p0.state === 'unknown') {
    return { status: 'unavailable' }
  }

  // P is absent: find recovery token in F, else S.
  const f0 = (yield { op: 'file_read' }) as FileTokenRead
  if (f0.state === 'unreadable') {
    return { status: 'unavailable' }
  }

  let source: 'file' | 'staging'
  let candidate: string
  if (f0.state === 'present') {
    source = 'file'
    candidate = f0.token
  } else {
    const s0 = yield* readEntryConfirmedGen(`_staging_${account}`)
    if (s0.state === 'unknown') return { status: 'unavailable' }
    if (s0.state === 'absent') return { status: 'missing' }
    source = 'staging'
    candidate = s0.token
  }

  // h1 + h2: add to P WITHOUT -U (cannot overwrite a concurrent writer).
  let readback: KeychainRead = { state: 'unknown', exitCode: null }
  for (let attempt = 0; attempt <= UPDATE_RETRY_DELAYS_MS.length; attempt++) {
    const createRes = (yield { op: 'kc_add', account, token: candidate }) as KeychainExecResult
    readback = yield* readEntryConfirmedGen(account)
    if (readback.state === 'present') break
    if (createRes.exitCode !== 0 && attempt < UPDATE_RETRY_DELAYS_MS.length) {
      yield { op: 'sleep', ms: UPDATE_RETRY_DELAYS_MS[attempt]! }
      continue
    }
    break
  }

  if (readback.state !== 'present') {
    return { status: 'failed' }
  }
  if (readback.token !== candidate) {
    // Another writer won; leave everything else alone and succeed.
    yield { op: 'clear_token_missing_flag' }
    return { status: 'healed', token: readback.token, wrote: false }
  }

  // h3: re-read F in case a concurrent CLI sign-in wrote a newer token there.
  let want = candidate
  const f2 = (yield { op: 'file_read' }) as FileTokenRead
  if (f2.state === 'unreadable') {
    return { status: 'failed' }
  }
  if (f2.state === 'present' && f2.token !== want) {
    want = f2.token
    let updRead: KeychainRead = { state: 'unknown', exitCode: null }
    for (let attempt = 0; attempt <= UPDATE_RETRY_DELAYS_MS.length; attempt++) {
      const updRes = (yield { op: 'kc_add_u', account, token: want }) as KeychainExecResult
      updRead = yield* readEntryConfirmedGen(account)
      if (updRead.state === 'present' && updRead.token === want) break
      if (updRes.exitCode !== 0 && attempt < UPDATE_RETRY_DELAYS_MS.length) {
        yield { op: 'sleep', ms: UPDATE_RETRY_DELAYS_MS[attempt]! }
        continue
      }
      break
    }
    if (updRead.state !== 'present' || updRead.token !== want) {
      return { status: 'failed' }
    }
  }

  // h4: strip F only if it still equals `want`; delete S only if S was the source.
  if (f2.state === 'present') {
    const stripRes = (yield { op: 'file_strip_if', path: f2.path, expected: want }) as StripResult
    reportFileCleanupFailure('heal.strip', stripRes)
    if (f2.path !== configPath) {
      const cfgStrip = (yield { op: 'file_strip_if', path: configPath, expected: want }) as StripResult
      reportFileCleanupFailure('heal.strip', cfgStrip)
    }
    if (legacyPath && f2.path !== legacyPath) {
      const legStrip = (yield { op: 'file_strip_if', path: legacyPath, expected: want }) as StripResult
      reportFileCleanupFailure('heal.strip_legacy', legStrip)
    }
  }
  if (source === 'staging') {
    const stgDel = (yield { op: 'kc_del', account: `_staging_${account}` }) as 'gone' | 'failed'
    if (stgDel === 'failed') {
      logEvent('keychain.staging_cleanup_failed')
    }
  }

  // h5: clear auth_failed flag only if its reason is token_missing (or empty).
  yield { op: 'clear_token_missing_flag' }
  return { status: 'healed', token: want, wrote: true }
}

/** Per-profile macOS uninstall token removal (SPEC-OPUS 3.4 steps 2, 3, 5).
 * Recovery copies go first, primary last, then confirm P and S both read 44. */
export function* deleteDarwinTokenGen(
  account: string,
  configPath: string,
  legacyPath: string | null,
): Generator<CustodyOp, DeleteTokenResult, unknown> {
  // Step 2: strip F, legacy file (unnamed), and remove .settings.json.*.tmp residue.
  const file = (yield { op: 'file_strip', path: configPath }) as StripResult
  const tempResidue = (yield { op: 'file_clean_tmp', path: configPath }) as TempResidueResult
  let legacyFile: StripResult | undefined
  let legacyTempResidue: TempResidueResult | undefined
  if (legacyPath) {
    legacyFile = (yield { op: 'file_strip', path: legacyPath }) as StripResult
    legacyTempResidue = (yield { op: 'file_clean_tmp', path: legacyPath }) as TempResidueResult
  }

  // Step 3: delete S first, then P last.
  const stagingDel = (yield { op: 'kc_del', account: `_staging_${account}` }) as 'gone' | 'failed'
  const primaryDel = (yield { op: 'kc_del', account }) as 'gone' | 'failed'

  // Step 5: confirm both S and P return confirmed absent (exit 44 across 0/50/200ms).
  // Any other answer is failure.
  const stagingConfirm = yield* readEntryConfirmedGen(`_staging_${account}`)
  const primaryConfirm = yield* readEntryConfirmedGen(account)

  let keychainRemaining = 0
  if (stagingDel !== 'gone' || stagingConfirm.state !== 'absent') keychainRemaining++
  if (primaryDel !== 'gone' || primaryConfirm.state !== 'absent') keychainRemaining++
  const keychain: 'deleted' | 'failed' = keychainRemaining === 0 ? 'deleted' : 'failed'

  const remainingStores: RemainingStoreCount[] = []
  const settingsFailCount = (file.status === 'failed' ? 1 : 0) + tempResidue.failedCount
  if (settingsFailCount > 0) remainingStores.push({ store: 'settings', count: settingsFailCount })
  const legacyFailCount = (legacyFile?.status === 'failed' ? 1 : 0) + (legacyTempResidue?.failedCount ?? 0)
  if (legacyFailCount > 0) remainingStores.push({ store: 'legacy', count: legacyFailCount })
  if (keychainRemaining > 0) remainingStores.push({ store: 'keychain', count: keychainRemaining })

  const combinedTemp: TempResidueResult = {
    status: (tempResidue.failedCount + (legacyTempResidue?.failedCount ?? 0)) > 0
      ? 'failed'
      : (tempResidue.removedCount + (legacyTempResidue?.removedCount ?? 0)) > 0
        ? 'removed'
        : 'absent',
    removedCount: tempResidue.removedCount + (legacyTempResidue?.removedCount ?? 0),
    failedCount: tempResidue.failedCount + (legacyTempResidue?.failedCount ?? 0),
  }

  logEvent('deleted', {
    file: file.status,
    ...(legacyFile ? { legacyFile: legacyFile.status } : {}),
    tempResidue: combinedTemp.status,
    keychain,
  })
  return {
    file,
    ...(legacyFile ? { legacyFile } : {}),
    tempResidue: combinedTemp,
    keychain,
    ...(remainingStores.length > 0 ? { remainingStores } : {}),
  }
}

/** Global (unnamed) macOS uninstall cleanup (SPEC-OPUS 3.4 steps 4 and 5). */
export function* deleteAllDarwinTokensGen(
  profiles: string[],
  inventoryFailed: boolean,
  configPathFor: (profile: string | null) => string,
  legacyPath: string,
): Generator<CustodyOp, DeleteAllTokensResult, unknown> {
  let settingsFailed = 0
  let legacyFailed = 0
  let keychainFailed = 0

  // Strip unnamed settings + legacy + temp residue first.
  const prodConfig = configPathFor(null)
  const prodStrip = (yield { op: 'file_strip', path: prodConfig }) as StripResult
  if (prodStrip.status === 'failed') settingsFailed++
  const prodTmp = (yield { op: 'file_clean_tmp', path: prodConfig }) as TempResidueResult
  settingsFailed += prodTmp.failedCount

  const legStrip = (yield { op: 'file_strip', path: legacyPath }) as StripResult
  if (legStrip.status === 'failed') legacyFailed++
  const legTmp = (yield { op: 'file_clean_tmp', path: legacyPath }) as TempResidueResult
  legacyFailed += legTmp.failedCount

  // Strip every named profile's settings and temp residue.
  for (const p of profiles) {
    const cfgPath = configPathFor(p)
    const st = (yield { op: 'file_strip', path: cfgPath }) as StripResult
    if (st.status === 'failed') settingsFailed++
    const tmp = (yield { op: 'file_clean_tmp', path: cfgPath }) as TempResidueResult
    settingsFailed += tmp.failedCount
  }

  // Delete known accounts one by one (staging first, primary last).
  const accounts = ['default', ...profiles.map(p => (p === 'default' ? 'profile:default' : p))]
  for (const acct of accounts) {
    if (((yield { op: 'kc_del', account: `_staging_${acct}` }) as 'gone' | 'failed') !== 'gone') keychainFailed++
    if (((yield { op: 'kc_del', account: acct }) as 'gone' | 'failed') !== 'gone') keychainFailed++
  }

  // Sweep the Keychain by service regardless of inventory (stops on non-44 error,
  // 64 deletions, or 60 s budget — each is a failure).
  const sweepStart = nowMs()
  let sweepDeleted = 0
  let sweepOk = true
  while (sweepDeleted < SWEEP_MAX_DELETIONS) {
    if (nowMs() - sweepStart >= SWEEP_BUDGET_MS) {
      sweepOk = false
      break
    }
    const res = (yield { op: 'kc_del_any' }) as KeychainExecResult
    if (res.exitCode === 44) break
    if (res.exitCode !== 0) {
      logEvent('keychain.sweep_delete_failed', { exitCode: res.exitCode })
      sweepOk = false
      break
    }
    sweepDeleted++
  }
  if (sweepDeleted >= SWEEP_MAX_DELETIONS) {
    logEvent('keychain.sweep_cap_reached', { deleted: sweepDeleted })
    sweepOk = false
  }

  // Confirm global absence via service-only lookup (no -w),
  // confirming 44 across 0/50/200ms so a single false 44 cannot hide residue.
  let confirm = (yield { op: 'kc_find_any' }) as KeychainExecResult
  for (const delayMs of ABSENT_CONFIRM_DELAYS_MS) {
    if (confirm.exitCode !== 44) break
    yield { op: 'sleep', ms: delayMs }
    confirm = (yield { op: 'kc_find_any' }) as KeychainExecResult
  }
  const confirmedGone = confirm.exitCode === 44
  if (sweepOk && confirmedGone) {
    // A clean service sweep plus confirmed global absence proves no Keychain
    // residue remains, even if an earlier per-account delete failed transiently.
    keychainFailed = 0
  } else if (keychainFailed === 0) {
    keychainFailed = 1
  }

  const remainingStores: RemainingStoreCount[] = []
  if (inventoryFailed) remainingStores.push({ store: 'inventory', count: 1 })
  if (settingsFailed > 0) remainingStores.push({ store: 'settings', count: settingsFailed })
  if (legacyFailed > 0) remainingStores.push({ store: 'legacy', count: legacyFailed })
  if (keychainFailed > 0) remainingStores.push({ store: 'keychain', count: keychainFailed })

  const failedCount = (inventoryFailed ? 1 : 0) + settingsFailed + legacyFailed + keychainFailed
  logEvent('deleted_all', { profileCount: profiles.length + 1, failedCount, sweepDeleted, confirmedGone })
  return {
    status: failedCount > 0 ? 'failed' : 'deleted',
    failedCount,
    ...(remainingStores.length > 0 ? { remainingStores } : {}),
  }
}

// ── public API ──────────────────────────────────────────────────────────────

/**
 * Read-only presence check: delegates directly to `getToken()` so the start
 * gate and loader can never disagree (SPEC-OPUS 4.2).
 */
export function hasToken(): boolean {
  if (effectivePlatform() === 'win32') {
    const sidecar = readSidecar(windowsTokenProfile())
    return sidecar.status === 'found' || (sidecar.status === 'missing' && readTokenFromFile() !== null)
  }
  return getToken().found
}

/**
 * Get the auth token.
 * - macOS: pure read-only lookup (`P`, then `F`, then `S` only if `P` is absent).
 * - Windows: DPAPI first, then migrate legacy plaintext when the sidecar is absent.
 * - Linux / isolated harness: file only.
 */
export function getToken(): TokenResult {
  if (effectivePlatform() === 'win32') return getWindowsToken()
  if (isDarwin() && !useIsolatedHarnessFileStore()) {
    return runCustody(getDarwinTokenGen(getKeychainAccount()))
  }

  // Linux and other file-store platforms.
  const fileToken = readTokenFromFile()
  if (fileToken) {
    return { found: true, token: fileToken, source: 'file' }
  }
  return { found: false, token: null, source: 'none' }
}

/**
 * Asynchronous version of `getToken()`, driving the exact same macOS custody
 * generator without blocking the event loop while the Keychain CLI waits on
 * a locked Keychain or retry delay. Used by the non-Windows daemon start gate
 * and its unavailable-store retry loop.
 */
export async function getTokenAsync(): Promise<TokenResult> {
  if (effectivePlatform() === 'win32') return getWindowsToken()
  if (isDarwin() && !useIsolatedHarnessFileStore()) {
    return runCustodyAsync(getDarwinTokenGen(getKeychainAccount()))
  }

  const fileToken = readTokenFromFile()
  if (fileToken) {
    return { found: true, token: fileToken, source: 'file' }
  }
  return { found: false, token: null, source: 'none' }
}

/**
 * Store the auth token and return the storage location plus failure reason on
 * `'none'` (`not_stored`, `unconfirmed`, `store_unavailable`, `empty_token`).
 */
export function setTokenWithResult(token: string, { legacyWindowsMigration = false } = {}): SetTokenResult {
  if (!token) {
    logEvent('setToken.empty_token')
    return { storage: 'none', reason: 'empty_token' }
  }

  if (effectivePlatform() === 'win32') {
    const profile = windowsTokenProfile()
    try {
      const credential = legacyWindowsMigration
        ? () => (readTokenFromFile() === token ? token : null)
        : token
      if (!writeSidecar(profile, credential)) return { storage: 'none', reason: 'store_unavailable' }
    } catch (error) {
      logEvent('dpapi.write_failed')
      const code = (error as NodeJS.ErrnoException).code
      if (code === TOKEN_LOCK_BUSY || code === TOKEN_LOCK_INVALID || code === TOKEN_PROFILE_MISMATCH) throw error
      return { storage: 'none', reason: 'store_unavailable' }
    }
    stripWindowsTokenFiles(profile, token)
    logEvent('dpapi.write_verified')
    return { storage: 'dpapi' }
  }

  if (isDarwin() && !useIsolatedHarnessFileStore()) {
    const account = getKeychainAccount()
    const legacyPath = getActiveProfile() === null ? getLegacyConfigPath() : null
    return runCustody(setDarwinTokenGen(account, token, keychainRequired(), getConfigPath(), legacyPath))
  }

  // Linux and other file-store platforms retain the plaintext file store.
  writeTokenToFile(token)
  logEvent('setToken.file_only')
  return { storage: 'file' }
}

/**
 * Set (or update) the auth token. Preserves the TokenStorage return type for
 * existing callers and cross-platform tests.
 */
export function setToken(token: string, opts: { legacyWindowsMigration?: boolean } = {}): TokenStorage {
  return setTokenWithResult(token, opts).storage
}

/**
 * macOS `heal-keychain` custody flow (SPEC-OPUS 3.3).
 * Never calls `setToken()` and never writes plaintext to disk.
 */
export function healToken(): HealTokenResult {
  if (!isDarwin() || useIsolatedHarnessFileStore()) {
    const current = getToken()
    if (!current.found || !current.token) return { status: 'missing' }
    return { status: 'failed' }
  }
  const account = getKeychainAccount()
  const legacyPath = getActiveProfile() === null ? getLegacyConfigPath() : null
  return runCustody(healDarwinTokenGen(account, getConfigPath(), legacyPath))
}

/**
 * Delete the auth token for the active profile.
 * - macOS: recovery copies first (`F`, legacy, temp residue), then `S`, then `P`,
 *   then confirm both `S` and `P` read 44.
 * - Windows: DPAPI sidecar deletion (unchanged).
 * - Linux: strip from config file only (unchanged).
 */
export function deleteToken(): DeleteTokenResult {
  if (effectivePlatform() === 'win32') {
    return { ...deleteWindowsToken(windowsTokenProfile()), keychain: 'not_applicable' }
  }
  if (isDarwin() && !useIsolatedHarnessFileStore()) {
    const account = getKeychainAccount()
    const legacyPath = getActiveProfile() === null ? getLegacyConfigPath() : null
    return runCustody(deleteDarwinTokenGen(account, getConfigPath(), legacyPath))
  }
  const file = stripSettingsToken(getConfigPath())
  if (file.status === 'removed') logEvent('file.token_stripped')
  if (file.status === 'failed') logEvent('file.strip_failed', { code: file.code })
  logEvent('deleted', { file: file.status, keychain: 'not_applicable' })
  return { file, keychain: 'not_applicable' }
}

/**
 * Delete credentials for all known profiles, including unnamed prod.
 * - macOS: strict profile inventory (errors recorded, sweep still runs), strip
 *   all settings/legacy/temp files, delete known accounts, sweep service until 44,
 *   confirm global absence via keychain-cli.
 * - Windows: unchanged.
 */
export function deleteAllTokens(): DeleteAllTokensResult {
  if (effectivePlatform() === 'win32') {
    let failedCount = 0
    let profiles: string[] = []
    try { profiles = getAllProfileNames({ strict: true }) }
    catch {
      failedCount++
      logEvent('dpapi.profile_inventory_failed')
    }
    for (const name of [null, ...profiles]) {
      if (deleteWindowsToken(windowsTokenProfile(name), true).dpapi === 'failed') failedCount++
    }
    return { status: failedCount ? 'failed' : 'deleted', failedCount }
  }
  if (!isDarwin() || useIsolatedHarnessFileStore()) {
    return { status: 'not_applicable', failedCount: 0 }
  }

  let inventoryFailed = false
  let profiles: string[] = []
  try {
    profiles = getAllProfileNames({ strict: true })
  } catch {
    inventoryFailed = true
    logEvent('keychain.profile_inventory_failed')
  }

  return runCustody(deleteAllDarwinTokensGen(
    profiles,
    inventoryFailed,
    (p) => getConfigPath(p),
    getLegacyConfigPath(),
  ))
}

// ── keychain ACL probe ──────────────────────────────────────────────────────

/**
 * Check Keychain read/write operability by updating `_permission_check` in
 * place (`-U`, no `-T`), reading it back, and deleting it (with one retry if
 * a concurrent probe interfered). A failed cleanup is logged and does not fail
 * the probe. Non-darwin: always returns true.
 */
export function probeKeychainAcl(): boolean {
  if (!isDarwin()) return true

  const testAccount = '_permission_check'
  const stagingTestAccount = `_staging_${testAccount}`

  for (let attempt = 0; attempt < 2; attempt++) {
    const testToken = randomBytes(16).toString('hex')
    updateEntry(testAccount, testToken)
    const readback = readEntry(testAccount)
    if (readback.state === 'present' && readback.token === testToken) {
      if (deleteEntry(testAccount) === 'failed') {
        logEvent('permission_check.cleanup_failed')
      }
      if (deleteEntry(stagingTestAccount) === 'failed') {
        logEvent('permission_check.staging_cleanup_failed')
      }
      logEvent('permission_check.ok')
      return true
    }
  }

  logEvent('permission_check.verify_failed')
  if (deleteEntry(testAccount) === 'failed') {
    logEvent('permission_check.cleanup_failed')
  }
  return false
}
