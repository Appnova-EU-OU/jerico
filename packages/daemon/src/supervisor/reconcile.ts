import type { SupervisorState } from './state.js'

/**
 * Reconcile a LOST Windows supervisor (PR #773 follow-up item 1, design (c)).
 *
 * The harm is not "the supervisor died" but "the daemon is down and nobody will restart it": a supervisor
 * death with a healthy daemon is harmless until the daemon goes down. So this acts only when the daemon is
 * observed DOWN and the supervisor is provably absent, and it never overrides a verdict the supervisor itself
 * persisted (stop/give_up) or an explicit user stop. A restart goes through the same gate and nonce handshake
 * as `start`, so a second supervisor cannot appear.
 */
export interface ReconcileFacts {
  /** supervisor.json, or null when absent/unreadable. */
  state: SupervisorState | null
  /** CIM creation-time probe result (winProcessStartMs); `unconfirmed` (probe timed out) means do nothing. */
  supervisor: 'live' | 'absent' | 'unconfirmed'
  /** A supervisor.stop marker exists (any nonce): somebody asked for a stop. */
  stopMarker: boolean
  authFailedFlag: boolean
  endpointRejectedFlag: boolean
  daemon: 'up' | 'down'
}

export type ReconcileSkip =
  | 'no_state' | 'stopping' | 'supervisor_live' | 'unconfirmed' | 'terminal_decision'
  | 'auth_failed' | 'endpoint_rejected' | 'daemon_up'

export type ReconcileVerdict =
  | { act: 'respawn'; why: 'supervisor_lost' }
  | { act: 'skip'; why: ReconcileSkip }

export function reconcileSupervisor(f: ReconcileFacts): ReconcileVerdict {
  if (f.state === null) return { act: 'skip', why: 'no_state' }
  // An explicit stop beats every other fact.
  if (f.stopMarker || f.state.desired !== 'running') return { act: 'skip', why: 'stopping' }
  if (f.supervisor === 'live') return { act: 'skip', why: 'supervisor_live' }
  if (f.supervisor === 'unconfirmed') return { act: 'skip', why: 'unconfirmed' }
  // A crashed supervisor can only leave a null/restart decision (its own exit paths persist a terminal one first);
  // a persisted stop/give_up is its final verdict and belongs to the tray, not to us.
  if (f.state.lastDecision != null && f.state.lastDecision?.kind !== 'restart') return { act: 'skip', why: 'terminal_decision' }
  if (f.authFailedFlag) return { act: 'skip', why: 'auth_failed' }
  if (f.endpointRejectedFlag) return { act: 'skip', why: 'endpoint_rejected' }
  if (f.daemon === 'up') return { act: 'skip', why: 'daemon_up' }
  return { act: 'respawn', why: 'supervisor_lost' }
}

export type ReconcileOutcome =
  | { outcome: 'respawned'; why: 'supervisor_lost' }
  | { outcome: 'skipped'; why: ReconcileSkip | 'gate_timeout' }
  | { outcome: 'failed'; why: string }

export interface ReconcileDeps {
  /** The supervisor launch gate: returns undefined when it cannot be taken in time. */
  gate<T>(run: (owner: string) => T): T | undefined
  facts(): ReconcileFacts
  /** The same start path `bridge-agent start` uses (startSupervisor under the held gate). */
  start(owner: string): { kind: 'existing' | 'spawned' | 'legacy' | 'failed'; reason?: string }
  log(event: string, data?: Record<string, unknown>): void
}

export function runReconcile(deps: ReconcileDeps): ReconcileOutcome {
  try {
    const result = deps.gate((owner): ReconcileOutcome => {
      const verdict = reconcileSupervisor(deps.facts())
      if (verdict.act === 'skip') {
        deps.log('lifecycle.reconcile.skip', { why: verdict.why })
        return { outcome: 'skipped', why: verdict.why }
      }
      const started = deps.start(owner)
      // The gate was free, so these mean someone else got there between the facts and the start.
      if (started.kind === 'existing') return { outcome: 'skipped', why: 'supervisor_live' }
      if (started.kind === 'legacy') return { outcome: 'skipped', why: 'daemon_up' }
      if (started.kind === 'failed') {
        deps.log('lifecycle.reconcile.failed', { reason: started.reason ?? 'unknown' })
        return { outcome: 'failed', why: started.reason ?? 'unknown' }
      }
      deps.log('lifecycle.reconcile.respawn', { why: verdict.why })
      return { outcome: 'respawned', why: verdict.why }
    })
    if (result === undefined) {
      deps.log('lifecycle.reconcile.skip', { why: 'gate_timeout' })
      return { outcome: 'skipped', why: 'gate_timeout' }
    }
    return result
  } catch (err) {
    deps.log('lifecycle.reconcile.error', { error: String(err) })
    return { outcome: 'failed', why: 'io_error' }
  }
}
