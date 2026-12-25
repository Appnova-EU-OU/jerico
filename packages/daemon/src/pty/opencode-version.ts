/**
 * OpenCode major-version decisions, read from the detected `--version` line
 * (e.g. "opencode v2.0.20" or "1.15.2").
 */

/**
 * The major version, or undefined when the line carries no recognisable version. A `0.0.0` numeric
 * part (e.g. `0.0.0-dev-<branch>-<ts>`) is what an unreleased build prints, not a v1 release, so it
 * counts as unknown. Real `0.x` releases (`0.15.31`) are v1.
 */
export function opencodeMajor(version: string | undefined): number | undefined {
  const match = /(?:^|\s)v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(version ?? '')
  if (!match) return undefined
  if (match[1] === '0' && match[2] === '0' && (match[3] ?? '0') === '0') return undefined
  return Number(match[1])
}

/**
 * v2 changed the top-level TUI: it rejects `-m`, and without `--standalone` it attaches to the
 * shared background service and ignores this process's OPENCODE_CONFIG_CONTENT. An unknown version
 * is treated as v2: a wrong v2 guess on v1 fails loudly, a wrong v1 guess on v2 fails silently.
 */
export function usesOpencodeStandalone(version: string | undefined): boolean {
  const major = opencodeMajor(version)
  return major === undefined || major >= 2
}

/**
 * The daemon's own OPENCODE_CONFIG_CONTENT with the requested model selected. It runs outside the
 * spawn's failure handling, so a base that is not a JSON object degrades to the static default
 * instead of throwing.
 */
export function withOpencodeModel(configContent: string, model: string): string {
  try {
    const base: unknown = JSON.parse(configContent)
    if (base !== null && typeof base === 'object' && !Array.isArray(base)) {
      return JSON.stringify({ ...(base as Record<string, unknown>), model })
    }
  } catch { /* fall through to the default */ }
  console.warn('[daemon] opencode.config.model_merge_fallback')
  return JSON.stringify({ permission: 'allow', model })
}
