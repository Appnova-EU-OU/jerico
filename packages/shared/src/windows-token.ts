import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { writeSettingsFile } from './settings-file.js'

const MAX_ENVELOPE_BYTES = 64 * 1024
const LOCK_STALE_MS = 2 * 60_000
const LOCK_WAIT_MS = 3_000
const LOCK_POLL_MS = 50
const POWERSHELL_TIMEOUT_MS = 5_000

export interface WindowsTokenProfile {
  configPath: string
  name: string | null
}

export interface DpapiProvider {
  protect(token: Buffer, entropy: Buffer): Buffer
  unprotect(ciphertext: Buffer, entropy: Buffer): Buffer
}

interface Envelope {
  v: 1
  provider: 'windows-dpapi'
  scope: 'CurrentUser'
  profileKey: string
  ciphertext: string
}

type ReadFailure = { status: 'missing' | 'corrupt' | 'io_error' }
type Inspection = { status: 'found'; envelope: Envelope } | (ReadFailure & { profileMismatch?: true })
export type SidecarRead = { status: 'found'; token: string } | ReadFailure | { status: 'unavailable' }

/** NTFS is case-insensitive, so `ZZR1` and `zzr1` are one directory and must be one profile key. */
function profileKey(profile: WindowsTokenProfile): string {
  return profile.name === null ? 'unnamed' : `named:${profile.name.toLowerCase()}`
}

function entropyForKey(key: string): Buffer {
  return Buffer.from(`com.jerico.bridge-agent/windows-token/v1\0${key}`, 'utf8')
}

function entropyFor(profile: WindowsTokenProfile): Buffer {
  return entropyForKey(profileKey(profile))
}

/** Stable error codes the CLI maps to distinct exit codes and actionable messages. */
export const TOKEN_LOCK_BUSY = 'JERICO_TOKEN_LOCK_BUSY'
export const TOKEN_PROFILE_MISMATCH = 'JERICO_TOKEN_PROFILE_MISMATCH'
export const TOKEN_LOCK_INVALID = 'JERICO_TOKEN_LOCK_INVALID'
function codedError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code })
}

function sidecarPath(profile: WindowsTokenProfile): string {
  return path.join(path.dirname(profile.configPath), 'token.dpapi.json')
}

/** NTFS file ids can exceed 2^53: identity is only compared from bigint stats. */
function sameIdentity(a: fs.BigIntStats, b: fs.BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code
}

function checkProfileDirectory(profile: WindowsTokenProfile): void {
  const dir = path.dirname(profile.configPath)
  const dirs = profile.name === null ? [dir] : [path.dirname(path.dirname(dir)), path.dirname(dir), dir]
  for (const candidate of dirs) {
    const stat = fs.lstatSync(candidate)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe Windows token directory')
  }
}

function canonicalBase64(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Buffer.from(value, 'base64').toString('base64') === value
}

// The script is fixed. Base64 keeps the stdin/stdout protocol independent of
// the console code page. The operation, profile entropy and payload stay on stdin.
const ENCODED_COMMAND = Buffer.from(String.raw`
$ErrorActionPreference = 'Stop'
try {
  if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { exit 1 }
  if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1) { exit 1 }
  Add-Type -AssemblyName System.Security
  $operation = [Console]::In.ReadLine()
  $entropy = [Convert]::FromBase64String([Console]::In.ReadLine())
  $inputBytes = [Convert]::FromBase64String([Console]::In.ReadLine())
  $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
  switch -CaseSensitive ($operation) {
    'protect' { $outputBytes = [Security.Cryptography.ProtectedData]::Protect($inputBytes, $entropy, $scope) }
    'unprotect' { $outputBytes = [Security.Cryptography.ProtectedData]::Unprotect($inputBytes, $entropy, $scope) }
    default { exit 1 }
  }
  [Console]::Out.Write([Convert]::ToBase64String($outputBytes))
} catch { exit 1 }
`, 'utf16le').toString('base64')

function runDpapi(operation: 'protect' | 'unprotect', data: Buffer, entropy: Buffer): Buffer {
  const systemRoot = process.env.SystemRoot
  if (process.platform !== 'win32' || !systemRoot || !/^[a-z]:[\\/]/i.test(systemRoot)) {
    throw new Error('Windows system directory is unavailable')
  }
  const executable = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  if (data.length > MAX_ENVELOPE_BYTES) throw new Error('Windows token data exceeds the size limit')
  const input = `${operation}\n${entropy.toString('base64')}\n${data.toString('base64')}\n`
  if (input.length > 2 * MAX_ENVELOPE_BYTES) throw new Error('Windows token input exceeds the size limit')
  const env: NodeJS.ProcessEnv = { SystemRoot: systemRoot, WINDIR: systemRoot }
  for (const key of ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'TEMP', 'TMP']) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  try {
    const output = execFileSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', ENCODED_COMMAND], {
      env, input, encoding: 'utf8', maxBuffer: MAX_ENVELOPE_BYTES,
      stdio: ['pipe', 'pipe', 'ignore'], timeout: POWERSHELL_TIMEOUT_MS, windowsHide: true,
    })
    if (!canonicalBase64(output)) throw new Error('Invalid DPAPI response')
    return Buffer.from(output, 'base64')
  } catch {
    // Child process errors may embed stdin/stdout or provider diagnostics.
    throw new Error('Windows DPAPI operation failed')
  }
}

export const powerShellDpapiProvider: DpapiProvider = {
  protect: (token, entropy) => runDpapi('protect', token, entropy),
  unprotect: (ciphertext, entropy) => runDpapi('unprotect', ciphertext, entropy),
}

/** Local setup routing only checks the envelope, without invoking DPAPI. */
export function inspectSidecar(profile: WindowsTokenProfile): Inspection {
  const file = sidecarPath(profile)
  let fd: number | undefined
  let present = false
  let bytes: Buffer
  try {
    checkProfileDirectory(profile)
    const stat = fs.lstatSync(file, { bigint: true })
    present = true
    if (!stat.isFile() || stat.isSymbolicLink()) return { status: 'io_error' }
    if (stat.size > MAX_ENVELOPE_BYTES) return { status: 'corrupt' }
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0))
    const opened = fs.fstatSync(fd, { bigint: true })
    if (!opened.isFile() || !sameIdentity(opened, stat)) return { status: 'io_error' }
    const buffer = Buffer.alloc(MAX_ENVELOPE_BYTES + 1)
    let offset = 0
    while (offset < buffer.length) {
      const size = fs.readSync(fd, buffer, offset, buffer.length - offset, null)
      if (size === 0) break
      offset += size
    }
    if (offset > MAX_ENVELOPE_BYTES) return { status: 'corrupt' }
    bytes = buffer.subarray(0, offset)
  } catch (err) {
    if (!present && errorCode(err) === 'ENOENT') return { status: 'missing' }
    return { status: 'io_error' }
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { return { status: 'io_error' } }
    }
  }

  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as Envelope | null
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 5 ||
        value.v !== 1 || value.provider !== 'windows-dpapi' || value.scope !== 'CurrentUser' ||
        typeof value.profileKey !== 'string' || !canonicalBase64(value.ciphertext)) {
      return { status: 'corrupt' }
    }
    // Pre-lowercase sidecars carry the name as typed; match case-insensitively, decrypt with the envelope's own key.
    if (value.profileKey.toLowerCase() !== profileKey(profile)) return { status: 'corrupt', profileMismatch: true }
    return { status: 'found', envelope: value }
  } catch {
    return { status: 'corrupt' }
  }
}

/** Read-only description of the sidecar for diagnostics. Never exposes the envelope or ciphertext. */
export function describeSidecar(profile: WindowsTokenProfile): { path: string; status: 'found' | 'missing' | 'corrupt' | 'io_error'; profileMismatch: boolean } {
  const inspected = inspectSidecar(profile)
  return {
    path: sidecarPath(profile),
    status: inspected.status,
    profileMismatch: inspected.status === 'corrupt' && inspected.profileMismatch === true,
  }
}

export type SidecarLockInspection = { state: 'none' | 'fresh' | 'stale' | 'invalid' | 'unknown'; ageMs: number | null }

/**
 * One lstat of the sidecar lock for diagnostics. It never creates, takes over or deletes the lock:
 * the real takeover logic stays in withSidecarLock. `unknown` means the lock could not be examined.
 */
export function inspectSidecarLock(profile: WindowsTokenProfile, now = Date.now()): SidecarLockInspection {
  const lock = path.join(path.dirname(profile.configPath), 'token.dpapi.lock')
  let stat: fs.BigIntStats
  try { stat = fs.lstatSync(lock, { bigint: true }) } catch (err) {
    return errorCode(err) === 'ENOENT' ? { state: 'none', ageMs: null } : { state: 'unknown', ageMs: null }
  }
  if (!stat.isFile() || stat.isSymbolicLink()) return { state: 'invalid', ageMs: null }
  const ageMs = Math.max(0, now - Number(stat.mtimeMs))
  return { state: ageMs > LOCK_STALE_MS ? 'stale' : 'fresh', ageMs }
}

export function readSidecar(profile: WindowsTokenProfile, provider = powerShellDpapiProvider): SidecarRead {
  const inspected = inspectSidecar(profile)
  if (inspected.status !== 'found') return { status: inspected.status }
  let token: string
  try {
    const bytes = provider.unprotect(Buffer.from(inspected.envelope.ciphertext, 'base64'), entropyForKey(inspected.envelope.profileKey))
    token = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return { status: 'unavailable' }
  }
  return token ? { status: 'found', token } : { status: 'corrupt' }
}

/** Settings writers keep a legacy copy until they can decrypt its replacement. */
export function shouldPersistPlaintextToken(profile: WindowsTokenProfile): boolean {
  return process.platform !== 'win32' || readSidecar(profile).status !== 'found'
}

function withSidecarLock<T>(profile: WindowsTokenProfile, work: (assertLock: () => void) => T): T {
  const dir = path.dirname(profile.configPath)
  try {
    checkProfileDirectory(profile)
  } catch (err) {
    if (errorCode(err) !== 'ENOENT') throw err
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    checkProfileDirectory(profile)
  }
  const lock = path.join(dir, 'token.dpapi.lock')
  const open = () => fs.openSync(lock, 'wx', 0o600)
  let fd: number | undefined
  const waitDeadline = Date.now() + LOCK_WAIT_MS
  const busy = () => codedError(TOKEN_LOCK_BUSY, 'Another Jerico process is updating the token. Retry in a moment.')
  while (fd === undefined) {
    try {
      fd = open()
    } catch (err) {
      if (errorCode(err) !== 'EEXIST') throw err
      let stale: fs.BigIntStats
      try { stale = fs.lstatSync(lock, { bigint: true }) } catch (statErr) {
        if (errorCode(statErr) !== 'ENOENT') throw statErr
        // Released between open and stat: retry, but never past the wait deadline.
        if (Date.now() >= waitDeadline) throw busy()
        continue
      }
      if (!stale.isFile() || stale.isSymbolicLink()) {
        throw codedError(TOKEN_LOCK_INVALID, 'The Windows token lock path is not a regular file. Remove it and retry.')
      }
      if (Date.now() - Number(stale.mtimeMs) > LOCK_STALE_MS) {
        // Take over a stale lock. Any race with another process doing the same re-evaluates inside the bounded wait.
        try {
          const current = fs.lstatSync(lock, { bigint: true })
          if (sameIdentity(current, stale) && current.mtimeMs === stale.mtimeMs) {
            fs.unlinkSync(lock)
            fd = open()
          }
        } catch (takeErr) {
          const code = errorCode(takeErr)
          if (code !== 'ENOENT' && code !== 'EEXIST') throw takeErr
        }
        if (fd !== undefined) break
      }
      if (Date.now() >= waitDeadline) throw busy()
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_POLL_MS)
    }
  }
  const held = fs.fstatSync(fd, { bigint: true })
  function assertLock(): void {
    const current = fs.lstatSync(lock, { bigint: true })
    if (!sameIdentity(current, held) || current.mtimeMs !== held.mtimeMs) {
      throw new Error('Windows token lock has changed')
    }
  }
  try {
    return work(assertLock)
  } finally {
    fs.closeSync(fd)
    try {
      assertLock()
      fs.unlinkSync(lock)
    } catch { /* Leave another writer's lock alone. A failed release expires. */ }
  }
}

/**
 * Migration can only populate an absent sidecar. Explicit auth can replace
 * an existing envelope. Preflight the new ciphertext so a crash immediately
 * after rename leaves a decryptable copy, then verify the published bytes.
 */
export function writeSidecar(profile: WindowsTokenProfile, credential: string | (() => string | null)): string | null {
  const file = sidecarPath(profile)
  return withSidecarLock(profile, (assertLock) => {
    const previous = inspectSidecar(profile)
    if (typeof credential === 'function' && previous.status !== 'missing') return null
    if (previous.status === 'io_error') throw new Error('Windows token sidecar is unreadable')
    if (previous.status === 'corrupt' && previous.profileMismatch) {
      throw codedError(TOKEN_PROFILE_MISMATCH, `The saved Windows token belongs to a different profile. Delete ${file} and run auth again.`)
    }
    // Read migration input again under the lock so a stale snapshot cannot
    // restore credentials after an uninstall or override a newer writer.
    const token = typeof credential === 'function' ? credential() : credential
    if (!token) return null

    const bytes = Buffer.from(token, 'utf8')
    const entropy = entropyFor(profile)
    const ciphertext = powerShellDpapiProvider.protect(bytes, entropy)
    const envelope: Envelope = { v: 1, provider: 'windows-dpapi', scope: 'CurrentUser',
      profileKey: profileKey(profile), ciphertext: ciphertext.toString('base64') }
    if (!ciphertext.length || Buffer.byteLength(JSON.stringify(envelope, null, 2)) > MAX_ENVELOPE_BYTES ||
        !powerShellDpapiProvider.unprotect(ciphertext, entropy).equals(bytes)) {
      throw new Error('Windows token sidecar preflight failed')
    }
    assertLock()
    writeSettingsFile(file, envelope)
    const verify = readSidecar(profile)
    assertLock()
    if (verify.status === 'found' && Buffer.from(verify.token, 'utf8').equals(bytes)) return token

    // Keep the preflight-verified publication. A concurrent reader may already
    // have used it and removed plaintext, leaving it as the only usable copy.
    throw new Error('Windows token sidecar verification failed')
  })
}

/** Remove plaintext while excluding a concurrent migration, then unlink the sidecar. */
export function deleteSidecar(profile: WindowsTokenProfile, removePlaintext: () => boolean, allProfiles = false): boolean {
  return withSidecarLock(profile, (assertLock) => {
    const existing = inspectSidecar(profile)
    if (existing.status === 'io_error' || (!allProfiles && existing.status === 'corrupt' && existing.profileMismatch)) return false
    if (!removePlaintext()) return false
    assertLock()
    const file = sidecarPath(profile)
    const dir = path.dirname(file)
    // An abrupt exit can leave an encrypted stage from writeSettingsFile.
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && /^\.token\.dpapi\.json\.\d+\.[a-f0-9]{32}\.tmp$/.test(entry.name)) {
        fs.unlinkSync(path.join(dir, entry.name))
      }
    }
    try {
      fs.unlinkSync(file)
    } catch (err) {
      if (errorCode(err) !== 'ENOENT') throw err
    }
    return true
  })
}
