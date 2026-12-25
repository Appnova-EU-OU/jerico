/** A provider measurement is no longer current once its stated reset elapsed. */
export function isUsageWindowExpired(window: { resetsAt: number | null }, now: number, fetchedAt?: number | null): boolean {
  if (window.resetsAt !== null) return window.resetsAt <= now
  return fetchedAt !== undefined && (fetchedAt === null || now - fetchedAt > 6 * 60 * 60_000)
}

/** Select only current windows before comparing constraint. */
export function mostConstrainedWindow<T extends { resetsAt: number | null; usedPercent: number }>(windows: T[], now: number, fetchedAt?: number | null): T | null {
  let best: T | null = null
  for (const window of windows) {
    if (!isUsageWindowExpired(window, now, fetchedAt) && (best === null || window.usedPercent > best.usedPercent)) best = window
  }
  return best
}
