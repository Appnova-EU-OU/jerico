/**
 * Windows daemon lifecycle (docs/specs/windows-desktop.md D3/D4).
 *
 * There is no launchd on Windows and v1 deliberately uses no service manager:
 * a detached, windowless supervisor outlives the CLI and owns the daemon
 * child. The desktop app starts the profile on launch.
 *
 * The readiness contract is the macOS one — the daemon writes its lock with a
 * shutdown token and `healthReady`, and the CLI waits on that lock — so the
 * desktop parses the same `start.ok — <reason>` / `already_running` lines.
 *
 * Kept free of start.ts imports that touch launchctl; start.ts imports this
 * module, not the other way round, except for the readiness helpers passed in.
 */
import { spawn, execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, openSync, closeSync, readFileSync, unlinkSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { getAuthFailedFlagPath, getEndpointRejectedFlagPath, getHealthPort, getLockPath, getLogPaths, getSupervisorGatePath, getSupervisorStatePath, getSupervisorStopPath } from '../profile.js'
import { logLifecycle } from '../lifecycle-log.js'
import { probeSupervisor, startSupervisor, stopSupervisor, type SupervisorControl } from '../supervisor/control.js'
import { runReconcile, type ReconcileFacts } from '../supervisor/reconcile.js'
import { claimSupervisorGate, withSupervisorGate } from '../supervisor/gate.js'
import { runSupervisor } from '../supervisor/run.js'
import { atomicWrite, readStopMarker, readSupervisorState, writeStopTombstone } from '../supervisor/state.js'
import { getDaemonEntry } from '../version.js'

const WIN_FORCE_KILL_OUTER_TIMEOUT_MS = 20_000

/**
 * Absolute path of a Windows system tool under %SystemRoot%\\System32, so a PATH entry
 * (or a planted file in the working directory) can never stand in for it.
 */
export function winSystemTool(...parts: string[]): string {
  const root = process.env['SystemRoot'] || process.env['SYSTEMROOT'] || process.env['windir']
  const systemRoot = root && /^[a-z]:[\\/]/i.test(root) ? root : 'C:\\Windows'
  return path.win32.join(systemRoot, 'System32', ...parts)
}
export const winPowerShell = (): string => winSystemTool('WindowsPowerShell', 'v1.0', 'powershell.exe')

export interface WinLockInfo {
  pid: number | null
  shutdownToken: string | null
  startedAt: number | null
  /** Exact Windows FILETIME in 100 ns ticks, stored as a decimal string. */
  processCreatedAt: string | null
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export function isPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (err) {
    // EPERM means it exists but belongs to someone else — alive, not ours to probe.
    return !!(err && typeof err === 'object' && 'code' in err && (err as { code?: string }).code === 'EPERM')
  }
}

export function readWinLock(): WinLockInfo {
  try {
    const raw = JSON.parse(readFileSync(getLockPath(), 'utf8')) as Record<string, unknown>
    const pid = typeof raw['pid'] === 'number' && Number.isInteger(raw['pid']) && raw['pid'] > 0 ? raw['pid'] : null
    const shutdownToken = typeof raw['shutdownToken'] === 'string' ? raw['shutdownToken'] : null
    const startedAt = typeof raw['startedAt'] === 'number' && Number.isFinite(raw['startedAt']) ? raw['startedAt'] : null
    const processCreatedAt = isWindowsFileTime(raw['processCreatedAt']) ? raw['processCreatedAt'] : null
    return { pid, shutdownToken, startedAt, processCreatedAt }
  } catch {
    return { pid: null, shutdownToken: null, startedAt: null, processCreatedAt: null }
  }
}

/** Creation time of a live process, epoch ms, or null if it cannot be read. */
export function winProcessStartMs(pid: number, timeoutMs = 8000): number | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    const out = execFileSync(winPowerShell(), [
      '-NoProfile', '-NonInteractive', '-Command',
      // CIM, not Get-Process: StartTime is $null for SYSTEM/service processes without admin rights.
      `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction Stop).CreationDate.ToUniversalTime().ToString('o')`,
    ], { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    const t = Date.parse(out)
    return Number.isFinite(t) ? t : null
  } catch {
    return null
  }
}

export function isWindowsFileTime(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value)
}

const WIN_DAEMON_PROCESS_TIMEOUT_MS = 8000
// Reaping a killed taskkill is bounded too: helper worst case is 8s + 2s, strictly below the 20s outer
// timeout, so the outer timeout can only fire while PowerShell is wedged before it took the process handle.
const WIN_DAEMON_KILLER_REAP_MS = 2000

/**
 * Script text for querying or terminating a same-user daemon. Both reads use an unrounded FILETIME,
 * so the identity tolerance is zero ticks. Keep the process handle open
 * through taskkill to prevent PID reuse between the comparison and termination.
 */
export function winDaemonProcessScript(pid: number, expectedCreation?: string): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  if (expectedCreation !== undefined && !isWindowsFileTime(expectedCreation)) return null
  // Validated absolute path (SystemRoot checked, PATH entries excluded), single-quote escaped for PowerShell.
  const killerPath = winSystemTool('taskkill.exe').replace(/'/g, "''")
  const action = expectedCreation === undefined
    ? '$creation'
    : `if ($creation -ceq '${expectedCreation}' -and -not $target.HasExited) {
         $killer = Start-Process -FilePath '${killerPath}' -ArgumentList '/PID ${pid} /T /F' -WindowStyle Hidden -PassThru
         try {
           if (-not $killer.WaitForExit(${WIN_DAEMON_PROCESS_TIMEOUT_MS})) {
             try { $killer.Kill() } catch { if (-not $killer.HasExited) { throw } }
             // A killer that outlives its reap window never proves the daemon died: throw -> unverified.
             if (-not $killer.WaitForExit(${WIN_DAEMON_KILLER_REAP_MS})) { throw 'taskkill did not exit after Kill()' }
           }
         } finally {
           $killer.Dispose()
         }
         'verified'
       } else { 'mismatch' }`
  return `
    $ErrorActionPreference = 'Stop'
    $target = [System.Diagnostics.Process]::GetProcessById(${pid})
    try {
      $null = $target.Handle
      $creation = $target.StartTime.ToFileTimeUtc().ToString('D')
      ${action}
    } finally {
      $target.Dispose()
    }
  `
}

function queryWinDaemonProcess(pid: number, expectedCreation?: string): string | null {
  const script = winDaemonProcessScript(pid, expectedCreation)
  if (script === null) return null
  try {
    // On the termination path the helper owns the inner taskkill timeout; the outer one only
    // bounds a wedged PowerShell. Expiry throws, which is reported as "identity unverified":
    // fail closed, nothing is killed on the strength of an unfinished comparison.
    return execFileSync(winPowerShell(), ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: expectedCreation === undefined ? WIN_DAEMON_PROCESS_TIMEOUT_MS : WIN_FORCE_KILL_OUTER_TIMEOUT_MS,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || null
  } catch {
    return null
  }
}

/**
 * Compare-and-kill under the held process handle for a recorded FILETIME. `mismatch`: the pid now belongs to
 * a different process (nothing killed). `unverified`: the helper could not prove identity (nothing killed).
 */
export function winKillIfSameProcess(
  pid: number,
  expectedCreation: string,
  query: (pid: number, expectedCreation: string) => string | null = queryWinDaemonProcess,
): 'verified' | 'mismatch' | 'unverified' {
  if (!Number.isInteger(pid) || pid <= 0 || !isWindowsFileTime(expectedCreation)) return 'unverified'
  const out = query(pid, expectedCreation)
  return out === 'verified' || out === 'mismatch' ? out : 'unverified'
}

/** Script printing `pid=FILETIME` per readable pid, from the same unrounded .NET source the exact compare uses. */
export function winFileTimesScript(pids: readonly number[]): string | null {
  if (pids.length === 0 || pids.length > 256 || !pids.every((pid) => Number.isInteger(pid) && pid > 0)) return null
  return `
    $ErrorActionPreference = 'Continue'
    foreach ($id in @(${pids.join(',')})) {
      try {
        $p = [System.Diagnostics.Process]::GetProcessById($id)
        try { $null = $p.Handle; "$id=$($p.StartTime.ToFileTimeUtc().ToString('D'))" } finally { $p.Dispose() }
      } catch { }
    }
  `
}

export function parseFileTimeLines(output: string, pids: readonly number[]): Map<number, string> {
  const wanted = new Set(pids)
  const found = new Map<number, string>()
  for (const line of output.split(/\r?\n/)) {
    const match = /^([0-9]+)=([0-9]+)$/.exec(line.trim())
    if (!match) continue
    const pid = Number(match[1])
    if (wanted.has(pid) && isWindowsFileTime(match[2])) found.set(pid, match[2])
  }
  return found
}

/** Asynchronous batch read: never blocks the spawn path. Rejects on PowerShell failure (callers treat it as "no identity"). */
export function winFileTimesAsync(pids: readonly number[]): Promise<Map<number, string>> {
  const script = winFileTimesScript(pids)
  if (script === null) return Promise.resolve(new Map())
  return new Promise((resolve, reject) => {
    execFile(winPowerShell(), ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', timeout: WIN_DAEMON_PROCESS_TIMEOUT_MS, windowsHide: true,
    }, (error, stdout) => { if (error) reject(error); else resolve(parseFileTimeLines(String(stdout), pids)) })
  })
}

export function winDaemonCreationTime(pid: number): string | null {
  const creation = queryWinDaemonProcess(pid)
  return isWindowsFileTime(creation) ? creation : null
}

/** Legacy wall-clock check used for PTY manifests and non-destructive start admission. */
export function pidIsOriginalProcess(pid: number, claimedStartMs: number | null, slackMs = 5000, failClosed = false): boolean {
  if (claimedStartMs === null) return !failClosed
  const actual = winProcessStartMs(pid)
  if (actual === null) return !failClosed
  return actual <= claimedStartMs + slackMs
}

/** True when whatever listens on the health port answers /health like a Jerico daemon.
 *  A hung daemon fails this too, which is why a lock-derived PID has its own proof. */
export function healthLooksLikeDaemon(port: number): boolean {
  try {
    const out = execFileSync(winSystemTool('curl.exe'), ['-sS', '--max-time', '3', `http://127.0.0.1:${port}/health`], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true,
    })
    const body = JSON.parse(out) as Record<string, unknown>
    return typeof body['healthReady'] === 'boolean' && typeof body['version'] === 'string' && Array.isArray(body['agentIds'])
  } catch {
    return false
  }
}

/** A live lock candidate for startup checks and the authenticated shutdown RPC. */
function liveLockCandidate(lock: WinLockInfo): number | null {
  if (!lock.pid || !isPidAlive(lock.pid)) return null
  // The daemon runs as the same non-elevated user as this CLI, so a holder this user cannot even
  // signal (EPERM: SYSTEM, a service, an elevated process) is a reused PID, never our daemon.
  try { process.kill(lock.pid, 0) } catch (err) {
    if (err && typeof err === 'object' && (err as { code?: string }).code === 'EPERM') {
      logLifecycle('lifecycle.lock.pid_reused', { pid: lock.pid, reason: 'eperm' }, 'cli')
      return null
    }
  }
  if (lock.processCreatedAt === null) return lock.pid
  const actual = winDaemonCreationTime(lock.pid)
  if (actual === null || actual === lock.processCreatedAt) return lock.pid
  logLifecycle('lifecycle.lock.pid_reused', { pid: lock.pid }, 'cli')
  return null
}

/** PID listening on the health port, from `netstat -ano`. The lock can be gone
 *  while the daemon still holds the port; the listener always knows where it is. */
export function pidListeningOnPort(port: number): number | null {
  try {
    const out = execFileSync(winSystemTool('NETSTAT.EXE'), ['-ano', '-p', 'TCP'], { encoding: 'utf8', stdio: 'pipe', timeout: 5000, windowsHide: true })
    for (const line of out.split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/)
      // Proto  Local Address  Foreign Address  State  PID
      // The State word is localized ("ABHÖREN", "ÉCOUTE"...), so a listener is recognized by its
      // foreign address instead: a listening socket has no peer, shown as 0.0.0.0:0.
      if (cols.length < 5 || cols[0] !== 'TCP' || !/^(0\.0\.0\.0|\[::\]|\*):0$/.test(cols[2] ?? '')) continue
      // The daemon binds loopback; another interface's listener on the same number does not conflict.
      const local = cols[1] ?? ''
      if (local !== `127.0.0.1:${port}` && local !== `0.0.0.0:${port}` && local !== `[::]:${port}`) continue
      const pid = parseInt(cols[4] ?? '', 10)
      if (Number.isFinite(pid) && pid > 0) return pid
    }
  } catch { /* netstat unavailable — nothing proven */ }
  return null
}

/** argv to run this same install as the daemon. A pkg binary is its own entry;
 *  a JS install runs the entry under the current Node (or Electron-as-Node). */
export function daemonCommand(daemonEntry: string, mode: 'start' | '__supervise' = 'start'): { cmd: string; args: string[] } {
  const isPkg = (process as { pkg?: unknown }).pkg !== undefined
  const profile = process.env['BRIDGE_PROFILE']
  const profileArgs = profile ? ['--profile', profile] : []
  if (isPkg || path.resolve(daemonEntry) === path.resolve(process.execPath)) {
    return { cmd: process.execPath, args: [...profileArgs, mode] }
  }
  return { cmd: process.execPath, args: [daemonEntry, ...profileArgs, mode] }
}

/**
 * Spawn the daemon as a hidden, independent process.
 *
 * `detached` is required, not optional: libuv puts every non-detached child in
 * a job object created with KILL_ON_JOB_CLOSE, so the daemon died the moment
 * the CLI that started it exited (measured, including from a WMI-created CLI
 * outside any other job). Detached means DETACHED_PROCESS — the daemon has no
 * console — so every console program it later starts would get a visible
 * window of its own; hideChildConsoles() below closes that.
 */
function spawnWinProcess(daemonEntry: string, mode: 'start' | '__supervise', owner?: string) {
  const { out, err } = getLogPaths()
  mkdirSync(path.dirname(out), { recursive: true })
  const outFd = openSync(out, 'a')
  let errFd: number | undefined
  const { cmd, args } = daemonCommand(daemonEntry, mode)
  try {
    errFd = openSync(err, 'a')
    const env: NodeJS.ProcessEnv = { ...process.env, PKG_EXECPATH: '' }
    delete env['BRIDGE_DAEMON']
    delete env['BRIDGE_SUPERVISOR_OWNER']
    if (mode === 'start') env['BRIDGE_DAEMON'] = '1'
    if (owner) env['BRIDGE_SUPERVISOR_OWNER'] = owner
    const child = spawn(cmd, args, {
      // Defining PKG_EXECPATH keeps pkg's spawn patch from setting a bootstrap
      // marker that would make the child treat its first argument as a script.
      env,
      stdio: ['ignore', outFd, errFd],
      windowsHide: true,
      detached: true,
    })
    child.on('error', error => logLifecycle('lifecycle.start.win_spawn_error', { mode, error: String(error) }, 'cli'))
    logLifecycle('lifecycle.start.win_spawned', { pid: child.pid ?? null, cmd, args }, 'cli')
    return child
  } finally {
    closeSync(outFd)
    if (errFd !== undefined) closeSync(errFd)
  }
}

export function readWinSupervisorState() {
  return readSupervisorState(getSupervisorStatePath())
}

const winSupervisorControl: SupervisorControl = {
  readState: readWinSupervisorState,
  isAlive: isPidAlive,
  creationTime: winProcessStartMs,
  now: Date.now,
  sleep: sleepSync,
  clearMarker: () => rmSync(getSupervisorStopPath(), { force: true }),
  writeMarker: (nonce, purge) => {
    const file = getSupervisorStopPath()
    const retainPurge = readStopMarker(file, nonce)?.purge
    atomicWrite(file, nonce + (purge || retainPurge ? '\npurge=1\n' : '\n'))
  },
  // No live supervisor received the marker: record the stop in the state file itself (the caller holds the gate).
  markStopped: previous => writeStopTombstone(getSupervisorStatePath(), previous),
}

/** The launch path shared by `start` and `__reconcile`; the caller holds the supervisor gate as `owner`. */
function startSupervisorUnderGate(daemonEntry: string, owner: string) {
  return startSupervisor(winSupervisorControl, () => {
    const child = spawnWinProcess(daemonEntry, '__supervise', owner)
    child.unref()
    return child.pid ?? null
  }, () => {
    const lock = readWinLock()
    const pid = lock.shutdownToken ? liveLockCandidate(lock) : null
    if (pid && (lock.processCreatedAt !== null || pidIsOriginalProcess(pid, lock.startedAt))) return 'already_running'
    const portHolder = pidListeningOnPort(getHealthPort())
    return portHolder ? `health_port_in_use: pid ${portHolder} already listens on the health port` : null
  })
}

export function startWinSupervisor(daemonEntry: string) {
  try {
    const result = withSupervisorGate(getSupervisorGatePath(), winSupervisorControl, owner => startSupervisorUnderGate(daemonEntry, owner))
    return result ?? { kind: 'failed', reason: 'supervisor_unconfirmed' } as const
  } catch (err) {
    logLifecycle('lifecycle.start.win_supervisor_failed', { error: String(err) }, 'cli')
    return { kind: 'failed', reason: 'supervisor_unconfirmed' } as const
  }
}

/** Observed daemon state for reconcile: up when the lock names a live daemon or anything already holds the health port. */
function observeWinDaemon(): 'up' | 'down' {
  const lock = readWinLock()
  const pid = lock.shutdownToken ? liveLockCandidate(lock) : null
  if (pid) return 'up'
  return pidListeningOnPort(getHealthPort()) ? 'up' : 'down'
}

function collectReconcileFacts(): ReconcileFacts {
  const state = readWinSupervisorState()
  const probe = probeSupervisor(winSupervisorControl, state)
  return {
    state,
    supervisor: probe.kind,
    stopMarker: existsSync(getSupervisorStopPath()),
    authFailedFlag: existsSync(getAuthFailedFlagPath()),
    endpointRejectedFlag: existsSync(getEndpointRejectedFlagPath()),
    daemon: observeWinDaemon(),
  }
}

/** Hidden `__reconcile`: respawn a lost supervisor only when the daemon is down (see supervisor/reconcile.ts). */
export function reconcileWinSupervisor(daemonEntry: string) {
  return runReconcile({
    gate: run => withSupervisorGate(getSupervisorGatePath(), winSupervisorControl, run),
    facts: collectReconcileFacts,
    start: owner => startSupervisorUnderGate(daemonEntry, owner),
    log: (event, data) => logLifecycle(event, data ?? {}, 'cli'),
  })
}

/** Machine-readable single line for the desktop: `reconcile.ok — respawned` or `reconcile.skip — <why>`. */
export function runWindowsReconcile(): void {
  const result = reconcileWinSupervisor(getDaemonEntry())
  if (result.outcome === 'respawned') console.log('reconcile.ok — respawned')
  else if (result.outcome === 'skipped') console.log(`reconcile.skip — ${result.why}`)
  else {
    console.log(`reconcile.failed — ${result.why}`)
    process.exitCode = 75 // EX_TEMPFAIL: nothing was changed that a retry could not redo
  }
}

export async function runWindowsSupervisor(): Promise<void> {
  try {
    const startedAt = winProcessStartMs(process.pid)
    if (startedAt === null) throw new Error('Windows supervisor startup identity could not be verified')
    const daemonEntry = getDaemonEntry()
    const releaseGate = claimSupervisorGate(getSupervisorGatePath(), process.env['BRIDGE_SUPERVISOR_OWNER'])
    let runner: ReturnType<typeof runSupervisor>
    try {
      runner = runSupervisor({
        identity: { pid: process.pid, startedAt, nonce: randomUUID() },
        spawnChild: () => {
          const child = spawnWinProcess(daemonEntry, 'start')
          if (!child.pid) throw new Error('Windows daemon child could not be created')
          return { pid: child.pid, onExit: callback => { child.once('exit', callback) } }
        },
      })
    } finally {
      try { releaseGate() } catch (err) {
        logLifecycle('lifecycle.start.win_supervisor_gate_release_failed', { error: String(err) }, 'cli')
      }
    }
    await runner.done
  } catch (err) {
    console.error('[bridge] supervisor.failed —', err)
    process.exitCode = 1
  }
}

export interface WinStopOptions {
  purge?: boolean
}

export interface WinStopResult {
  ok: boolean
  reason: string
}

function waitForExit(pid: number, budgetMs: number): boolean {
  const deadline = Date.now() + budgetMs
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true
    sleepSync(200)
  }
  return !isPidAlive(pid)
}

export function portPidMatchesProfile(portPid: number, lockPid: number | null): boolean {
  return lockPid !== null && portPid === lockPid
}

/**
 * Stop on Windows:
 *   1. POST /shutdown?token — the daemon kills its agents and exits 0.
 *   2. taskkill /T /F — the tree, so ConPTY children go with it (the macOS
 *      equivalent is SIGKILL of the process group). There is no SIGTERM step:
 *      on Windows process.kill(pid, 'SIGTERM') is already TerminateProcess.
 */
export function winStopDaemon(opts?: WinStopOptions): WinStopResult {
  let attempted = false
  const stop = () => {
    attempted = true
    return stopSupervisor(winSupervisorControl, () => stopWinDaemonChild(opts), opts?.purge)
  }
  try {
    const result = withSupervisorGate(getSupervisorGatePath(), winSupervisorControl, stop)
    if (result) return result
  } catch (err) {
    logLifecycle('lifecycle.stop.win_supervisor_failed', { error: String(err) }, 'cli')
  }
  // A busy or unwritable gate cannot suppress the bounded stop and fallback
  // check, but this caller cannot certify quiescence without admission.
  if (!attempted) {
    try { stop() } catch (err) {
      logLifecycle('lifecycle.stop.win_fallback_failed', { error: String(err) }, 'cli')
    }
  }
  return { ok: false, reason: 'supervisor_unconfirmed' }
}

function stopWinDaemonChild(opts?: WinStopOptions): WinStopResult {
  const port = getHealthPort()
  const lockPath = getLockPath()
  const lock = readWinLock()
  let pid = liveLockCandidate(lock)
  if (!pid) {
    pid = pidListeningOnPort(port)
    if (pid) {
      logLifecycle('lifecycle.stop.pid_from_port', { pid, port }, 'cli')
      // The health port can collide with another profile. A health response is not identity.
      if (!portPidMatchesProfile(pid, lock.pid) || liveLockCandidate(lock) !== pid || !healthLooksLikeDaemon(port)) {
        logLifecycle('lifecycle.stop.port_held_by_foreign_process', { pid, port }, 'cli')
        // Also what a hung daemon with no usable lock looks like: stop it by hand (pid in the log line above).
        return { ok: false, reason: `port_held_by_foreign_process: pid ${pid} could not be verified as this profile` }
      }
    }
  }

  if (!pid) {
    if (existsSync(lockPath)) { try { unlinkSync(lockPath) } catch { /* best effort */ } }
    logLifecycle('lifecycle.stop.not_running', {}, 'cli')
    return { ok: true, reason: 'not_running' }
  }

  if (lock.shutdownToken && lock.pid === pid) {
    try {
      const url = `http://127.0.0.1:${port}/shutdown?token=${encodeURIComponent(lock.shutdownToken)}${opts?.purge ? '&purge=1' : ''}`
      execFileSync(winSystemTool('curl.exe'), ['-fsS', '-X', 'POST', '-o', 'NUL', '--max-time', '5', url], { stdio: 'pipe', timeout: 7000, windowsHide: true })
      logLifecycle('lifecycle.stop.shutdown_rpc_sent', { pid, purge: !!opts?.purge }, 'cli')
    } catch {
      logLifecycle('lifecycle.stop.shutdown_rpc_failed', { pid, purge: !!opts?.purge }, 'cli')
    }
  }

  if (!waitForExit(pid, 6000)) {
    const verified = lock.processCreatedAt !== null && queryWinDaemonProcess(pid, lock.processCreatedAt) === 'verified'
    if (verified) {
      logLifecycle('lifecycle.stop.taskkill', { pid }, 'cli')
      waitForExit(pid, 3000)
    } else if (isPidAlive(pid)) {
      logLifecycle('lifecycle.stop.taskkill_refused_unverified', { pid }, 'cli')
      return { ok: false, reason: 'daemon identity could not be verified before force-kill' }
    }
  }

  if (isPidAlive(pid)) {
    logLifecycle('lifecycle.stop.did_not_exit', { pid }, 'cli')
    return { ok: false, reason: 'daemon did not exit after shutdown RPC and taskkill' }
  }
  if (existsSync(lockPath)) { try { unlinkSync(lockPath) } catch { /* best effort */ } }
  logLifecycle('lifecycle.stop.complete', {}, 'cli')
  return { ok: true, reason: 'stopped' }
}

type AnyFn = (...args: unknown[]) => unknown

/** Force `windowsHide: true` into a child_process call's options. An explicit
 *  `false` is overridden too: the MCP SDK's stdio transport passes
 *  `windowsHide: false` outside Electron, which gave codegraph a visible console — and closing that
 *  window killed codegraph, the supervisor respawned it, and a new window opened.
 *  Handles every overload: (cmd), (cmd, args), (cmd, opts), (cmd, args, opts),
 *  and the callback forms of exec/execFile. */
export function withWindowsHide(args: unknown[]): unknown[] {
  const a = [...args]
  for (let i = 1; i < a.length; i++) {
    const v = a[i]
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if ((v as { windowsHide?: unknown }).windowsHide !== true) a[i] = { ...(v as object), windowsHide: true }
      return a
    }
  }
  const at = Array.isArray(a[1]) ? 2 : 1
  if (a[at] === undefined || a[at] === null) a[at] = { windowsHide: true }
  else a.splice(at, 0, { windowsHide: true })
  return a
}

let consolesHidden = false

/**
 * A process without a console (the detached daemon) that starts a console
 * program gets a NEW, visible console window for it — one flash per `git`,
 * `where` or `netstat`. CREATE_NO_WINDOW (Node's windowsHide) gives the child a
 * console nobody sees instead. Patching the module object covers every call
 * site: the bundle is CJS, so each call reads the property at call time.
 * ConPTY panels are unaffected — they get their pseudoconsole from node-pty.
 */
export function hideChildConsoles(): void {
  if (process.platform !== 'win32' || consolesHidden) return
  consolesHidden = true
  // The real module object, not an ESM namespace: esbuild's namespace wrapper
  // exposes getter-only properties, and every bundled call site reads through
  // to this object.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const cp = require('node:child_process') as Record<string, AnyFn>
  for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
    const original = cp[name]
    if (typeof original !== 'function') continue
    try {
      cp[name] = function patched(this: unknown, ...args: unknown[]) {
        return original.apply(this, withWindowsHide(args))
      } as AnyFn
    } catch { /* non-writable binding — leave it */ }
  }
}
