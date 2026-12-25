/** Base-owned live-smoke contract shared by the runner and later executors. */
import { createHash } from 'node:crypto'

export interface LiveService { name: string; argv: string[]; cwd: string; port: number; env: Record<string, string> }
export interface LiveProbe { kind: 'http' | 'tcp'; service: string; path?: string; expectStatus?: number; timeoutMs: number }
export interface LiveCheck { name: string; blob: string; sha256: string; timeoutMs: number }
export interface LiveStage { services: LiveService[]; ready: LiveProbe; checks: LiveCheck[]; timeouts: { startMs: number; readyMs: number; checksMs: number; teardownMs: number } }
export interface RecipeStep { name: string; run: string }
export interface RecipeV2 { version: 2; profile: string; port: number; timeoutSeconds?: number; steps: RecipeStep[]; live: LiveStage }
export type RecipeParse = { ok: true; recipe: RecipeV2 } | { ok: false; error: string }
export type LivePhase = 'port_free' | 'started' | 'ready' | 'check' | 'terminated' | 'gone'
export interface LiveObservation { phase: LivePhase; ok: boolean; at: string; check?: string; detail?: string; exitCode?: number | null; timedOut?: boolean }
export interface LivePlan { recipe: RecipeV2; recipeDigest: string; stageDigest: string; runnerDigest: string; baseSha: string; headSha: string }
export interface BoundedOutput { excerpt: string; truncated: boolean; sha256: string }
export interface StepResult { name: string; status: 'pass' | 'fail' | 'timeout'; exitCode: number | null; durationMs: number; output: BoundedOutput }
export interface ProdGuardProbe { snapshot(): Promise<string> }
export interface SmokeRunObservations { base: StepResult[]; head: StepResult[]; live: LiveObservation[]; guardBefore: string; guardAfter: string }
export interface ManifestV2Live { stageDigest: string; runnerDigest: string; observations: LiveObservation[]; observedPass: boolean }
export type BackendScope = 'host_process_group' | 'sandbox_namespace'
export interface LiveHandle { readonly id: string }
export interface ExecutionBackend {
  readonly scope: BackendScope
  prepare(plan: LivePlan, headWorktree: string): Promise<LiveHandle>
  runStep(h: LiveHandle, step: RecipeStep, timeoutMs: number): Promise<StepResult>
  startLive(h: LiveHandle): Promise<LiveObservation>
  probe(h: LiveHandle): Promise<LiveObservation>
  check(h: LiveHandle, check: LiveCheck, script: Uint8Array): Promise<LiveObservation>
  terminateOwned(h: LiveHandle): Promise<LiveObservation>
  verifyGone(h: LiveHandle): Promise<LiveObservation>
  recover(id: string): Promise<LiveObservation[]>
  cancel(h: LiveHandle): Promise<void>
}
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k))
const name = (v: unknown): v is string => typeof v === 'string' && v !== '.' && v !== '..' && /^[A-Za-z0-9._-]{1,48}$/.test(v)
const duration = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= 900_000
const safeString = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\x00-\x1f\x7f]/.test(v)
const relative = (v: unknown): v is string => safeString(v, 512) && !v.startsWith('/') && !/^[A-Za-z]:/.test(v) && !v.includes('\\') && !v.split('/').some(x => x === '..' || x === '')
export function parseRecipeV2(text: string): RecipeParse {
  const bad = (error: string): RecipeParse => ({ ok: false, error })
  if (typeof text !== 'string' || Buffer.byteLength(text) > 65536) return bad('recipe_too_large')
  let v: unknown
  try { v = JSON.parse(text) } catch { return bad('invalid_json') }
  if (!object(v) || !exact(v, ['version', 'profile', 'port', 'steps', 'live', ...(Object.hasOwn(v, 'timeoutSeconds') ? ['timeoutSeconds'] : [])]) || v.version !== 2) return bad('invalid_recipe')
  if (typeof v.profile !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(v.profile) || ['prod', 'production', 'default'].includes(v.profile)) return bad('invalid_profile')
  if (!Number.isInteger(v.port) || (v.port as number) <= 3102 || (v.port as number) > 65535 || (v.timeoutSeconds !== undefined && (!Number.isInteger(v.timeoutSeconds) || (v.timeoutSeconds as number) < 1 || (v.timeoutSeconds as number) > 900))) return bad('invalid_limits')
  if (!Array.isArray(v.steps) || v.steps.length < 1 || v.steps.length > 8 || !v.steps.every(s => object(s) && exact(s, ['name', 'run']) && name(s.name) && safeString(s.run, 512))) return bad('invalid_steps')
  if (new Set(v.steps.map(s => s.name)).size !== v.steps.length) return bad('duplicate_step')
  const live = v.live
  if (!object(live) || !exact(live, ['services', 'ready', 'checks', 'timeouts']) || !Array.isArray(live.services) || live.services.length < 1 || live.services.length > 8) return bad('invalid_live')
  for (const s of live.services) {
    if (!object(s) || !exact(s, ['name', 'argv', 'cwd', 'port', 'env']) || !name(s.name) || !relative(s.cwd) || !Number.isInteger(s.port) || (s.port as number) <= 3102 || (s.port as number) > 65535 || !Array.isArray(s.argv) || s.argv.length < 1 || s.argv.length > 32 || !relative(s.argv[0]) || !s.argv.every((a: unknown) => safeString(a, 512) && !a.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(a)) || !object(s.env) || Object.keys(s.env).length > 32) return bad('invalid_service')
    for (const [k, value] of Object.entries(s.env)) if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(k) || /^(?:HOME|PATH|TMPDIR|NODE_OPTIONS|LD_.*|DYLD_.*)$/.test(k) || (typeof value !== 'string' || value.length > 1024 || /[\x00-\x1f\x7f]/.test(value)) || value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) return bad('invalid_service_env')
  }
  if (new Set(live.services.map(s => s.name)).size !== live.services.length || new Set(live.services.map(s => s.port)).size !== live.services.length) return bad('duplicate_service')
  const ready = live.ready
  if (!object(ready) || !exact(ready, ['kind', 'service', 'timeoutMs', ...(Object.hasOwn(ready, 'path') ? ['path'] : []), ...(Object.hasOwn(ready, 'expectStatus') ? ['expectStatus'] : [])]) || !['http', 'tcp'].includes(ready.kind as string) || !name(ready.service) || !live.services.some(s => s.name === ready.service) || !duration(ready.timeoutMs)) return bad('invalid_probe')
  if (ready.kind === 'http' && ((ready.path !== undefined && (typeof ready.path !== 'string' || !/^\/(?!\/)[^\s#]*$/.test(ready.path) || ready.path.length > 512)) || (ready.expectStatus !== undefined && (!Number.isInteger(ready.expectStatus) || (ready.expectStatus as number) < 100 || (ready.expectStatus as number) > 599)))) return bad('invalid_probe')
  if (ready.kind === 'tcp' && (ready.path !== undefined || ready.expectStatus !== undefined)) return bad('invalid_probe')
  if (!Array.isArray(live.checks) || live.checks.length < 1 || live.checks.length > 16 || !live.checks.every(c => object(c) && exact(c, ['name', 'blob', 'sha256', 'timeoutMs']) && name(c.name) && typeof c.blob === 'string' && /^[a-f0-9]{40}$/.test(c.blob) && typeof c.sha256 === 'string' && /^[a-f0-9]{64}$/.test(c.sha256) && duration(c.timeoutMs)) || new Set(live.checks.map(c => c.name)).size !== live.checks.length) return bad('invalid_checks')
  const t = live.timeouts
  if (!object(t) || !exact(t, ['startMs', 'readyMs', 'checksMs', 'teardownMs']) || !Object.values(t).every(duration)) return bad('invalid_timeouts')
  return { ok: true, recipe: v as unknown as RecipeV2 }
}
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') { const result = JSON.stringify(value); if (result === undefined) throw new TypeError('not JSON'); return result }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const object = value as Record<string, unknown>
  return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(',')}}`
}
export function sha256Hex(bytes: string | Uint8Array): string { return createHash('sha256').update(bytes).digest('hex') }
export function recipeDigest(recipeText: string): string { return sha256Hex(recipeText) }
export function stageDigest(live: LiveStage): string { return sha256Hex(canonicalJson(live)) }
export function liveObservedPass(plan: LivePlan, obs: LiveObservation[]): boolean {
  const expected: Array<{ phase: LivePhase; check?: string }> = [{ phase: 'port_free' }, { phase: 'started' }, { phase: 'ready' }, ...plan.recipe.live.checks.map(c => ({ phase: 'check' as const, check: c.name })), { phase: 'terminated' }, { phase: 'gone' }]
  return obs.length === expected.length && obs.every((o, i) => o.phase === expected[i]!.phase && o.check === expected[i]!.check && o.ok === true && typeof o.at === 'string' && Number.isFinite(Date.parse(o.at)) && new Date(o.at).toISOString() === o.at)
}
export function buildManifestV2Live(plan: LivePlan, obs: LiveObservation[]): ManifestV2Live { return { stageDigest: plan.stageDigest, runnerDigest: plan.runnerDigest, observations: obs.map(o => ({ ...o })), observedPass: liveObservedPass(plan, obs) } }

export interface SmokeManifestV2 {
  version: 2; recipeDigest: string; baseSha: string; headSha: string
  before: { steps: string; observedFailure: boolean; proof: { reference: string; excerpt: string; digest: string } }
  after: { steps: string; observedPass: boolean; proof: { reference: string; excerpt: string; digest: string } }
  smoke: { isolatedManifest: { reference: string; excerpt: string; digest: string }; observedPass: boolean; proof: { reference: string; excerpt: string; digest: string } }
  prodGuard: { before: string; after: string; unchanged: boolean }
  live: ManifestV2Live
}
/** Build only from the validated immutable plan and trusted backend observations. */
export function buildManifestV2(plan: LivePlan, obs: SmokeRunObservations): SmokeManifestV2 {
  const live = buildManifestV2Live(plan, obs.live)
  const proof = (reference: string, excerpt: string) => ({ reference, excerpt, digest: sha256Hex(excerpt) })
  const failing = obs.base.find(step => step.status !== 'pass') ?? obs.base[0]
  const beforeProof = proof(`before/${failing?.name ?? 'none'}`, failing?.output.excerpt || '(no output)')
  const afterText = obs.head.map(step => `${step.name} ${step.status} ${step.exitCode ?? '-'} ${step.output.sha256}`).join('\n') || '(no steps)'
  let afterExcerpt = Buffer.from(afterText, 'utf8').subarray(0, 4096).toString('utf8')
  while (Buffer.byteLength(afterExcerpt) > 4096) afterExcerpt = afterExcerpt.slice(0, -1)
  const summarize = (steps: StepResult[]) => steps.map(step => `${step.name} → ${step.status}`).join('\n') || '(no steps)'
  const liveText = canonicalJson(live.observations)
  const liveBytes = Buffer.from(liveText, 'utf8')
  let excerpt = liveBytes.subarray(0, 4096).toString('utf8')
  while (Buffer.byteLength(excerpt) > 4096) excerpt = excerpt.slice(0, -1)
  const complete = (steps: StepResult[]) => steps.length === plan.recipe.steps.length && steps.every((step, i) => step.name === plan.recipe.steps[i]?.name)
  return { version: 2, recipeDigest: plan.recipeDigest, baseSha: plan.baseSha, headSha: plan.headSha,
    before: { steps: summarize(obs.base), observedFailure: complete(obs.base) && obs.base.some(step => step.status !== 'pass'), proof: beforeProof },
    after: { steps: summarize(obs.head), observedPass: complete(obs.head) && obs.head.every(step => step.status === 'pass') && live.observedPass, proof: proof('after/steps', afterExcerpt) },
    smoke: { isolatedManifest: proof('live/stage', canonicalJson({ stageDigest: plan.stageDigest, runnerDigest: plan.runnerDigest })), observedPass: live.observedPass, proof: proof('live/observations', excerpt) },
    prodGuard: { before: obs.guardBefore, after: obs.guardAfter, unchanged: obs.guardBefore === obs.guardAfter }, live }
}
