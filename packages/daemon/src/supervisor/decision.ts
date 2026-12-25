export type DesiredState = 'running' | 'stopping'
export type Decision = { kind: 'restart'; delayMs: number } | { kind: 'stop'; reason: string } | { kind: 'give_up'; reason: string }
export interface DecisionInput {
  code: number | null
  signal: NodeJS.Signals | null
  authFailed: boolean
  desired: DesiredState
  history: readonly number[]
  /**
   * Exit codes of the exits inside the crash window, oldest first, INCLUDING this one (bounded by
   * MAX_EXIT_CODES). Omitted means only `code` is known.
   */
  exitCodes?: readonly (number | null)[]
  now: number
}

/** MAX_RESTARTS restarts mean MAX_RESTARTS + 1 exits, so the whole give-up window fits. */
export const MAX_EXIT_CODES = 6

/** Exit code for a missing/corrupt config or token store: a restart cannot fix it (sysexits EX_CONFIG). */
export const EXIT_CONFIG_ERROR = 78
/** Exit code for a transient failure (e.g. DPAPI/PowerShell unavailable): restart with backoff (sysexits EX_TEMPFAIL). */
export const EXIT_TEMPORARY_FAILURE = 75

export const CRASH_WINDOW_MS = 10 * 60 * 1000
export const MAX_RESTARTS = 5

export function decide(input: DecisionInput): Decision {
  if (input.desired === 'stopping') return { kind: 'stop', reason: 'requested' }
  if (input.authFailed) return { kind: 'stop', reason: 'auth_failed' }
  if (input.code === 0) return { kind: 'stop', reason: 'clean_exit' }
  if (input.code === EXIT_CONFIG_ERROR) return { kind: 'stop', reason: 'config_error' }
  const count = input.history.filter(t => t <= input.now && t > input.now - CRASH_WINDOW_MS).length
  // Giving up on repeated transient token-store failures is not a crash loop: the cause may clear on its own, so say so.
  if (count >= MAX_RESTARTS) {
    // Transient only when EVERY exit in the window was a transient one, not merely the last.
    const codes = input.exitCodes ?? [input.code]
    return { kind: 'give_up', reason: codes.length > 0 && codes.every(c => c === EXIT_TEMPORARY_FAILURE) ? 'transient_exhausted' : 'crash_loop' }
  }
  return { kind: 'restart', delayMs: Math.min(1000 * 2 ** count, 30000) }
}
