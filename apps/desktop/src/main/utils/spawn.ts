import { app } from 'electron'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import type { SpawnResult } from '../lifecycle/types.js'
import { bundledDaemonName } from './profile.js'

export const DAEMON_SETTLE_BUDGET_MS = 75_000
const LAUNCHCTL_OPERATION_TIMEOUT_MS = 8_000
const KICKSTART_TIMEOUT_MS = 15_000
const CLI_LOCK_RETRY_BUDGET_MS = 3_000
const PARENT_PROCESS_GRACE_MS = 20_000
export const AUTH_VALIDATION_TIMEOUT_MS = 8_000
export const DAEMON_CLI_STOP_WORST_CASE_MS = 18_000
const STOP_UNLOAD_BOOTOUT_TIMEOUT_MS = 5_000
const STOP_UNLOAD_POST_WAIT_MS = 3_000
const UNINSTALL_BOOTOUT_TIMEOUT_MS = 5_000
const UNINSTALL_PID_WAIT_MS = 3_000
export const KEYCHAIN_OPERATION_TIMEOUT_MS = 10_000
/** Worst-case security call counts & bounded retry waits, exported from one
 * tested place (SPEC-OPUS 4.5 + CONVERGED-SPEC point 3):
 * - Every read confirms exit 44 after 50 ms + 200 ms (3 calls, 250 ms).
 * - Updates retry up to 2 times on error (3 attempts total, 250 ms wait).
 * - `auth`: 3 * (1 update + 3 read-44) + 3 confirm/cleanup = 15 calls, 1 250 ms.
 * - `probe`: 2 * (1 update + 3 read-44) + 2 cleanup deletes = 10 calls, 500 ms.
 * - `heal`: 6 primary reads (with 3 unknown retries = 3 250 ms) + 3 staging
 *   reads (250 ms) + 12 create loop (1 000 ms) + 12 update loop (1 000 ms) +
 *   1 staging delete = 34 calls, 5 500 ms.
 * - `uninstall`: 5 per-profile calls + 60 s service sweep budget + 1 call in
 *   flight + 1 confirming global read. */
export const AUTH_KEYCHAIN_SECURITY_OPERATION_COUNT = 15
export const AUTH_KEYCHAIN_RETRY_WAIT_MS = 1_250
export const PROBE_KEYCHAIN_SECURITY_OPERATION_COUNT = 10
export const PROBE_KEYCHAIN_RETRY_WAIT_MS = 500
export const HEAL_KEYCHAIN_SECURITY_OPERATION_COUNT = 34
export const HEAL_KEYCHAIN_RETRY_WAIT_MS = 5_500
export const UNINSTALL_PER_PROFILE_KEYCHAIN_CALLS = 5
export const UNINSTALL_KEYCHAIN_SWEEP_BUDGET_MS = 60_000
export const UNINSTALL_KEYCHAIN_SWEEP_OVERHEAD_CALLS = 4 // 1 call in flight + 3 confirming reads (0/50/200 ms)
export const UNINSTALL_ACTIVE_CONFIRM_EXTRA_CALLS = 5 // active profile S+P 44-confirm retries (2*3 + 2 deletes = 8, vs 5 per-profile) + waits
const RESTART_PORT_WAIT_MS = 10_000
const RESTART_VERSION_WAIT_MS = 30_000

/** These are formulas, not independently chosen patience values. The start
 * maximum mirrors the not_loaded branch: list + enable + bootstrap + kickstart
 * + settle + the bounded CLI-lock retries. The parent adds process/IPC grace. */
export const DAEMON_CLI_START_WORST_CASE_MS =
  (3 * LAUNCHCTL_OPERATION_TIMEOUT_MS) + KICKSTART_TIMEOUT_MS
  + DAEMON_SETTLE_BUDGET_MS + CLI_LOCK_RETRY_BUDGET_MS
export const DAEMON_START_TIMEOUT_MS = DAEMON_CLI_START_WORST_CASE_MS + PARENT_PROCESS_GRACE_MS
export const DAEMON_CLI_RESTART_WORST_CASE_MS =
  DAEMON_CLI_STOP_WORST_CASE_MS + RESTART_PORT_WAIT_MS
  + DAEMON_CLI_START_WORST_CASE_MS + RESTART_VERSION_WAIT_MS
export const DAEMON_RESTART_TIMEOUT_MS = DAEMON_CLI_RESTART_WORST_CASE_MS + PARENT_PROCESS_GRACE_MS
/** Update-in-place auth worst case (with CONVERGED-SPEC 44-confirm and error
 * retries) plus HTTP token validation. Keep paired with the daemon's retry
 * bounds so a token-store change cannot silently shorten the parent timeout. */
export const DAEMON_CLI_AUTH_WORST_CASE_MS =
  AUTH_VALIDATION_TIMEOUT_MS
  + (AUTH_KEYCHAIN_SECURITY_OPERATION_COUNT * KEYCHAIN_OPERATION_TIMEOUT_MS)
  + AUTH_KEYCHAIN_RETRY_WAIT_MS
export const DAEMON_AUTH_TIMEOUT_MS = DAEMON_CLI_AUTH_WORST_CASE_MS + PARENT_PROCESS_GRACE_MS
/** probeKeychainAcl runs up to two update+read-back attempts plus cleanup.
 * heal-keychain runs primary lookup (with unknown retries), optional staging
 * read, create loop, optional file-race update loop, and staging cleanup. */
export const DAEMON_CLI_PROBE_KEYCHAIN_WORST_CASE_MS =
  (PROBE_KEYCHAIN_SECURITY_OPERATION_COUNT * KEYCHAIN_OPERATION_TIMEOUT_MS)
  + PROBE_KEYCHAIN_RETRY_WAIT_MS
export const DAEMON_PROBE_KEYCHAIN_TIMEOUT_MS =
  DAEMON_CLI_PROBE_KEYCHAIN_WORST_CASE_MS + PARENT_PROCESS_GRACE_MS
export const DAEMON_CLI_HEAL_KEYCHAIN_WORST_CASE_MS =
  (HEAL_KEYCHAIN_SECURITY_OPERATION_COUNT * KEYCHAIN_OPERATION_TIMEOUT_MS)
  + HEAL_KEYCHAIN_RETRY_WAIT_MS
export const DAEMON_HEAL_KEYCHAIN_TIMEOUT_MS =
  DAEMON_CLI_HEAL_KEYCHAIN_WORST_CASE_MS + PARENT_PROCESS_GRACE_MS
export const DAEMON_ACTION_LATCH_TIMEOUT_MS =
  Math.max(DAEMON_START_TIMEOUT_MS, DAEMON_RESTART_TIMEOUT_MS) + 15_000
export const DAEMON_STOP_TIMEOUT_MS = DAEMON_CLI_STOP_WORST_CASE_MS + PARENT_PROCESS_GRACE_MS
export const DAEMON_CLI_UNLOAD_STOP_WORST_CASE_MS =
  DAEMON_CLI_STOP_WORST_CASE_MS + STOP_UNLOAD_BOOTOUT_TIMEOUT_MS + STOP_UNLOAD_POST_WAIT_MS
export const DAEMON_UNLOAD_STOP_TIMEOUT_MS =
  DAEMON_CLI_UNLOAD_STOP_WORST_CASE_MS + PARENT_PROCESS_GRACE_MS

/** Unnamed uninstall runs per-profile Keychain deletes/confirms (5 calls per
 * profile), then the 60 s service sweep budget plus one call in flight plus
 * the confirming global read (SPEC-OPUS 4.5). */
export function daemonUninstallTimeoutMs(profileCount: number): number {
  const safeProfileCount = Math.max(0, Math.floor(profileCount))
  const cliWorstCase = UNINSTALL_BOOTOUT_TIMEOUT_MS + UNINSTALL_PID_WAIT_MS
    + (((safeProfileCount + 1) * UNINSTALL_PER_PROFILE_KEYCHAIN_CALLS) * KEYCHAIN_OPERATION_TIMEOUT_MS)
    + (UNINSTALL_ACTIVE_CONFIRM_EXTRA_CALLS * KEYCHAIN_OPERATION_TIMEOUT_MS)
    + UNINSTALL_KEYCHAIN_SWEEP_BUDGET_MS
    + (UNINSTALL_KEYCHAIN_SWEEP_OVERHEAD_CALLS * KEYCHAIN_OPERATION_TIMEOUT_MS)
    + 1_000
  return cliWorstCase + PARENT_PROCESS_GRACE_MS
}

export function spawnBridgeAgent(
  args: string[],
  extraEnv?: Record<string, string>,
  timeoutOverrideMs?: number,
  onOutputLine?: (line: string) => void,
): Promise<SpawnResult> {
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: process.platform === 'win32'
      ? (process.env['PATH'] ?? '')
      : `/opt/homebrew/bin:/usr/local/bin:${process.env['PATH'] ?? ''}`,
    ...extraEnv,
  }

  // G1: pass BRIDGE_PROFILE to child when set; delete it otherwise to avoid inheriting
  // a stray BRIDGE_PROFILE=dev from the user's login shell and accidentally targeting the dev daemon.
  const profile = process.env['BRIDGE_PROFILE']
  if (profile) {
    childEnv['BRIDGE_PROFILE'] = profile
  } else {
    delete childEnv['BRIDGE_PROFILE']
  }

  // Phase10: Request correlation — generate a UUID so all lifecycle log lines
  // from this desktop-initiated action share a common requestId.
  childEnv['BRIDGE_REQUEST_ID'] = crypto.randomUUID()

  // Ordinary helpers remain short. Lifecycle callers pass their explicit
  // cross-process contract rather than relying on command-name deduction.
  const isRestart = args[0] === 'restart'
  const timeoutMs = timeoutOverrideMs ?? (isRestart ? 45_000 : 20_000)
  if (args[0] === 'auth') {
    // Overwrite, do not inherit: a user's shell may request up to 30s in the
    // standalone CLI, but a desktop child must consume the exact validation
    // bound from which its parent timeout was derived.
    childEnv['BRIDGE_AUTH_VALIDATE_TIMEOUT_MS'] = String(AUTH_VALIDATION_TIMEOUT_MS)
  }
  if (args[0] === 'auth' || args[0] === 'probe-keychain' || args[0] === 'heal-keychain' || args[0] === 'uninstall') {
    childEnv['BRIDGE_KEYCHAIN_OPERATION_TIMEOUT_MS'] = String(KEYCHAIN_OPERATION_TIMEOUT_MS)
  }
  if (timeoutOverrideMs !== undefined) {
    childEnv['BRIDGE_DESKTOP_CHILD_TIMEOUT_MS'] = String(timeoutMs)
    childEnv['BRIDGE_DAEMON_SETTLE_BUDGET_MS'] = String(DAEMON_SETTLE_BUDGET_MS)
  }

  let cmd: string
  let cmdArgs: string[]

  if (app.isPackaged) {
    cmd = path.join(process.resourcesPath, bundledDaemonName())
    cmdArgs = args
  } else {
    // Dev: process.execPath is the Electron binary; ELECTRON_RUN_AS_NODE=1 makes it behave
    // as plain node so the daemon JS runs correctly without spawning an Electron window.
    cmd = process.execPath
    childEnv['ELECTRON_RUN_AS_NODE'] = '1'
    const daemonDist = path.resolve(app.getAppPath(), '..', '..', 'packages', 'daemon', 'dist', 'index.js')
    cmdArgs = [daemonDist, ...args]
  }

  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let stdoutLineBuffer = ''
    let settled = false
    // windowsHide: the CLI is a console program and this app has no console, so
    // without it every lifecycle action would flash a terminal window.
    const child = spawn(cmd, cmdArgs, { env: childEnv, windowsHide: true })

    // Safety: never let a hung child block the caller forever (e.g. a stuck
    // launchctl call would otherwise leave the tray's actionInFlight latch on).
    const killTimer = setTimeout(() => {
      if (settled) return
      child.kill('SIGKILL')
      settled = true
      resolve({ code: null, stdout, stderr: stderr || `bridge-agent timed out after ${timeoutMs / 1000}s` })
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString()
      stdout += text
      if (!onOutputLine) return
      stdoutLineBuffer += text
      let newline = stdoutLineBuffer.indexOf('\n')
      while (newline >= 0) {
        onOutputLine(stdoutLineBuffer.slice(0, newline))
        stdoutLineBuffer = stdoutLineBuffer.slice(newline + 1)
        newline = stdoutLineBuffer.indexOf('\n')
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(killTimer)
      if (onOutputLine && stdoutLineBuffer) onOutputLine(stdoutLineBuffer)
      resolve({ code, stdout, stderr })
    })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(killTimer)
      resolve({ code: null, stdout, stderr: err.message })
    })
  })
}
