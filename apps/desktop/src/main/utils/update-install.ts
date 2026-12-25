/**
 * The Windows install gate: the NSIS installer cannot replace bridge-agent.exe while anything runs
 * from it, so quitAndInstall is reached only after the daemon is proven stopped. Free of Electron
 * imports so every failure path can be driven from a test (scripts/update-install.test.mts).
 */
import { execFile } from 'node:child_process'

export interface StopResult {
  code: number | null
  stdout: string
  stderr: string
}

/** How long a daemon that reported a clean stop gets to actually release its port and image. */
const RELEASE_BUDGET_MS = 15_000
const RELEASE_POLL_MS = 500
/** lifecycle.stop() has its own timeout. This outer bound exists so a hook that never settles cannot hold the install state forever. */
export const INSTALL_HOOK_TIMEOUT_MS = 90_000

export interface DaemonStopProof {
  stop(): Promise<StopResult>
  /** True while this profile's daemon still answers on its health port. */
  stillAnswering(): Promise<boolean>
  /** PIDs still running from the image the installer must replace. Throws if that cannot be read. */
  imageHolders(): Promise<number[]>
  releaseBudgetMs?: number
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

/** Resolves only when the daemon stopped and nothing holds the image. Anything else rejects. */
export async function stopDaemonVerified(proof: DaemonStopProof): Promise<void> {
  const result = await proof.stop()
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim().split(/\r?\n/).pop()
    throw new Error(`The Jerico daemon did not stop (exit ${result.code ?? 'timeout'})${detail ? `: ${detail}` : ''}`)
  }
  const now = proof.now ?? Date.now
  const sleep = proof.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const deadline = now() + (proof.releaseBudgetMs ?? RELEASE_BUDGET_MS)
  for (;;) {
    const answering = await proof.stillAnswering()
    const holders = await proof.imageHolders()
    if (!answering && holders.length === 0) return
    if (now() >= deadline) {
      throw new Error(holders.length > 0
        ? `Other Jerico processes are still running from this install (PID ${holders.join(', ')}). Close them, then retry the update.`
        : 'The Jerico daemon reported a clean stop but is still answering on its health port.')
    }
    await sleep(proof.pollMs ?? RELEASE_POLL_MS)
  }
}

/** Parses the inventory below: one `pid<TAB>path` line per process with this image name. An empty path is a process whose image could not be read. */
export function parseImageHolders(output: string, exePath: string): number[] {
  const target = exePath.toLowerCase()
  const holders: number[] = []
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue
    const [pid, image = ''] = line.split('\t')
    const parsed = Number(pid)
    if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`unreadable process inventory line: ${line}`)
    if (image.trim().toLowerCase() === target) holders.push(parsed)
  }
  return holders
}

/**
 * Which processes run from exactly `exePath`. Same-named daemons from another install are not holders.
 * An unreadable image is not counted either: this runs as the user, who can read their own daemons'
 * paths, so such a process belongs to someone else, and the installer's lock check is the backstop.
 */
export function findImageHolders(exePath: string, timeoutMs = 15_000): Promise<number[]> {
  const name = exePath.split(/[\\/]/).pop()!.replace(/'/g, "''")
  const script = `Get-CimInstance Win32_Process -Filter "Name='${name}'" -ErrorAction Stop | ForEach-Object { "$($_.ProcessId)\`t$($_.ExecutablePath)" }`
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true },
      (err, stdout) => {
        if (err) {
          reject(new Error(`Could not verify that the Jerico daemon stopped: ${err.message}`))
          return
        }
        try { resolve(parseImageHolders(stdout, exePath)) } catch (parseErr) { reject(parseErr) }
      })
  })
}

export interface GuardedInstall {
  beforeInstall(): Promise<unknown>
  quitAndInstall(): void
  setInstallRequested(requested: boolean): void
  /** electron-updater's autoInstallOnAppQuit: its quit handler installs on any later app.quit() and never sees this guard. */
  setAutoInstallOnQuit(enabled: boolean): void
  /** Show the user why nothing was installed. */
  onBlocked(message: string): void
  /** The user chose Quit while the stop was in flight, so the install must not start after all. */
  isCancelled?(): boolean
  onCancelled?(): void
  hookTimeoutMs?: number
}

function withTimeout(work: Promise<unknown>, ms: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Stopping the Jerico daemon did not finish within ${Math.round(ms / 1000)} seconds.`)), ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

/**
 * Never rejects: a failure ends here, with the request rolled back and the user told, so retry stays possible.
 *
 * The request and auto-install are both off until the proof exists. So a Quit during the stop gets the
 * ordinary active-panel prompt and cannot install, and they turn on only for the quitAndInstall that follows.
 */
export async function runGuardedInstall(install: GuardedInstall): Promise<boolean> {
  install.setAutoInstallOnQuit(false)
  const rollBack = () => {
    // Left set, either one would turn a later plain Quit into an install nobody proved safe.
    install.setInstallRequested(false)
    install.setAutoInstallOnQuit(false)
  }
  try {
    await withTimeout(Promise.resolve().then(() => install.beforeInstall()), install.hookTimeoutMs ?? INSTALL_HOOK_TIMEOUT_MS)
    if (install.isCancelled?.()) {
      rollBack()
      install.onCancelled?.()
      return false
    }
    install.setInstallRequested(true)
    install.setAutoInstallOnQuit(true)
    install.quitAndInstall()
    return true
  } catch (err) {
    rollBack()
    if (install.isCancelled?.()) install.onCancelled?.()
    else install.onBlocked(err instanceof Error ? err.message : String(err))
    return false
  }
}

/** How long a Windows Quit waits for the daemon stop. The quit goes ahead either way. */
export const QUIT_STOP_BUDGET_MS = 8_000

/**
 * The daemon stop for an ordinary Windows Quit. Never rejects and never outlasts the budget, because a
 * quit must not hang. Without a clean exit in time, `onUnproven` runs before this resolves, so the
 * caller can refuse install-on-quit before the quit proceeds: the installer's helper would otherwise
 * force-kill what the app could not stop.
 */
export async function stopDaemonForQuit(
  stop: () => Promise<StopResult>,
  onUnproven: () => void,
  budgetMs = QUIT_STOP_BUDGET_MS,
): Promise<boolean> {
  try {
    const result = await withTimeout(Promise.resolve().then(stop), budgetMs) as StopResult
    if (result.code === 0) return true
    console.warn(`[jerico-desktop] daemon stop exited ${result.code ?? 'by timeout'}: not installing on quit`)
  } catch (err) {
    console.warn('[jerico-desktop] daemon stop failed or timed out: not installing on quit:', err instanceof Error ? err.message : String(err))
  }
  onUnproven()
  return false
}

export interface InstallGateDeps {
  beforeInstall(): Promise<unknown>
  quitAndInstall(): void
  setInstallRequested(requested: boolean): void
  setAutoInstallOnQuit(enabled: boolean): void
  onBlocked(message: string): void
  onCancelled(): void
  hookTimeoutMs?: number
}

export interface InstallGate {
  /** Runs one guarded attempt. A second call while one is in flight joins it. */
  start(): Promise<void>
  /** False while an attempt is in flight or after one failed, until an explicit attempt reaches quitAndInstall. */
  mayInstallOnQuit(): boolean
  /** The user chose Quit: an attempt still proving the stop must not install when it finishes. */
  cancelForQuit(): void
  /** A stop failed outside any attempt. Same refusal as a blocked attempt, so a later download cannot undo it. */
  disableInstallOnQuit(): void
  /**
   * Call from the updater's error event. True when the error came from inside quitAndInstall: electron-updater
   * reports a missing installer that way and returns normally, so the app stays up and the attempt has failed.
   * Decided by the attempt, not by the updater phase, which a concurrent check can overwrite.
   */
  failIfInvoking(message: string): boolean
}

export function createInstallGate(deps: InstallGateDeps): InstallGate {
  let attempt: Promise<void> | null = null
  let blocked = false
  let cancelled = false
  let invoking = false

  const onBlocked = (message: string) => {
    blocked = true
    deps.onBlocked(message)
  }

  return {
    start() {
      if (attempt) return attempt
      cancelled = false
      attempt = runGuardedInstall({
        beforeInstall: deps.beforeInstall,
        setInstallRequested: deps.setInstallRequested,
        setAutoInstallOnQuit: deps.setAutoInstallOnQuit,
        quitAndInstall: () => {
          blocked = false
          invoking = true
          try { deps.quitAndInstall() } finally { invoking = false }
        },
        onBlocked,
        isCancelled: () => cancelled,
        onCancelled: () => {
          blocked = true
          deps.onCancelled()
        },
        hookTimeoutMs: deps.hookTimeoutMs,
      }).then(() => undefined).finally(() => { attempt = null })
      return attempt
    },
    mayInstallOnQuit: () => !blocked && attempt === null,
    cancelForQuit() {
      if (attempt) cancelled = true
    },
    disableInstallOnQuit() {
      blocked = true
      deps.setAutoInstallOnQuit(false)
    },
    failIfInvoking(message) {
      if (!invoking) return false
      deps.setInstallRequested(false)
      deps.setAutoInstallOnQuit(false)
      onBlocked(message)
      return true
    },
  }
}
