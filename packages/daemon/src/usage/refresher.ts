/**
 * Keeping usage snapshots warm, so a surface never has to wait for a provider.
 *
 * Three rules shape this:
 *
 *   1. Scheduled refreshes are never interactive, so they may
 *      not raise a keychain modal. A credential behind a lock therefore reports
 *      `keychain_deferred`, which is a state a surface can draw, not an error.
 *   2. A failed refresh does NOT erase the last good reading. It records the
 *      fault beside it. That is what makes "updated 2h 14m ago · last refresh
 *      failed" possible, and drawing nothing instead would throw away something
 *      still true: a quota does not become unknown because the network did.
 *   3. Slow on purpose. A five-hour window does not move meaningfully inside
 *      five minutes, and a provider endpoint is not a heartbeat. One request per
 *      supported agent per interval is the whole cost.
 */

import { fetchUsage, listSupported } from './registry.js'
import { KEYCHAIN_TIMEOUT_MS } from './credentials.js'
import { type CostSnapshot, type UsageFaultCode, type UsageSnapshot } from './model.js'
import { claudeHomeFingerprint } from './launch-scope.js'
import { backgroundAuthStatus, backgroundCredential, backgroundGeneration, isOwnBackgroundRejection, backgroundSampleAge, markBackgroundSample } from './background-auth.js'

const REFRESH_INTERVAL_MS = 5 * 60_000
/** The first refresh waits a moment: a daemon that has just started has a socket
 *  to open and panels to restore, and usage is the least urgent thing it does. */
const FIRST_REFRESH_DELAY_MS = 8_000

/** A per-agent keychain read is already bounded by `KEYCHAIN_TIMEOUT_MS` (#635),
 *  but a whole cycle must not still be swallowed by two or three agents each
 *  eating that ceiling back to back. Reuse that same constant rather than
 *  invent a second timeout: tolerate about two stalled reads, then leave the
 *  rest of the cycle's agents at their last known reading. */
const TOTAL_REFRESH_BUDGET_MS = KEYCHAIN_TIMEOUT_MS * 2

/**
 * Run `run(agent)` for each agent in order under a time bound.
 *
 * `mode: 'total'` (the background cycle) bounds the WHOLE pass: once the budget
 * is spent the loop stops and later agents are not started at all. `mode:
 * 'per-agent'` (the interactive path) gives each agent its own budget, so a
 * user-triggered refresh always attempts every provider — review found that a
 * shared cap let one slow provider (agy's 12s HTTP timeout, or a real keychain
 * prompt) silently consume the whole cycle and leave the rest unread with no
 * per-provider fault to explain it.
 *
 * An agent that outlives its bound is abandoned by the loop. Its promise is NOT
 * cancelled and keeps running. Its eventual write is rejected by the generation
 * guard in `refreshOne` ONLY IF a newer attempt for that agent has started —
 * expiry alone does not invalidate anything, and a late result with no
 * successor is still committed, which is correct. An earlier revision of this
 * comment claimed "the cache simply never gets to record it", which was false
 * and let a late write regress a newer reading.
 *
 * Exported for direct testing with a small budget instead of the real one.
 */
export async function __test_runAgentsWithBudget(
  agents: string[],
  budgetMs: number,
  run: (agent: string) => Promise<void>,
  mode: 'total' | 'per-agent' = 'total',
): Promise<void> {
  let deadline = Date.now() + budgetMs
  for (const agent of agents) {
    if (mode === 'per-agent') deadline = Date.now() + budgetMs
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      log('usage.refresh.budget_exhausted', { agent, budgetMs })
      break
    }
    try {
      await Promise.race([
        run(agent),
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, remaining)
          t.unref()
        }),
      ])
    } catch (err: unknown) {
      log('usage.refresh.threw', { agent, error: err instanceof Error ? err.message : String(err) })
    }
  }
}

export interface UsageEntry {
  agent: string
  /** The last snapshot that succeeded, however long ago. null = never once. */
  snapshot: UsageSnapshot | null
  /** The fault from the most recent attempt, or null when it succeeded. Both
   *  fields are populated together when a refresh fails after a success — that
   *  pairing IS the stale state. */
  fault: { code: UsageFaultCode; detail: string } | null
  lastAttemptAt: number
}

const cache = new Map<string, UsageEntry>()
let admissionAuthGeneration: number | null = null
const admissionClock = new Map<string, { revision: number; successAt: number | null; eligible: boolean; scope: string | null; scopeInvalid: boolean; home: string | null }>()

/** Uses cached usage and monotonic age; validates local HOME and credential-file state. */
export function usageForAdmission(agent: string, scopeFingerprint?: string | null) {
  const entry = cache.get(agent)
  const clock = admissionClock.get(agent)
  if (agent === 'claude' && clock && admissionAuthGeneration !== null && backgroundGeneration() !== admissionAuthGeneration) clock.scopeInvalid = true
  if (agent === 'claude' && clock?.successAt != null && scopeFingerprint !== undefined) {
    if (clock.home === null || claudeHomeFingerprint() !== clock.home) clock.scopeInvalid = true
    if (scopeFingerprint === null || clock.scope !== null && clock.scope !== scopeFingerprint) clock.scopeInvalid = true
    else if (clock.scope === null) clock.scope = scopeFingerprint
  }
  // External Keychain account changes that do not leave an observable signal
  // remain possible during the existing ten-minute sample lifetime. A scope is
  // Project scope is bound at the first probe, with project content pinned to
  // HEAD by the launch fences. HOME inputs are bound at refresh. Any observed
  // change invalidates the sample until a new successful refresh.
  const deferredEligible = agent === 'claude' && entry?.fault?.code === 'keychain_deferred' && clock?.eligible && !clock.scopeInvalid && clock.scope !== null && scopeFingerprint === clock.scope
  return { revision: clock?.revision ?? 0, ageMs: clock?.successAt == null ? null : Math.max(0, performance.now() - clock.successAt), fault: deferredEligible ? null : entry?.fault?.code ?? null, evidence: clock?.scopeInvalid ? null : entry?.snapshot?.admission ?? null }
}
/** Night free-launch admission read. Same evidence and fences as
 * `usageForAdmission`, but it never binds or invalidates the shared sample
 * clock: a free launch in a different cwd must not change what a scheduled
 * duty's own probe sees. A scope mismatch fails closed for this call only. */
export function usageForFreeLaunchAdmission(agent: string, scopeFingerprint: string | null) {
  const entry = cache.get(agent)
  const clock = admissionClock.get(agent)
  let invalid = clock?.scopeInvalid === true
  if (agent === 'claude' && clock && admissionAuthGeneration !== null && backgroundGeneration() !== admissionAuthGeneration) invalid = true
  if (agent === 'claude' && clock?.successAt != null) {
    if (clock.home === null || claudeHomeFingerprint() !== clock.home) invalid = true
    if (scopeFingerprint === null || clock.scope !== null && clock.scope !== scopeFingerprint) invalid = true
  }
  const deferredEligible = agent === 'claude' && entry?.fault?.code === 'keychain_deferred' && clock?.eligible === true && !invalid && scopeFingerprint !== null && (clock.scope === null || clock.scope === scopeFingerprint)
  return { revision: clock?.revision ?? 0, ageMs: clock?.successAt == null ? null : Math.max(0, performance.now() - clock.successAt), fault: deferredEligible ? null : entry?.fault?.code ?? null, evidence: invalid ? null : entry?.snapshot?.admission ?? null }
}
let timer: NodeJS.Timeout | null = null
let running = false

function log(event: string, extra: Record<string, unknown> = {}): void {
  console.log(`[daemon] ${event}`, extra)
}

/** Per-agent attempt counter. A budget-abandoned fetch keeps running and will
 *  still try to write when it finally settles; without this it can land AFTER a
 *  newer attempt and regress the cache to older data (reproduced in review with
 *  two sequential refreshUsageNow calls: newer wrote 2, the abandoned older one
 *  then wrote 1). Only the newest attempt for an agent may commit. */
const attemptSeq = new Map<string, number>()

/** Claim the next attempt number for `agent`. Exported so a test can drive the
 *  guard directly instead of mocking the provider registry. */
export function __test_startAttempt(agent: string): number {
  const seq = (attemptSeq.get(agent) ?? 0) + 1
  attemptSeq.set(agent, seq)
  return seq
}

/** True only if `seq` is still the newest attempt started for `agent`. */
export function isCurrentAttempt(agent: string, seq: number): boolean {
  if (attemptSeq.get(agent) === seq) return true
  log('usage.refresh.stale_write_dropped', { agent, seq, current: attemptSeq.get(agent) ?? 0 })
  return false
}

/** Test-only fetch override. Exists so a test can drive the REAL `refreshOne`
 *  with two overlapping attempts and assert the cache keeps the newer one —
 *  the guard's wiring, not just the exported primitive. Mocking the registry
 *  module instead would risk the cross-file mock leak documented in
 *  `keychain-main-thread-stall.test.ts`. */
let fetchOverride: typeof fetchUsage | null = null
export function __test_setFetchOverride(fn: typeof fetchUsage | null): void { fetchOverride = fn }

export async function refreshClaudeBackground(): Promise<void> { return refreshOne('claude') }

export async function __test_refreshOne(agent: string, opts = { allowInteractive: false }): Promise<void> {
  return refreshOne(agent, opts)
}

const manualOwners = new Set<string>()

async function refreshOne(agent: string, opts = { allowInteractive: false }): Promise<void> {
  if (!opts.allowInteractive && manualOwners.has(agent)) return
  const seq = __test_startAttempt(agent)
  const authGeneration = agent === 'claude' ? backgroundGeneration() : null
  const retained = agent === 'claude' && !opts.allowInteractive ? backgroundCredential() : null
  const acquisitionStarted = performance.now()
  // Bind interactive acquisition to the HOME identity it began with. Reading the
  // fingerprint only after the await would describe commit time, not acquisition
  // start, so an account switch during a prompted read could attach usage to the
  // wrong observed identity.
  const acquisitionHome = agent === 'claude' ? claudeHomeFingerprint() : null
  const result = await (fetchOverride ?? fetchUsage)(agent, opts)
  if (!isCurrentAttempt(agent, seq)) return
  if (agent === 'claude' && !opts.allowInteractive && authGeneration !== backgroundGeneration() && !(authGeneration !== null && !result.ok && (result.code === 'unauthorized' || result.code === 'scope_insufficient') && isOwnBackgroundRejection(authGeneration))) return
  const scopeChanged = agent === 'claude' && result.ok && !(acquisitionHome !== null && claudeHomeFingerprint() === acquisitionHome)
  if (agent === 'claude' && result.ok && !scopeChanged) {
    admissionAuthGeneration = retained ? authGeneration : null
    if (retained) markBackgroundSample(retained.generation)
  }
  const previous = cache.get(agent)
  const oldClock = admissionClock.get(agent)
  if (scopeChanged) {
    // The HOME identity moved while the read was in flight, so the result does
    // not belong to the identity that began it. Drop the success and invalidate
    // any earlier Claude admission: never publish a sample under the new HOME,
    // never mark a retained sample, and leave the old success time untouched.
    admissionClock.set(agent, { revision: (oldClock?.revision ?? 0) + 1, successAt: oldClock?.successAt ?? null, eligible: false, scope: oldClock?.scope ?? null, scopeInvalid: true, home: oldClock?.home ?? null })
    log('usage.refresh.scope_changed_dropped', { agent })
    return
  }
  admissionClock.set(agent, { revision: (oldClock?.revision ?? 0) + 1, successAt: result.ok ? acquisitionStarted : oldClock?.successAt ?? null, eligible: result.ok ? true : result.code === 'keychain_deferred' && previous?.snapshot?.credentialSource === 'keychain' && (oldClock?.eligible ?? false), scope: result.ok ? null : oldClock?.scope ?? null, scopeInvalid: result.ok ? false : (oldClock?.scopeInvalid ?? false) || (retained !== null && (result.code === 'unauthorized' || result.code === 'scope_insufficient')), home: result.ok ? agent === 'claude' ? acquisitionHome : null : oldClock?.home ?? null })
  if (result.ok) {
    cache.set(agent, { agent, snapshot: result.snapshot, fault: null, lastAttemptAt: Date.now() })
    log('usage.refresh.ok', {
      agent,
      windows: result.snapshot.windows.length,
      plan: result.snapshot.identity.plan,
    })
    return
  }
  // A deferred keychain read is intentional, not a failed refresh. Retain a
  // previous snapshot without marking it stale; a cold row can explain how to
  // request an interactive read without claiming the keychain is locked.
  if ((result.code === 'keychain_deferred' || result.code === 'interactive_deferred')
    && previous?.snapshot?.credentialSource !== undefined) {
    cache.set(agent, { agent, snapshot: previous.snapshot, fault: { code: result.code, detail: result.detail }, lastAttemptAt: Date.now() })
    return
  }
  if (result.code === 'keychain_deferred' || result.code === 'interactive_deferred') {
    cache.set(agent, { agent, snapshot: null, fault: { code: result.code, detail: result.detail }, lastAttemptAt: Date.now() })
    return
  }
  cache.set(agent, {
    agent,
    // Keep whatever we had. See rule 2.
    snapshot: previous?.snapshot ?? null,
    fault: { code: result.code, detail: result.detail },
    lastAttemptAt: Date.now(),
  })
  // `unsupported` is not worth a log line on every cycle — it is the permanent,
  // correct answer for most agents and would drown the log.
  if (result.code !== 'unsupported') {
    log('usage.refresh.failed', { agent, code: result.code, detail: result.detail })
  }
}

async function refreshAll(): Promise<void> {
  // Sequential, not parallel: a handful of agents, and serialising keeps a slow
  // provider from making every other request contend with it. Budgeted so a
  // handful of stuck agents cannot swallow the whole cycle either (#635).
  await __test_runAgentsWithBudget(listSupported(), TOTAL_REFRESH_BUDGET_MS, (agent) => refreshOne(agent))
}

export function startUsageRefresher(): void {
  if (running) return
  running = true
  const first = setTimeout(() => {
    void refreshAll()
  }, FIRST_REFRESH_DELAY_MS)
  first.unref()
  timer = setInterval(() => {
    void refreshAll()
  }, REFRESH_INTERVAL_MS)
  // unref so a pending refresh can never be the reason the process will not exit
  // — the same class of bug that left three `bridge-agent status` processes alive
  // for 21 hours on the machine this was written on.
  timer.unref()
  log('usage.refresher.started', { agents: listSupported(), intervalMs: REFRESH_INTERVAL_MS })
}

export function stopUsageRefresher(): void {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
  running = false
}

/**
 * Force a cycle now, on behalf of a user who just asked.
 *
 * INTERACTIVE, and that is the point rather than an oversight. The scheduled cycle
 * refuses to read the Keychain at all, because it may not raise a system prompt on
 * its own schedule — which on a Keychain-only install leaves the headline provider
 * dark until somebody looks. This is where somebody looks: opening the usage view
 * is read-only; pressing Refresh is the user action reserved for prompts.
 *
 * So the two paths together are the whole design: nothing prompts while you are
 * not watching, and everything is readable the moment you are.
 */
let manualRefresh: Promise<void> | null = null
export function refreshUsageNow(): Promise<void> {
  if (manualRefresh !== null) return manualRefresh
  const agents = listSupported()
  // Claim all providers before starting any asynchronous work. A scheduled
  // pass must not invalidate a manual attempt that is queued behind a prompt.
  for (const agent of agents) manualOwners.add(agent)
  const run = async (agent: string): Promise<void> => {
    try { await refreshOne(agent, { allowInteractive: true }) }
    finally { manualOwners.delete(agent) }
  }
  const promptLane = (async () => {
    const errors: unknown[] = []
    for (const agent of agents.filter((a) => a === 'agy' || a === 'claude')) {
      try { await run(agent) } catch (err) { errors.push(err) }
    }
    if (errors.length) throw errors[0]
  })()
  const others = agents.filter((a) => a !== 'agy' && a !== 'claude').map(run)
  const cycle = Promise.allSettled([promptLane, ...others]).then((results) => {
    const failure = results.find((result) => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  })
  manualRefresh = cycle.finally(() => { manualRefresh = null })
  return manualRefresh
}

/**
 * The shape `/health` publishes.
 *
 * Deliberately flat and self-describing: the desktop reads this over HTTP and
 * must be able to render every state without knowing which provider produced it.
 * `stale` is computed here rather than in the renderer so one definition serves
 * every consumer.
 */
export interface UsageHealthEntry {
  agent: string
  backgroundAuth?: { state: string; lastSampleAgeMs: number | null }
  plan: string | null
  source: string | null
  fetchedAt: number | null
  /** True when the last attempt failed but an older reading survives. The
   *  surface must date the reading rather than drawing it as current. */
  stale: boolean
  faultCode: UsageFaultCode | null
  faultDetail: string | null
  windows: Array<{
    id: string
    title: string
    usedPercent: number
    severity: 'normal' | 'warning' | 'critical' | null
    isActive: boolean
    resetsAt: number | null
    windowMinutes: number | null
    scopedUnder: string | null
    /** Raw counts when the provider gave them instead of a percentage (Kimi).
     *  null = a percentage-only provider, never zero. */
    counts: { used: number; limit: number } | null
  }>
  /** The union from model.ts, verbatim: a disabled arrangement carries no figures
   *  because there are none to carry. */
  cost: CostSnapshot | null
}

export function usageForHealth(): UsageHealthEntry[] {
  const out: UsageHealthEntry[] = []
  const entries = [...cache.values()]
  if (!entries.some((entry) => entry.agent === 'claude')) entries.push({ agent: 'claude', snapshot: null, fault: null, lastAttemptAt: 0 })
  for (const entry of entries) {
    // An agent whose only answer is "no fetcher exists" is omitted entirely: it
    // is not a reading, and publishing it would make every consumer filter it.
    if (entry.snapshot === null && entry.fault?.code === 'unsupported') continue
    out.push({
      agent: entry.agent,
      ...(entry.agent === 'claude' ? { backgroundAuth: { state: backgroundAuthStatus(), lastSampleAgeMs: backgroundSampleAge() } } : {}),
      plan: entry.snapshot?.identity.plan ?? null,
      source: entry.snapshot?.source ?? null,
      fetchedAt: entry.snapshot?.fetchedAt ?? null,
      stale: entry.snapshot !== null && entry.fault !== null,
      faultCode: entry.fault?.code ?? null,
      faultDetail: entry.fault?.detail ?? null,
      windows: entry.snapshot?.windows ?? [],
      cost: entry.snapshot?.cost ?? null,
    })
  }
  return out.sort((a, b) => a.agent.localeCompare(b.agent))
}
