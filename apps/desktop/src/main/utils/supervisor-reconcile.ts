/**
 * Windows only: ask `bridge-agent __reconcile` to respawn a LOST supervisor (PR #773 follow-up item 1).
 *
 * The daemon-side decision is exact (CIM creation-time probe `winProcessStartMs`, gate, never overriding a stop). This trigger only
 * decides WHEN to ask: after the health poller's own two-tick red hold, with a cheap pre-filter, a grace for
 * a live supervisor pid (it may simply be in restart backoff) and a rate cap so a wrong guess costs at most
 * three subprocesses per ten minutes. Pure and injectable: no Electron, no fs, no timers.
 */
export interface SupervisorFileState {
  pid: number
  desired: string
  childPid: number | null
  lastDecision: { kind?: string } | null
}

export interface ReconcilerDeps {
  platform: NodeJS.Platform
  now(): number
  /** supervisor.json for the active profile, or null when absent/unreadable. */
  readState(): SupervisorFileState | null
  isPidAlive(pid: number): boolean
  stopMarkerExists(): boolean
  authFailedFlag(): boolean
  endpointRejectedFlag(): boolean
  /** A start/stop this app launched is in flight. */
  isBusy(): boolean
  /** Runs `bridge-agent __reconcile`. */
  run(): Promise<{ code: number | null; stdout: string; stderr: string }>
  log(event: string, detail: string, level?: '' | 'warn' | 'bad'): void
}

export const RECONCILE_MAX_ATTEMPTS = 3
export const RECONCILE_WINDOW_MS = 10 * 60_000
/** The supervisor's own backoff tops out at 30 s; a pid that is alive gets longer than that before we ask. */
export const RECONCILE_LIVE_PID_GRACE_MS = 90_000
/** Minimum spacing between two reconcile runs of ANY outcome (a skip costs a subprocess too). */
export const RECONCILE_MIN_SPACING_MS = 30_000

/** Consecutive skips with one reason back off: 30 s spacing, then 60, 120, 240 and a cap of 300 s. */
export const RECONCILE_BACKOFF_CAP_MS = 300_000
/** Longest stderr excerpt put in a one-line event (the CLI is ours, but never echo unbounded output). */
const STDERR_EXCERPT_MAX = 200

export function reconcileBackoffMs(skipStreak: number): number {
  if (skipStreak <= 0) return RECONCILE_MIN_SPACING_MS
  return Math.min(RECONCILE_MIN_SPACING_MS * 2 ** skipStreak, RECONCILE_BACKOFF_CAP_MS)
}

export interface SupervisorReconciler {
  /** Feed every post-hold health reading; only `red` can act. */
  onResult(state: 'green' | 'yellow' | 'red'): void
}

export function createSupervisorReconciler(deps: ReconcilerDeps): SupervisorReconciler {
  let redSince: number | null = null
  let inFlight = false
  /** REAL attempts only: a run whose CLI outcome was `respawned` or `failed`. */
  let attempts: number[] = []
  let exhaustedLogged = false
  let lastRunAt: number | null = null
  let lastPid: number | null = null
  /** Consecutive runs that ended as a skip / could-not-run with the same reason, and that reason. */
  let skipStreak = 0
  let skipReason: string | null = null

  function resetBackoff() { skipStreak = 0; skipReason = null }

  function pending(state: SupervisorFileState | null): boolean {
    if (!state) return false
    if (state.desired !== 'running') return false
    if (state.lastDecision !== null && state.lastDecision.kind !== 'restart') return false
    if (deps.stopMarkerExists() || deps.authFailedFlag() || deps.endpointRejectedFlag()) return false
    // A live pid may be a healthy supervisor between restarts (or a recycled pid the daemon will sort out
    // exactly); only ask once the red has outlasted its backoff.
    if (deps.isPidAlive(state.pid) && deps.now() - (redSince ?? deps.now()) < RECONCILE_LIVE_PID_GRACE_MS) return false
    return true
  }

  return {
    onResult(state) {
      if (deps.platform !== 'win32') return
      if (state !== 'red') { redSince = null; resetBackoff(); return }
      if (redSince === null) redSince = deps.now()

      let file: SupervisorFileState | null
      try { file = deps.readState() } catch { file = null }
      // A different supervisor pid is a fresh supervisor: it gets its own grace to bring the daemon up.
      if (file && lastPid !== null && file.pid !== lastPid) { redSince = deps.now(); resetBackoff() }
      if (file) lastPid = file.pid

      if (inFlight || deps.isBusy() || !pending(file)) return

      const now = deps.now()
      // A wall clock stepped backwards must not block reconciliation until it catches up: clamp stamps from the "future".
      if (lastRunAt !== null && lastRunAt > now) lastRunAt = now
      attempts = attempts.map((t) => Math.min(t, now))
      if (lastRunAt !== null && now - lastRunAt < Math.max(RECONCILE_MIN_SPACING_MS, reconcileBackoffMs(skipStreak))) return
      attempts = attempts.filter((t) => now - t < RECONCILE_WINDOW_MS)
      if (attempts.length >= RECONCILE_MAX_ATTEMPTS) {
        if (!exhaustedLogged) {
          exhaustedLogged = true
          deps.log('supervisor.reconcile.exhausted', `${String(RECONCILE_MAX_ATTEMPTS)} attempts in ${String(RECONCILE_WINDOW_MS / 60_000)} min did not bring the daemon back; use Start daemon`, 'warn')
        }
        return
      }
      exhaustedLogged = false
      lastRunAt = now
      inFlight = true
      void deps.run().then(
        (result) => {
          if (result.code === null) {
            // Spawn error or timeout: the CLI never produced a verdict. Refunded, but it backs off like a skip.
            const excerpt = result.stderr.trim().replace(/\s+/g, ' ').slice(0, STDERR_EXCERPT_MAX)
            const reason = 'could_not_run'
            if (skipReason !== reason) deps.log('supervisor.reconcile', `could not run bridge-agent __reconcile${excerpt ? `: ${excerpt}` : ''}`, 'warn')
            skipReason = reason; skipStreak++
            return
          }
          const line = result.stdout.trim().split(/\r?\n/).pop() ?? ''
          const failed = result.code !== 0 || line.startsWith('reconcile.failed')
          const respawned = !failed && line.startsWith('reconcile.ok')
          if (failed || respawned) {
            deps.log('supervisor.reconcile', line || `exit ${String(result.code)}`, failed ? 'warn' : '')
            attempts.push(deps.now())
            resetBackoff()
            // A respawned supervisor starts a new backoff: do not judge its daemon before the grace has passed.
            if (respawned) redSince = deps.now()
            return
          }
          // `reconcile.skip` (supervisor_live, daemon_up, ...) is refunded; log only a first or changed reason.
          const reason = line || `exit ${String(result.code)}`
          if (skipReason !== reason) deps.log('supervisor.reconcile', reason, '')
          skipReason = reason; skipStreak++
        },
        (err: unknown) => {
          const reason = 'could_not_run'
          if (skipReason !== reason) deps.log('supervisor.reconcile', `could not run bridge-agent __reconcile${err instanceof Error && err.message ? `: ${err.message.slice(0, STDERR_EXCERPT_MAX)}` : ''}`, 'warn')
          skipReason = reason; skipStreak++
        },
      ).finally(() => { inFlight = false })
    },
  }
}
