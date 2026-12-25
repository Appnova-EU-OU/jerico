import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backgroundAuthStatus, disableBackgroundAuth, enableBackgroundAuth } from '../usage/background-auth.js'
import { __test_refreshOne, __test_setFetchOverride, usageForAdmission, usageForHealth } from '../usage/refresher.js'
import { fetchClaudeUsage } from '../usage/providers/claude.js'

const env = { ...process.env }
const originalFetch = globalThis.fetch
let home: string
let counter: string
const secret = 'synthetic-background-token-123'
function stub(expiry = Date.now() + 60_000, delay = false) {
  const script = join(home, 'security-stub')
  const data = JSON.stringify({ claudeAiOauth: { accessToken: secret, refreshToken: 'synthetic-refresh-token', scopes: ['user:profile'], expiresAt: expiry } })
  writeFileSync(script, `#!/bin/sh\nprintf x >> '${counter}'\n${delay ? 'sleep 0.2\n' : ''}printf '%s' '${data}'\n`, { mode: 0o700 })
  process.env.JERICO_TEST_SECURITY_BIN = script
}
const body = JSON.stringify({ limits: [{ kind: 'session', group: 'session', percent: 1, severity: 'normal', resets_at: null, scope: null, is_active: true }] })
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'quota-background-'))
  counter = join(home, 'calls')
  process.env.HOME = home
  process.env.JERICO_TEST_KEYCHAIN_PLATFORM = 'darwin'
  delete process.env.JERICO_TEST_SECURITY_ARGS
  stub()
  writeFileSync(join(home, '.claude.json'), '{}')
  disableBackgroundAuth()
  globalThis.fetch = async () => new Response(body, { status: 200 })
})
afterEach(() => {
  __test_setFetchOverride(null)
  disableBackgroundAuth()
  globalThis.fetch = originalFetch
  for (const key of ['HOME', 'JERICO_TEST_KEYCHAIN_PLATFORM', 'JERICO_TEST_SECURITY_BIN', 'JERICO_TEST_SECURITY_ARGS']) {
    if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key]
  }
})
test('interactive result survives a generation change and later enable does not invalidate it', async () => {
  expect(await enableBackgroundAuth()).toBe(true)
  let finish!: (value: any) => void
  __test_setFetchOverride(() => new Promise(resolve => { finish = resolve }))
  const pending = __test_refreshOne('claude', { allowInteractive: true })
  disableBackgroundAuth()
  const evidence = { complete: true, windows: [{ id: 'claude:0', scope: 'account' as const, percent: 20, resetsAt: null, valid: true }] }
  finish({ ok: true, snapshot: { agent: 'claude', windows: [], admission: evidence, cost: null, identity: { plan: null, loginMethod: null, accountId: null }, fetchedAt: Date.now(), source: 'interactive-fixture', credentialSource: 'keychain' } })
  await pending
  expect(usageForHealth().find(e => e.agent === 'claude')?.source).toBe('interactive-fixture')
  expect(usageForAdmission('claude', 'interactive-scope').evidence).toEqual(evidence)
  expect(await enableBackgroundAuth()).toBe(true)
  expect(usageForAdmission('claude', 'interactive-scope').evidence).toEqual(evidence)
})
test('enabling background auth does not invalidate a successful interactive sample', async () => {
  await __test_refreshOne('claude', { allowInteractive: true })
  const evidence = usageForAdmission('claude', 'interactive-scope').evidence
  expect(evidence).not.toBeNull()
  expect(await enableBackgroundAuth()).toBe(true)
  expect(usageForAdmission('claude', 'interactive-scope').evidence).toEqual(evidence)
})
test('enable reads once; background sampling uses memory and never serializes or logs the token; disable invalidates admission', async () => {
  const logs: string[] = []
  const originalLog = console.log
  console.log = (...args: unknown[]) => { logs.push(JSON.stringify(args)) }
  try {
    expect(await enableBackgroundAuth()).toBe(true)
    expect(readFileSync(counter, 'utf8')).toBe('x')
    await __test_refreshOne('claude')
    expect(backgroundAuthStatus()).toBe('authorized')
    expect(usageForAdmission('claude', 'scope').evidence).not.toBeNull()
    await __test_refreshOne('claude')
    expect(readFileSync(counter, 'utf8')).toBe('x')
    expect(JSON.stringify(usageForHealth()) + logs.join('')).not.toContain(secret)
    expect(JSON.stringify(usageForHealth()) + logs.join('')).not.toContain('synthetic-refresh-token')
    disableBackgroundAuth()
    expect(usageForAdmission('claude', 'scope').evidence).toBeNull()
    const result = await fetchClaudeUsage({ allowInteractive: false })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('keychain_deferred')
  } finally { console.log = originalLog }
})
test('expiry, HOME change, and preferred credential source evict', async () => {
  stub(Date.now() + 60_000)
  expect(await enableBackgroundAuth()).toBe(true)
  const now = Date.now
  try { Date.now = () => now() + 61_000; expect(backgroundAuthStatus()).toBe('expired') } finally { Date.now = now }
  stub(); expect(await enableBackgroundAuth()).toBe(true)
  writeFileSync(join(home, '.claude.json'), '{"userID":"changed"}')
  expect(backgroundAuthStatus()).toBe('evicted:home_changed')
  expect(await enableBackgroundAuth()).toBe(true)
  mkdirSync(join(home, '.claude'))
  writeFileSync(join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'synthetic-other' } }))
  expect(backgroundAuthStatus()).toBe('evicted:source_changed')
  const result = await fetchClaudeUsage({ allowInteractive: false })
  expect(result.ok).toBe(false)
  if (!result.ok) expect(result.code).toBe('keychain_deferred')
})
for (const code of [401, 403]) test(`HTTP ${code} evicts`, async () => {
  expect(await enableBackgroundAuth()).toBe(true)
  globalThis.fetch = async () => new Response('', { status: code })
  await fetchClaudeUsage({ allowInteractive: false })
  expect(backgroundAuthStatus()).toBe('evicted:rejected')
})
test('late enable and late fetch cannot survive disable', async () => {
  stub(Date.now() + 60_000, true)
  const pending = enableBackgroundAuth()
  disableBackgroundAuth()
  expect(await pending).toBe(false)
  expect(backgroundAuthStatus()).toBe('not_authorized')
  stub(); expect(await enableBackgroundAuth()).toBe(true)
  let finish!: (value: Response) => void
  globalThis.fetch = () => new Promise<Response>((resolve) => { finish = resolve })
  const request = fetchClaudeUsage({ allowInteractive: false })
  await Bun.sleep(5)
  disableBackgroundAuth()
  finish(new Response(body, { status: 200 }))
  const result = await request
  expect(result.ok).toBe(false)
  if (!result.ok) expect(result.code).toBe('keychain_deferred')
})
test('fresh process starts deferred and does not inherit authorization', async () => {
  expect(await enableBackgroundAuth()).toBe(true)
  const authUrl = new URL('../usage/background-auth.ts', import.meta.url).href
  const providerUrl = new URL('../usage/providers/claude.ts', import.meta.url).href
  const script = `import {backgroundAuthStatus} from ${JSON.stringify(authUrl)}; import {fetchClaudeUsage} from ${JSON.stringify(providerUrl)}; const r=await fetchClaudeUsage({allowInteractive:false}); console.log(JSON.stringify({state:backgroundAuthStatus(),fault:r.ok?'ok':r.code}))`
  const child = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env }, stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(child.stdout).text()
  expect(await child.exited).toBe(0)
  expect(JSON.parse(out)).toEqual({ state: 'not_authorized', fault: 'keychain_deferred' })
  expect(readFileSync(counter, 'utf8')).toBe('x')
})
test('rejected background sample invalidates earlier admission', async () => {
  expect(await enableBackgroundAuth()).toBe(true)
  await __test_refreshOne('claude')
  expect(usageForAdmission('claude', 'scope').evidence).not.toBeNull()
  globalThis.fetch = async () => new Response('', { status: 401 })
  await __test_refreshOne('claude')
  expect(usageForAdmission('claude', 'scope').evidence).toBeNull()
  expect(backgroundAuthStatus()).toBe('evicted:rejected')
})
test('rejection invalidates an ordinary interactive sample too', async () => {
  expect(await enableBackgroundAuth()).toBe(true)
  await __test_refreshOne('claude', { allowInteractive: true })
  expect(usageForAdmission('claude', 'scope').evidence).not.toBeNull()
  globalThis.fetch = async () => new Response('', { status: 403 })
  await __test_refreshOne('claude')
  expect(usageForAdmission('claude', 'scope').evidence).toBeNull()
})

for (const status of [401, 403]) test(`refresh records rejected ${status} as stale and invalidates admission`, async () => {
  expect(await enableBackgroundAuth()).toBe(true)
  await __test_refreshOne('claude')
  const before = usageForHealth().find(e => e.agent === 'claude')!
  expect(usageForAdmission('claude', 'scope').evidence).not.toBeNull()
  const logs: string[] = [], original = console.log
  console.log = (...args: unknown[]) => { logs.push(JSON.stringify(args)) }
  try {
    globalThis.fetch = async () => new Response('', { status })
    await __test_refreshOne('claude')
    const after = usageForHealth().find(e => e.agent === 'claude')!
    expect(after.faultCode).toBe(status === 401 ? 'unauthorized' : 'scope_insufficient')
    expect(after.stale).toBe(true); expect(after.fetchedAt).toBe(before.fetchedAt)
    expect(usageForAdmission('claude', 'scope').evidence).toBeNull()
    expect(backgroundAuthStatus()).toBe('evicted:rejected')
    expect(logs.join('')).toContain('usage.refresh.failed'); expect(logs.join('')).not.toContain(secret)
  } finally { console.log = original }
})
test('late rejection after re-enable cannot overwrite the newer generation', async () => {
  expect(await enableBackgroundAuth()).toBe(true)
  await __test_refreshOne('claude')
  let finish!: (response: Response) => void
  globalThis.fetch = () => new Promise<Response>(resolve => { finish = resolve })
  const pending = __test_refreshOne('claude')
  await Bun.sleep(5)
  disableBackgroundAuth(); expect(await enableBackgroundAuth()).toBe(true)
  finish(new Response('', {status: 401})); await pending
  expect(backgroundAuthStatus()).toBe('authorized')
  expect(usageForHealth().find(e => e.agent === 'claude')!.faultCode).toBeNull()
})

test('volatile writes retain authorization; identity and settings changes evict with sanitized category', async () => {
 const path=join(home,'.claude.json'); mkdirSync(join(home,'.claude'))
 const settings=join(home,'.claude/settings.json'); writeFileSync(settings,'{"theme":"dark"}')
 const baseline={oauthAccount:{accountUuid:'a',organizationUuid:'b',emailAddress:'c',profileFetchedAt:1},userID:'u',customApiKeyResponses:{approved:['a']},env:{DISABLE_TELEMETRY:'1'},mcpServers:{}}
 writeFileSync(path,JSON.stringify(baseline)); expect(await enableBackgroundAuth()).toBe(true)
 writeFileSync(path,JSON.stringify({...baseline,numStartups:1,pluginUsage:{x:1},promptQueueUseCount:4,tipsHistory:[],cachedGrowthBookFeatures:{},oauthAccount:{...baseline.oauthAccount,profileFetchedAt:2},projects:{other:{lastCost:1}}},null,2)); expect(backgroundAuthStatus()).toBe('authorized')
 for(const mutate of [(s:any)=>s.oauthAccount.accountUuid='x',(s:any)=>s.oauthAccount.organizationUuid='x',(s:any)=>s.oauthAccount.emailAddress='x',(s:any)=>s.userID='x',(s:any)=>s.customApiKeyResponses.approved.push('x'),(s:any)=>s.env.DISABLE_TELEMETRY='0',(s:any)=>s.mcpServers.server={command:'x'}]) {
  writeFileSync(path,JSON.stringify(baseline)); expect(await enableBackgroundAuth()).toBe(true)
  const changed=structuredClone(baseline); mutate(changed); writeFileSync(path,JSON.stringify(changed))
  expect(backgroundAuthStatus()).toBe('evicted:home_changed')
 }
 writeFileSync(path,JSON.stringify(baseline)); expect(await enableBackgroundAuth()).toBe(true)
 writeFileSync(settings,'{"theme":"light"}'); expect(backgroundAuthStatus()).toBe('evicted:home_changed')
})

test('interactive success with an identity change drops even when background auth is enabled', async () => {
  expect(await enableBackgroundAuth()).toBe(true)
  let finish!: (value: any) => void
  __test_setFetchOverride(() => new Promise(resolve => { finish = resolve }))
  const pending = __test_refreshOne('claude', { allowInteractive: true })
  writeFileSync(join(home, '.claude.json'), '{"userID":"changed"}')
  const evidence = { complete: true, windows: [{ id: 'claude:0', scope: 'account' as const, percent: 20, resetsAt: null, valid: true }] }
  finish({ ok: true, snapshot: { agent: 'claude', windows: [], admission: evidence, cost: null, identity: { plan: null, loginMethod: null, accountId: null }, fetchedAt: Date.now(), source: 'interactive-fixture', credentialSource: 'keychain' } })
  await pending
  expect(usageForAdmission('claude', 'interactive-scope').evidence).toBeNull()
})

test('interactive success with unchanged HOME commits across Disable and re-Enable during fetch', async () => {
  expect(await enableBackgroundAuth()).toBe(true)
  let finish!: (value: any) => void
  __test_setFetchOverride(() => new Promise(resolve => { finish = resolve }))
  const pending = __test_refreshOne('claude', { allowInteractive: true })
  disableBackgroundAuth()
  expect(await enableBackgroundAuth()).toBe(true)
  const evidence = { complete: true, windows: [{ id: 'claude:0', scope: 'account' as const, percent: 20, resetsAt: null, valid: true }] }
  finish({ ok: true, snapshot: { agent: 'claude', windows: [], admission: evidence, cost: null, identity: { plan: null, loginMethod: null, accountId: null }, fetchedAt: Date.now(), source: 'interactive-fixture', credentialSource: 'keychain' } })
  await pending
  expect(usageForAdmission('claude', 'interactive-scope').evidence).toEqual(evidence)
})

test('disable drops a background acquisition even when it did not use a retained credential', async () => {
  const snapshot = (source: string) => ({ ok: true as const, snapshot: { agent: 'claude', windows: [], admission: { complete: true, windows: [{ id: 'claude:0', scope: 'account' as const, percent: 20, resetsAt: null, valid: true }] }, cost: null, identity: { plan: null, loginMethod: null, accountId: null }, fetchedAt: Date.now(), source, credentialSource: 'keychain' } })
  __test_setFetchOverride(async () => snapshot('before-disable'))
  await __test_refreshOne('claude', { allowInteractive: true })
  let finish!: (value: any) => void
  __test_setFetchOverride(() => new Promise(resolve => { finish = resolve }))
  const pending = __test_refreshOne('claude')
  disableBackgroundAuth()
  finish(snapshot('after-disable'))
  await pending
  expect(usageForHealth().find(entry => entry.agent === 'claude')?.source).toBe('before-disable')
})
