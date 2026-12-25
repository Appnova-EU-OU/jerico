import { logLifecycle } from '../lifecycle-log.js'
import type { SupervisorState } from './state.js'

const SUPERVISOR_WAIT_MS = 15_000
const POLL_MS = 200
const CREATION_PROBE_MS = 2000 // CIM/PowerShell needs far more than one poll tick
// After a successful daemon fallback kill, give the supervisor this long to notice its child died and exit.
const POST_FALLBACK_WAIT_MS = 3_000

export interface SupervisorControl {
  readState(): SupervisorState | null
  isAlive(pid: number): boolean
  creationTime(pid: number, timeoutMs?: number): number | null
  now(): number
  sleep(ms: number): void
  clearMarker(): void
  writeMarker(nonce: string, purge: boolean): void
  /**
   * Record an explicit stop when there is no live supervisor to receive the marker. Without it the state file
   * would keep saying `running`, and the desktop reconciler would restart what the user just stopped.
   */
  markStopped(previous: SupervisorState): void
}

export type SupervisorProbe =
  | { kind: 'absent' }
  | { kind: 'unconfirmed' }
  | { kind: 'live'; state: SupervisorState }

export function probeSupervisor(control: SupervisorControl, state = control.readState()): SupervisorProbe {
  if (!state || !control.isAlive(state.pid)) return { kind: 'absent' }
  const actual = control.creationTime(state.pid)
  if (actual === null) return control.isAlive(state.pid) ? { kind: 'unconfirmed' } : { kind: 'absent' }
  return actual === state.startedAt ? { kind: 'live', state } : { kind: 'absent' }
}

type SupervisorStart =
  | { kind: 'existing' | 'spawned'; state: SupervisorState }
  | { kind: 'legacy' }
  | { kind: 'failed'; reason: string }

export function startSupervisor(
  control: SupervisorControl,
  spawn: () => number | null,
  checkLegacyDaemon: () => string | null = () => null,
): SupervisorStart {
  const previous = control.readState()
  const before = probeSupervisor(control, previous)
  if (before.kind === 'live') return { kind: 'existing', state: before.state }
  if (before.kind === 'unconfirmed') return { kind: 'failed', reason: 'supervisor_unconfirmed' }
  const legacy = checkLegacyDaemon()
  if (legacy === 'already_running') return { kind: 'legacy' }
  if (legacy) return { kind: 'failed', reason: legacy }
  control.clearMarker()
  const pid = spawn()
  if (!pid) return { kind: 'failed', reason: 'spawn_failed: the supervisor process could not be created' }

  // Publish before releasing the CLI gate so a concurrent stop can address this nonce.
  const deadline = control.now() + SUPERVISOR_WAIT_MS
  while (control.isAlive(pid)) {
    const state = control.readState()
    if (state?.pid === pid && state.nonce !== previous?.nonce) return { kind: 'spawned', state }
    const remaining = deadline - control.now()
    if (remaining <= 0) return { kind: 'failed', reason: 'supervisor_unconfirmed' }
    control.sleep(Math.min(POLL_MS, remaining))
  }
  return { kind: 'failed', reason: 'supervisor_exited_during_startup' }
}

export interface LifecycleResult {
  ok: boolean
  reason: string
}

export function stopSupervisor(control: SupervisorControl, fallback: () => LifecycleResult, purge = false): LifecycleResult {
  let confirmed = false
  let tombstoneFailed = false
  let live: Extract<SupervisorProbe, { kind: 'live' }> | null = null
  try {
    const previous = control.readState()
    const before = probeSupervisor(control, previous)
    if (before.kind === 'absent') {
      // Only a state the reconciler could act on needs the tombstone: a supervisor verdict that already explains
      // the stop (config_error, give_up, requested) is preserved so the tray keeps showing it.
      if (previous && previous.desired === 'running' && (previous.lastDecision == null || previous.lastDecision?.kind === 'restart')) {
        try {
          control.markStopped(previous)
        } catch (err) {
          // The daemon is still stopped below; only the "do not reconcile this" record is missing.
          tombstoneFailed = true
          // Fall back to the stop marker the reconciler's `stopMarker` fact already honours, so the dead supervisor
          // is not resurrected from a state file that still says `running`.
          let markerWritten = false
          try {
            control.writeMarker(previous.nonce, false)
            markerWritten = true
          } catch {
            // Reported below.
          }
          logLifecycle('lifecycle.stop.tombstone_failed', { error: String(err), markerWritten }, 'cli')
        }
      }
      confirmed = true
    }
    if (before.kind === 'live') {
      live = before
      const { pid, startedAt, nonce } = before.state
      control.writeMarker(nonce, purge)
      const deadline = control.now() + SUPERVISOR_WAIT_MS
      while (control.isAlive(pid)) {
        const remaining = deadline - control.now()
        if (remaining <= 0) break
        control.sleep(Math.min(POLL_MS, remaining))
      }
      confirmed = !control.isAlive(pid)
      // A recycled PID is no longer the supervisor. Probe with a short final budget.
      if (!confirmed) {
        const actual = control.creationTime(pid, CREATION_PROBE_MS)
        confirmed = !control.isAlive(pid) || (actual !== null && actual !== startedAt)
      }
    }
  } catch {
    // A state or marker I/O error leaves the supervisor unconfirmed.
  }
  const result = fallback()
  if (!confirmed && live !== null && result.ok) {
    // The fallback may have killed a hung child the supervisor was waiting on;
    // re-probe (bounded) before declaring the supervisor unconfirmed.
    try {
      const { pid, startedAt } = live.state
      const deadline = control.now() + POST_FALLBACK_WAIT_MS
      while (control.isAlive(pid)) {
        const remaining = deadline - control.now()
        if (remaining <= 0) break
        control.sleep(Math.min(POLL_MS, remaining))
      }
      if (control.isAlive(pid)) {
        const actual = control.creationTime(pid, CREATION_PROBE_MS)
        confirmed = !control.isAlive(pid) || (actual !== null && actual !== startedAt)
      } else confirmed = true
    } catch {
      // Leave unconfirmed on probe error.
    }
  }
  // A failed daemon fallback is the more urgent truth: do not mask it with the state-file problem.
  if (tombstoneFailed && confirmed) return result.ok ? { ok: false, reason: 'stop_state_unwritable' } : result
  return confirmed ? result : { ok: false, reason: 'supervisor_unconfirmed' }
}

export function restartSupervisor(stop: () => LifecycleResult, start: () => LifecycleResult): LifecycleResult {
  const stopped = stop()
  return stopped.ok ? start() : stopped
}
