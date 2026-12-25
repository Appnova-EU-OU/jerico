/**
 * macOS Keychain CLI wrapper for the Jerico bridge-agent service.
 *
 * This is the ONLY daemon module that invokes /usr/bin/security for
 * `com.jerico.bridge-agent`.
 *
 * Design rules (CONVERGED-SPEC + SPEC-OPUS 4.1):
 * - Updates happen in place via `add-generic-password -U` without `-T`.
 * - Reads distinguish three states: `present`, `absent` (exit 44 only), and
 *   `unknown` (locked, denied, timeout, empty stdout, or any other error).
 * - A single exit 44 on read is never taken as absence: `readEntry` confirms
 *   44 after 50 ms and 200 ms; only three 44s mean `absent`.
 * - `createEntry` and `updateEntry` return void so callers cannot trust exit
 *   codes and must decide success from a read-back.
 * - A secret is never a process argument. Writes run `security -i` and send one
 *   command line on standard input, with the secret as hexadecimal data (`-X`).
 * - Safety guard: `JERICO_FORBID_REAL_KEYCHAIN=1` refuses before spawning
 *   `/usr/bin/security` unless an in-process test fake is installed.
 * - Test seam: `setKeychainExecForTest` and `setKeychainSleepForTest` are
 *   accepted only when `NODE_ENV === 'test'`, never via env in release builds.
 */

import { execFile, execFileSync, spawnSync } from 'node:child_process'

export const KEYCHAIN_SERVICE = 'com.jerico.bridge-agent'
const SECURITY_BIN = '/usr/bin/security'
export const DEFAULT_KEYCHAIN_OPERATION_TIMEOUT_MS = 10_000
export const ABSENT_CONFIRM_DELAYS_MS = [50, 200] as const
/** `security -i` reads a line into a 4096-byte buffer and cuts a longer one. */
const SECURITY_LINE_MAX_BYTES = 4000
export const SWEEP_MAX_DELETIONS = 64
export const SWEEP_BUDGET_MS = 60_000

export type KeychainRead =
  | { state: 'present'; token: string }
  | { state: 'absent' }
  | { state: 'unknown'; exitCode: number | null }

export interface KeychainExecResult {
  stdout: string
  stderr: string
  exitCode: number | null
}

export type KeychainExecFn = (args: string[], timeoutMs: number, input?: string) => KeychainExecResult
export type KeychainExecAsyncFn = (args: string[], timeoutMs: number, input?: string) => Promise<KeychainExecResult>

let testExec: KeychainExecFn | null = null
let testSecurityBin: string | null = null
let testExecAsync: KeychainExecAsyncFn | null = null
let testSleep: ((ms: number) => void) | null = null
let testSleepAsync: ((ms: number) => Promise<void>) | null = null
let testNow: (() => number) | null = null

function testSeamsAllowed(): boolean {
  return process.env['NODE_ENV'] === 'test'
}

export function setKeychainExecForTest(fn: KeychainExecFn | null): void {
  if (!testSeamsAllowed()) {
    throw new Error('setKeychainExecForTest is only allowed when NODE_ENV === "test"')
  }
  testExec = fn
}

export function setKeychainExecAsyncForTest(fn: KeychainExecAsyncFn | null): void {
  if (!testSeamsAllowed()) {
    throw new Error('setKeychainExecAsyncForTest is only allowed when NODE_ENV === "test"')
  }
  testExecAsync = fn
}

/** Run secret writes against a stand-in executable, to test the real process boundary. */
export function setSecurityBinForTest(bin: string | null): void {
  if (!testSeamsAllowed() || bin === SECURITY_BIN) {
    throw new Error('setSecurityBinForTest needs NODE_ENV === "test" and a stand-in executable')
  }
  testSecurityBin = bin
}

export function setKeychainSleepForTest(fn: ((ms: number) => void) | null): void {
  if (!testSeamsAllowed()) {
    throw new Error('setKeychainSleepForTest is only allowed when NODE_ENV === "test"')
  }
  testSleep = fn
}

export function setKeychainSleepAsyncForTest(fn: ((ms: number) => Promise<void>) | null): void {
  if (!testSeamsAllowed()) {
    throw new Error('setKeychainSleepAsyncForTest is only allowed when NODE_ENV === "test"')
  }
  testSleepAsync = fn
}

export function setKeychainNowForTest(fn: (() => number) | null): void {
  if (!testSeamsAllowed()) {
    throw new Error('setKeychainNowForTest is only allowed when NODE_ENV === "test"')
  }
  testNow = fn
}

export function sleepMs(ms: number): void {
  if (ms <= 0) return
  if (testSeamsAllowed() && testSleep) {
    testSleep(ms)
    return
  }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export async function sleepMsAsync(ms: number): Promise<void> {
  if (ms <= 0) return
  if (testSeamsAllowed() && testSleepAsync) {
    await testSleepAsync(ms)
    return
  }
  await new Promise<void>((resolve) => setTimeout(resolve, ms))
}

function nowMs(): number {
  if (testSeamsAllowed() && testNow) return testNow()
  return Date.now()
}

/** The desktop forwards the same per-operation bound used in its parent
 * contract. Standalone CLI callers may lower it for diagnostics, but cannot
 * extend one security invocation beyond the declared production ceiling. */
export function keychainOperationTimeoutMs(): number {
  const configured = Number(process.env['BRIDGE_KEYCHAIN_OPERATION_TIMEOUT_MS'])
  return Number.isFinite(configured) && configured >= 50 && configured <= DEFAULT_KEYCHAIN_OPERATION_TIMEOUT_MS
    ? configured
    : DEFAULT_KEYCHAIN_OPERATION_TIMEOUT_MS
}

function runSecurity(args: string[]): KeychainExecResult {
  const timeoutMs = keychainOperationTimeoutMs()
  if (testSeamsAllowed() && testExec) {
    return testExec(args, timeoutMs)
  }
  if (process.env['JERICO_FORBID_REAL_KEYCHAIN'] === '1') {
    return {
      stdout: '',
      stderr: 'real keychain access forbidden by JERICO_FORBID_REAL_KEYCHAIN',
      exitCode: null,
    }
  }
  try {
    const stdout = execFileSync(SECURITY_BIN, args, {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: timeoutMs,
    })
    return { stdout: stdout.trim(), stderr: '', exitCode: 0 }
  } catch (err: unknown) {
    const e = err as NodeJS.ErrnoException & {
      stderr?: string
      stdout?: string
      status?: number | null
    }
    const exitCode = typeof e.status === 'number' ? e.status : null
    const stderr = (typeof e.stderr === 'string' ? e.stderr : '') +
                   (typeof e.stdout === 'string' ? e.stdout : '')
    return { stdout: '', stderr: stderr.trim(), exitCode }
  }
}

async function runSecurityAsync(args: string[]): Promise<KeychainExecResult> {
  const timeoutMs = keychainOperationTimeoutMs()
  if (testSeamsAllowed() && testExecAsync) {
    return testExecAsync(args, timeoutMs)
  }
  if (testSeamsAllowed() && testExec) {
    return testExec(args, timeoutMs)
  }
  if (process.env['JERICO_FORBID_REAL_KEYCHAIN'] === '1') {
    return {
      stdout: '',
      stderr: 'real keychain access forbidden by JERICO_FORBID_REAL_KEYCHAIN',
      exitCode: null,
    }
  }
  return new Promise<KeychainExecResult>((resolve) => {
    execFile(
      SECURITY_BIN,
      args,
      { encoding: 'utf-8', timeout: timeoutMs },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ stdout: String(stdout ?? '').trim(), stderr: '', exitCode: 0 })
          return
        }
        const e = err as NodeJS.ErrnoException & {
          status?: number | null
          killed?: boolean
        }
        const exitCode = !e.killed && typeof e.code === 'number'
          ? e.code
          : (!e.killed && typeof e.status === 'number' ? e.status : null)
        const errText = (typeof stderr === 'string' ? stderr : '') +
                        (typeof stdout === 'string' ? stdout : '')
        resolve({ stdout: '', stderr: errText.trim(), exitCode })
      },
    )
  })
}

/** Quote one argument for the `security -i` line parser, where a backslash makes
 * the next character literal inside double quotes. */
function quoteSecurityArg(arg: string): string {
  return `"${arg.replace(/[\\"]/g, '\\$&')}"`
}

/** The complete `security -i` input for one write, or null if the tool could not
 * read it as one line. Hexadecimal data needs no quoting for any secret. */
function buildAddInput(account: string, token: string, update: boolean): string | null {
  if (/[\0\r\n]/.test(account)) return null
  const line = [
    'add-generic-password',
    ...(update ? ['-U'] : []),
    '-s', quoteSecurityArg(KEYCHAIN_SERVICE),
    '-a', quoteSecurityArg(account),
    '-X', quoteSecurityArg(Buffer.from(token, 'utf8').toString('hex')),
  ].join(' ') + '\n'
  return Buffer.byteLength(line) <= SECURITY_LINE_MAX_BYTES ? line : null
}

const WRITE_NOT_STARTED: KeychainExecResult = { stdout: '', stderr: 'keychain write was not started', exitCode: null }

/** Interactive mode can exit 0 after a failed command, so any message other than
 * the prompt is a failure. The output can repeat the input and is never returned. */
function classifyWriteResult(res: KeychainExecResult): KeychainExecResult {
  const reported = res.stderr.replaceAll('security>', '').trim().length > 0
  if (res.exitCode === 0 && !reported) return { stdout: '', stderr: '', exitCode: 0 }
  return { stdout: '', stderr: 'keychain write failed', exitCode: res.exitCode === 0 ? 1 : res.exitCode }
}

function runSecurityWrite(account: string, token: string, update: boolean): KeychainExecResult {
  const input = buildAddInput(account, token, update)
  if (input === null) return WRITE_NOT_STARTED
  const timeout = keychainOperationTimeoutMs()
  if (testSeamsAllowed() && testExec) return classifyWriteResult(testExec(['-i'], timeout, input))
  const standIn = testSeamsAllowed() ? testSecurityBin : null
  if (!standIn && process.env['JERICO_FORBID_REAL_KEYCHAIN'] === '1') return WRITE_NOT_STARTED
  const res = spawnSync(standIn ?? SECURITY_BIN, ['-i'], { encoding: 'utf-8', input, timeout })
  // An error with status 0 (input not fully read) is not a confirmed write.
  const exitCode = res.error && res.status === 0 ? null : res.status
  return classifyWriteResult({ stdout: '', stderr: res.stderr ?? '', exitCode })
}

async function runSecurityWriteAsync(account: string, token: string, update: boolean): Promise<KeychainExecResult> {
  const input = buildAddInput(account, token, update)
  if (input === null) return WRITE_NOT_STARTED
  const timeout = keychainOperationTimeoutMs()
  if (testSeamsAllowed() && testExecAsync) return classifyWriteResult(await testExecAsync(['-i'], timeout, input))
  if (testSeamsAllowed() && testExec) return classifyWriteResult(testExec(['-i'], timeout, input))
  const standIn = testSeamsAllowed() ? testSecurityBin : null
  if (!standIn && process.env['JERICO_FORBID_REAL_KEYCHAIN'] === '1') return WRITE_NOT_STARTED
  return new Promise<KeychainExecResult>((resolve) => {
    let inputFailed = false
    const child = execFile(standIn ?? SECURITY_BIN, ['-i'], { encoding: 'utf-8', timeout }, (err, _stdout, stderr) => {
      const exitCode = err
        ? (!err.killed && typeof err.code === 'number' ? err.code : null)
        : (inputFailed ? null : 0)
      resolve(classifyWriteResult({ stdout: '', stderr, exitCode }))
    })
    // The tool can exit before it reads everything; the callback reports the result.
    child.stdin?.on('error', () => { inputFailed = true })
    child.stdin?.end(input)
  })
}

export function classifyReadResult(res: KeychainExecResult): KeychainRead {
  if (res.exitCode === 0 && res.stdout.length > 0) {
    return { state: 'present', token: res.stdout }
  }
  if (res.exitCode === 44) {
    return { state: 'absent' }
  }
  return { state: 'unknown', exitCode: res.exitCode }
}

/** Single-shot read without 44-confirmation retries. Used by the generator runner
 * and by uninstall confirmation where 44 is the expected outcome. */
export function readEntryRaw(account: string): KeychainRead {
  return classifyReadResult(runSecurity([
    'find-generic-password',
    '-s', KEYCHAIN_SERVICE,
    '-a', account,
    '-w',
  ]))
}

/** Async single-shot read without blocking the event loop. */
export async function readEntryRawAsync(account: string): Promise<KeychainRead> {
  return classifyReadResult(await runSecurityAsync([
    'find-generic-password',
    '-s', KEYCHAIN_SERVICE,
    '-a', account,
    '-w',
  ]))
}

/** Read an account entry, confirming exit 44 after ~50 ms and ~200 ms so a
 * concurrent `-U` update never causes a false-absent verdict. */
export function readEntry(account: string): KeychainRead {
  let result = readEntryRaw(account)
  for (const delayMs of ABSENT_CONFIRM_DELAYS_MS) {
    if (result.state !== 'absent') return result
    sleepMs(delayMs)
    result = readEntryRaw(account)
  }
  return result
}

/** Low-level add (no -U, no -T), returning only whether security reported an
 * error so retry loops know whether to retry after a failed read-back. */
export function execCreateEntry(account: string, token: string): KeychainExecResult {
  return runSecurityWrite(account, token, false)
}

/** Low-level update-in-place (-U, no -T), returning raw result solely for
 * retry eligibility after read-back. Never used as a success verdict. */
export function execUpdateEntry(account: string, token: string): KeychainExecResult {
  return runSecurityWrite(account, token, true)
}

/** Add a new entry without `-U` or `-T`. Returns nothing on purpose so callers
 * must read back to confirm state. */
export function createEntry(account: string, token: string): void {
  execCreateEntry(account, token)
}

/** Update or create an entry in place with `-U` and no `-T`. Returns nothing on
 * purpose so callers must read back to confirm state. */
export function updateEntry(account: string, token: string): void {
  execUpdateEntry(account, token)
}

/** Delete a specific account entry. Exit 0 or 44 is `gone`; anything else is `failed`. */
export function deleteEntry(account: string): 'gone' | 'failed' {
  const { exitCode } = runSecurity([
    'delete-generic-password',
    '-s', KEYCHAIN_SERVICE,
    '-a', account,
  ])
  return exitCode === 0 || exitCode === 44 ? 'gone' : 'failed'
}

export function execDeleteEntry(account: string): KeychainExecResult {
  return runSecurity([
    'delete-generic-password',
    '-s', KEYCHAIN_SERVICE,
    '-a', account,
  ])
}

export function execDeleteAnyEntry(): KeychainExecResult {
  return runSecurity([
    'delete-generic-password',
    '-s', KEYCHAIN_SERVICE,
  ])
}

export function execFindAnyEntry(): KeychainExecResult {
  return runSecurity([
    'find-generic-password',
    '-s', KEYCHAIN_SERVICE,
  ])
}

export async function execCreateEntryAsync(account: string, token: string): Promise<KeychainExecResult> {
  return runSecurityWriteAsync(account, token, false)
}

export async function execUpdateEntryAsync(account: string, token: string): Promise<KeychainExecResult> {
  return runSecurityWriteAsync(account, token, true)
}

export async function execDeleteEntryAsync(account: string): Promise<KeychainExecResult> {
  return runSecurityAsync([
    'delete-generic-password',
    '-s', KEYCHAIN_SERVICE,
    '-a', account,
  ])
}

export async function execDeleteAnyEntryAsync(): Promise<KeychainExecResult> {
  return runSecurityAsync([
    'delete-generic-password',
    '-s', KEYCHAIN_SERVICE,
  ])
}

export async function execFindAnyEntryAsync(): Promise<KeychainExecResult> {
  return runSecurityAsync([
    'find-generic-password',
    '-s', KEYCHAIN_SERVICE,
  ])
}

/** Sweep all Keychain entries for `com.jerico.bridge-agent` regardless of account,
 * stopping on non-44 errors, 64 deletions, or a 60 s budget (each a failure),
 * then confirm service absence with `find-generic-password -s` (without `-w`). */
export function sweepService(): 'gone' | 'failed' {
  const start = nowMs()
  let deleted = 0
  while (deleted < SWEEP_MAX_DELETIONS) {
    if (nowMs() - start >= SWEEP_BUDGET_MS) {
      return 'failed'
    }
    const res = execDeleteAnyEntry()
    if (res.exitCode === 44) {
      break
    }
    if (res.exitCode !== 0) {
      return 'failed'
    }
    deleted++
  }
  if (deleted >= SWEEP_MAX_DELETIONS) {
    return 'failed'
  }
  let confirm = execFindAnyEntry()
  for (const delayMs of ABSENT_CONFIRM_DELAYS_MS) {
    if (confirm.exitCode !== 44) return 'failed'
    sleepMs(delayMs)
    confirm = execFindAnyEntry()
  }
  return confirm.exitCode === 44 ? 'gone' : 'failed'
}
