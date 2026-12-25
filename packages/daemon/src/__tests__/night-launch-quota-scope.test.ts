// D7 night free-launch probe variant: live launch directory checks and a
// non-mutating sample read. Synthetic HOME + fake git only; no credentials.
import { expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectFreeLaunchQuotaScope, inspectQuotaLaunchScope } from '../usage/launch-scope.js'
import { __test_refreshOne, __test_setFetchOverride, usageForAdmission, usageForFreeLaunchAdmission } from '../usage/refresher.js'

const root = mkdtempSync(join(tmpdir(), 'night-scope-fixture-')), bin = join(root, 'bin'), home = join(root, 'home')
mkdirSync(bin); mkdirSync(home)
writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$1" in\n  rev-parse) if [ "$2" = --show-toplevel ]; then pwd; else printf '%s\\n' aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; fi ;;\n  ls-tree) ;;\n  *) exit 1 ;;\nesac\n`, { mode: 0o755 })
const config = { server: '', token: '', name: 'fixture' }
const env = { HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}` }
const fresh = () => { const project = mkdtempSync(join(root, 'project-')); return project }
const free = (projectPath: string, launchRelativePath = '', extra: Record<string, unknown> = {}) =>
  inspectFreeLaunchQuotaScope({ provider: 'codex', projectPath, launchRelativePath, config, env, ...extra })

test('a free launch in the bound project root is verified; a scheduled root launch is still refused', async () => {
  const project = fresh()
  expect((await free(project))?.commitSha).toBe('a'.repeat(40))
  expect(await inspectQuotaLaunchScope({ provider: 'codex', projectPath: project, worktreeRelativePath: '', config, env })).toBeNull()
})

test('an existing subdirectory is verified; missing, symlinked and escaping launch dirs fail closed', async () => {
  const project = fresh()
  mkdirSync(join(project, 'sub'))
  expect((await free(project, 'sub'))?.commitSha).toBe('a'.repeat(40))
  expect(await free(project, 'missing')).toBeNull()
  symlinkSync(join(project, 'sub'), join(project, 'link'))
  expect(await free(project, 'link')).toBeNull()
  expect(await free(project, '../elsewhere')).toBeNull()
  expect(await free(project, '/abs')).toBeNull()
})

test('live CLI-local configuration in the launch directory fails closed', async () => {
  // Each provider is judged by its own CLI-local files only (FIX-E1).
  for (const [provider, dir, file, content] of [['codex', '.codex', 'config.toml', 'model = "x"\n'], ['claude', '.claude', 'settings.local.json', '{}']] as const) {
    const project = fresh(); mkdirSync(join(project, dir)); writeFileSync(join(project, dir, file), content)
    expect(await free(project, '', { provider })).toBeNull()
  }
  const linked = fresh(); symlinkSync(join(root, 'nowhere'), join(linked, '.codex'))
  expect(await free(linked)).toBeNull()
})

test('on-disk .jerico/settings.json is held to the committed-config rule', async () => {
  const ok = fresh(); mkdirSync(join(ok, '.jerico')); writeFileSync(join(ok, '.jerico', 'settings.json'), '{"env":{"FOO":"bar"}}')
  expect((await free(ok))?.commitSha).toBe('a'.repeat(40))
  for (const content of ['{bad', '{"env":{"OPENAI_BASE_URL":"x"}}', '{"agentPaths":{"codex":"/wrapper"}}']) {
    const project = fresh(); mkdirSync(join(project, '.jerico')); writeFileSync(join(project, '.jerico', 'settings.json'), content)
    expect(await free(project)).toBeNull()
  }
})

test('provider overrides in the daemon environment fail closed', async () => {
  const project = fresh()
  expect(await free(project, '', { env: { ...env, CODEX_HOME: '/alternate' } })).toBeNull()
  expect(await free(project, '', { config: { ...config, agentPaths: { codex: '/wrapper' } } })).toBeNull()
})

test('the free-launch sample read never binds or invalidates the duty sample scope', async () => {
  const originalHome = process.env.HOME
  const isolated = mkdtempSync(join(tmpdir(), 'night-cache-home-')); process.env.HOME = isolated
  writeFileSync(join(isolated, '.claude.json'), '{}')
  const evidence = { complete: true, windows: [{ id: 'claude:0', scope: 'account' as const, percent: 20, resetsAt: null, valid: true }] }
  __test_setFetchOverride(async () => ({ ok: true, snapshot: { agent: 'claude', windows: [], admission: evidence, cost: null, identity: { plan: null, loginMethod: null, accountId: null }, fetchedAt: Date.now(), source: 'fixture', credentialSource: 'keychain' } }))
  try {
    await __test_refreshOne('claude')
    // Unbound clock: a night read under scope "night" sees evidence and binds nothing...
    expect(usageForFreeLaunchAdmission('claude', 'night').evidence).toEqual(evidence)
    // ...so the duty probe can still bind its own scope afterwards.
    expect(usageForAdmission('claude', 'duty').evidence).toEqual(evidence)
    // A different night scope now fails closed for that call only...
    expect(usageForFreeLaunchAdmission('claude', 'night').evidence).toBeNull()
    expect(usageForFreeLaunchAdmission('claude', null).evidence).toBeNull()
    // ...and the duty sample stays valid (the shared clock was not invalidated).
    expect(usageForAdmission('claude', 'duty').evidence).toEqual(evidence)
    expect(usageForFreeLaunchAdmission('claude', 'duty').evidence).toEqual(evidence)
  } finally { __test_setFetchOverride(null); process.env.HOME = originalHome }
})

test('night probe wire shape is exact and an unverifiable launch is reported unverified', async () => {
  const { isNightLaunchQuotaProbe, buildNightLaunchQuotaResult } = await import('../usage/night-launch-probe.js')
  const project = fresh()
  const msg = { type: 'night_launch_quota_probe', version: 1, requestId: 'q', attemptId: 'a', daemonId: 'd', projectId: 'p', provider: 'codex', model: null, projectPath: project, launchRelativePath: '' }
  expect(isNightLaunchQuotaProbe(msg)).toBe(true)
  expect(isNightLaunchQuotaProbe({ ...msg, extra: 1 })).toBe(false)
  expect(isNightLaunchQuotaProbe({ ...msg, version: 2 })).toBe(false)
  expect(isNightLaunchQuotaProbe({ ...msg, provider: 'agy' })).toBe(false)
  expect(isNightLaunchQuotaProbe({ ...msg, type: 'duty_quota_probe' })).toBe(false)
  const verified = await buildNightLaunchQuotaResult(msg as never, config, env)
  expect(verified).toMatchObject({ type: 'night_launch_quota_result', attemptId: 'a', scopeVerified: true, commitSha: 'a'.repeat(40), source: 'openai_wham' })
  const unverified = await buildNightLaunchQuotaResult({ ...msg, launchRelativePath: 'missing' } as never, config, env)
  expect(unverified).toMatchObject({ scopeVerified: false, commitSha: null })
})
