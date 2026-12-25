import type { ManifestEntry } from './manager.js'

export type OrphanVerdict =
  | { reaped: true }
  | { reaped: false; reason: 'skipped_no_pid' | 'skipped_no_identity' | 'skipped_pid_reused' | 'skipped_unverified' }

/** One summary line's worth of entries that could not be reaped for want of a recorded identity (leaked stale agents). */
export function countLeakedOrphans(verdicts: readonly OrphanVerdict[]): number {
  return verdicts.filter(v => !v.reaped && v.reason === 'skipped_no_identity').length
}

/** Same shape the daemon lock uses for its own exact process identity. */
function validFileTime(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value)
}

/**
 * Decide and perform the reap of one Windows manifest entry. Only an entry carrying the exact creation
 * FILETIME captured at spawn is ever killed, and the compare + kill happens inside one helper that holds
 * the process handle. Everything else leaks one stale process rather than killing an unrelated tree.
 */
export function reapWinOrphan(
  entry: ManifestEntry,
  killIfSame: (pid: number, expectedCreation: string) => 'verified' | 'mismatch' | 'unverified',
): OrphanVerdict {
  if (!Number.isInteger(entry.pid) || entry.pid <= 0) return { reaped: false, reason: 'skipped_no_pid' }
  if (!validFileTime(entry.createdAtFileTime)) return { reaped: false, reason: 'skipped_no_identity' }
  const verdict = killIfSame(entry.pid, entry.createdAtFileTime)
  if (verdict === 'verified') return { reaped: true }
  return { reaped: false, reason: verdict === 'mismatch' ? 'skipped_pid_reused' : 'skipped_unverified' }
}
