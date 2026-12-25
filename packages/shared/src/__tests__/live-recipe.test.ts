import { expect, test } from 'bun:test'
import { buildManifestV2Live, canonicalJson, liveObservedPass, parseRecipeV2, recipeDigest, sha256Hex, stageDigest } from '../live-recipe.js'
const live = { services: [{ name: 'web', argv: ['node', 'server.js'], cwd: '.', port: 4311, env: {} }], ready: { kind: 'http', service: 'web', path: '/health', expectStatus: 200, timeoutMs: 500 }, checks: [{ name: 'api', blob: 'a'.repeat(40), sha256: 'b'.repeat(64), timeoutMs: 1000 }], timeouts: { startMs: 1000, readyMs: 2000, checksMs: 3000, teardownMs: 1000 } } as const
const recipe = { version: 2, profile: 'smoke', port: 4311, steps: [{ name: 'test', run: 'node test.js' }], live }
const ts = '2026-11-16T00:00:00.000Z'
const observations = [{ phase: 'port_free', ok: true, at: ts }, { phase: 'started', ok: true, at: ts }, { phase: 'ready', ok: true, at: ts }, { phase: 'check', check: 'api', ok: true, at: ts }, { phase: 'terminated', ok: true, at: ts }, { phase: 'gone', ok: true, at: ts }] as const
const plan = { recipe, recipeDigest: 'a'.repeat(64), stageDigest: 'b'.repeat(64), runnerDigest: 'c'.repeat(64), baseSha: 'd'.repeat(40), headSha: 'e'.repeat(40) }
test('canonical hashing vectors and closed recipe parser', () => {
  expect(canonicalJson({ z: 2, a: { y: 1, x: ['ok', true] } })).toBe('{"a":{"x":["ok",true],"y":1},"z":2}')
  expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  expect(recipeDigest('abc')).toBe(sha256Hex('abc'))
  expect(stageDigest(live as never)).toBe('070589355effeb6833f4bb8e3dd690e27a8dfb4b569c57c4247d943504f3243d')
  expect(parseRecipeV2(JSON.stringify(recipe)).ok).toBe(true)
  expect(parseRecipeV2(JSON.stringify({ ...recipe, extra: true })).ok).toBe(false)
  expect(parseRecipeV2(JSON.stringify({ ...recipe, steps: [{ name: '..', run: 'true' }] })).ok).toBe(false)
  expect(parseRecipeV2(JSON.stringify({ ...recipe, live: { ...live, services: [{ ...live.services[0], cwd: '../outside' }] } })).ok).toBe(false)
  expect(parseRecipeV2(JSON.stringify({ ...recipe, live: { ...live, checks: [] } })).ok).toBe(false)
  expect(parseRecipeV2(JSON.stringify({ ...recipe, live: { ...live, services: [{ ...live.services[0], argv: ['../outside'] }] } })).ok).toBe(false)
})
test('only ordered successful runner observations build a passing live manifest', () => {
  expect(liveObservedPass(plan as never, [...observations] as never)).toBe(true)
  expect(buildManifestV2Live(plan as never, [...observations] as never)).toMatchObject({ observedPass: true, stageDigest: plan.stageDigest, runnerDigest: plan.runnerDigest })
  expect(liveObservedPass(plan as never, observations.slice(0, -1) as never)).toBe(false)
  expect(liveObservedPass(plan as never, observations.map(x => x.phase === 'check' ? { ...x, ok: false } : x) as never)).toBe(false)
  expect(liveObservedPass(plan as never, [observations[1], observations[0], ...observations.slice(2)] as never)).toBe(false)
})
test('the pure v2 manifest derives differential and live evidence from observations', async () => {
  const { buildManifestV2 } = await import('../live-recipe.js')
  const step = (status: 'pass' | 'fail') => ({ name: 'test', status, exitCode: status === 'pass' ? 0 : 1, durationMs: 12, output: { excerpt: 'captured', truncated: false, sha256: sha256Hex('captured') } })
  const result = buildManifestV2(plan as never, { base: [step('fail')], head: [step('pass')], live: [...observations] as never, guardBefore: 'same', guardAfter: 'same' })
  expect(result).toMatchObject({ version: 2, before: { observedFailure: true, proof: { reference: 'before/test' } }, after: { observedPass: true, proof: { reference: 'after/steps' } }, live: { observedPass: true }, prodGuard: { unchanged: true } })
  expect(result.before.proof.digest).toBe(sha256Hex(result.before.proof.excerpt))
  expect(result.after.proof.excerpt).toBe(`test pass 0 ${sha256Hex('captured')}`)
  expect(result.smoke.proof.reference).toBe('live/observations')
  expect(result.smoke.isolatedManifest).toMatchObject({ reference: 'live/stage', excerpt: canonicalJson({ stageDigest: plan.stageDigest, runnerDigest: plan.runnerDigest }) })
  expect(buildManifestV2(plan as never, { base: [step('fail')], head: [step('pass')], live: [], guardBefore: 'same', guardAfter: 'same' }).after.observedPass).toBe(false)
})
