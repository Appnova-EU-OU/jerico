import { expect, test } from 'bun:test'
import { __test_refreshOne, __test_setFetchOverride, usageForAdmission, usageForHealth } from '../usage/refresher.js'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// Mirrors the subset of the server quota decision function this test relies on
// (fault, stale, allowed). The daemon suite ships in the open-core export, where the
// server package is absent, so it cannot import the server's decision function.
type QuotaSample={revision:number;ageMs:number|null;fault:string|null;scopeVerified:boolean;complete:boolean;windows:{scope:string;percent:number|null;valid:boolean}[]}
function decideDutyQuota(sample:QuotaSample,elapsedMs:number,_now:number):{decision:'allowed'|'skipped';detail:string}{
  if(!sample.scopeVerified)return{decision:'skipped',detail:'scope_unverified'}
  if(sample.fault)return{decision:'skipped',detail:'fault'}
  if(sample.ageMs===null||sample.ageMs+elapsedMs>600_000)return{decision:'skipped',detail:'stale'}
  if(!sample.complete||!sample.windows.some(w=>w.scope==='account'))return{decision:'skipped',detail:'incomplete'}
  if(sample.windows.some(w=>w.scope==='account'&&w.percent!==null&&w.percent>80))return{decision:'skipped',detail:'over_limit'}
  return{decision:'allowed',detail:'within_limit'}
}
test('newer refresh fault invalidates retained success and advances revision',async()=>{
 const evidence={complete:true,windows:[{id:'codex:0',scope:'account' as const,percent:20,resetsAt:null,valid:true}]}
 __test_setFetchOverride(async()=>({ok:true,snapshot:{agent:'codex',windows:[],admission:evidence,cost:null,identity:{plan:null,loginMethod:null,accountId:null},fetchedAt:Date.now(),source:'fixture'}}))
 try {await __test_refreshOne('codex');const first=usageForAdmission('codex');expect(first.evidence).toEqual(evidence);expect(first.fault).toBeNull();expect(first.ageMs).not.toBeNull()
 __test_setFetchOverride(async()=>({ok:false,code:'network',detail:'private detail',at:Date.now()}));await __test_refreshOne('codex');const second=usageForAdmission('codex');expect(second.revision).toBe(first.revision+1);expect(second.fault).toBe('network');expect(second.evidence).toEqual(evidence)} finally {__test_setFetchOverride(null)}
})

test('Claude deferral preserves only eligible scope-bound evidence and the original age',async()=>{
 const originalHome=process.env.HOME;process.env.HOME=mkdtempSync(join(tmpdir(),'quota-cache-home-'))
 const { usageForHealth } = await import('../usage/refresher.js')
 const evidence={complete:true,windows:[{id:'claude:0',scope:'account' as const,percent:20,resetsAt:null,valid:true}]}
 const success=async()=>({ok:true as const,snapshot:{agent:'claude',windows:[],admission:evidence,cost:null,identity:{plan:null,loginMethod:null,accountId:null},fetchedAt:Date.now(),source:'fixture',credentialSource:'keychain' as const}})
 const failure=(code:'keychain_deferred'|'interactive_deferred'|'network')=>async()=>({ok:false as const,code,detail:'fixture',at:Date.now()})
 const decision=(scope:string|null,elapsed=0)=>{const a=usageForAdmission('claude',scope);return decideDutyQuota({type:'duty_quota_result',version:1,requestId:'q',runId:'r',provider:'claude',model:null,source:'anthropic_usage',revision:a.revision,ageMs:a.ageMs,fault:a.fault,scopeVerified:scope!==null,commitSha:'a'.repeat(40),complete:a.evidence?.complete ?? false,windows:a.evidence?.windows ?? []},elapsed,Date.now())}
 try {
  __test_setFetchOverride(success);await __test_refreshOne('claude');expect(decision('scope-a').decision).toBe('allowed')
  const original=usageForAdmission('claude','scope-a').ageMs!
  __test_setFetchOverride(failure('keychain_deferred'));await __test_refreshOne('claude')
  expect(decision('scope-a').decision).toBe('allowed');expect(usageForAdmission('claude','scope-a').ageMs!).toBeGreaterThanOrEqual(original)
  expect(usageForHealth().find(e=>e.agent==='claude')?.faultCode).toBe('keychain_deferred')
  expect(decision('scope-a',600001).detail).toBe('stale')
  expect(decision('scope-b').detail).toBe('fault');expect(decision('scope-a').detail).toBe('fault')
  __test_setFetchOverride(success);await __test_refreshOne('claude');decision('scope-a')
  __test_setFetchOverride(failure('network'));await __test_refreshOne('claude')
  __test_setFetchOverride(failure('keychain_deferred'));await __test_refreshOne('claude');expect(decision('scope-a').detail).toBe('fault')
  __test_setFetchOverride(success);await __test_refreshOne('claude');decision('scope-a')
  __test_setFetchOverride(failure('interactive_deferred'));await __test_refreshOne('claude');expect(decision('scope-a').detail).toBe('fault')
 } finally {__test_setFetchOverride(null);process.env.HOME=originalHome}
})

test('healthy Claude evidence is invalidated by scope or HOME changes and recovers after refresh', async()=>{
 const originalHome=process.env.HOME;const home=mkdtempSync(join(tmpdir(),'quota-cache-home-'));process.env.HOME=home
 writeFileSync(join(home,'.claude.json'),'{}')
 const evidence={complete:true,windows:[{id:'claude:0',scope:'account' as const,percent:20,resetsAt:null,valid:true}]}
 __test_setFetchOverride(async()=>({ok:true,snapshot:{agent:'claude',windows:[],admission:evidence,cost:null,identity:{plan:null,loginMethod:null,accountId:null},fetchedAt:Date.now(),source:'fixture',credentialSource:'keychain'}}))
 try {
  await __test_refreshOne('claude');expect(usageForAdmission('claude','a').evidence).toEqual(evidence)
  expect(usageForAdmission('claude','b').evidence).toBeNull();expect(usageForAdmission('claude','a').evidence).toBeNull()
  await __test_refreshOne('claude');expect(usageForAdmission('claude','b').evidence).toEqual(evidence)
  writeFileSync(join(home,'.claude.json'),'{"numStartups":1}')
  expect(usageForAdmission('claude','b').evidence).toEqual(evidence)
  await __test_refreshOne('claude');writeFileSync(join(home,'.claude.json'),'{"numStartups":2}')
  expect(usageForAdmission('claude','b').evidence).toEqual(evidence)
  writeFileSync(join(home,'.claude.json'),'{"userID":"changed"}')
  expect(usageForAdmission('claude','b').evidence).toBeNull()
 } finally {__test_setFetchOverride(null);process.env.HOME=originalHome}
})

test('semantic HOME and real Git launch scope preserve volatility while fencing identity and project policy', async () => {
 const { execFileSync } = await import('node:child_process')
 const { mkdirSync } = await import('node:fs')
 const { inspectQuotaLaunchScope, claudeHomeFingerprint } = await import('../usage/launch-scope.js')
 const home = mkdtempSync(join(tmpdir(), 'quota-semantic-home-')), project = mkdtempSync(join(tmpdir(), 'quota-semantic-repo-')), target = join(project, 'worktree')
 execFileSync('git', ['init', '-q', project]); execFileSync('git', ['-C', project, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture'])
 const oldHome = process.env.HOME; process.env.HOME = home; mkdirSync(join(home, '.claude'))
 const file=join(home,'.claude.json'), settings=join(home,'.claude/settings.json')
 let state: any = {oauthAccount:{accountUuid:'a',organizationUuid:'b',emailAddress:'c',profileFetchedAt:1},userID:'u',customApiKeyResponses:{approved:['x']},env:{DISABLE_TELEMETRY:'1'},mcpServers:{},projects:{[project]:{hasTrustDialogAccepted:true},[target]:{mcpServers:{}}}}
 const write=()=>writeFileSync(file,JSON.stringify(state)); write(); writeFileSync(settings,'{"theme":"dark","verbose":false}')
 const input={provider:'claude' as const,projectPath:project,worktreeRelativePath:'worktree',gitBudgetMs:10000,config:{server:'',token:'',name:'fixture'},env:{HOME:home,PATH:process.env.PATH}}
 const scope=async()=>(await inspectQuotaLaunchScope(input))?.fingerprint ?? null
 const evidence={complete:true,windows:[{id:'claude:0',scope:'account' as const,percent:20,resetsAt:null,valid:true}]}
 __test_setFetchOverride(async()=>({ok:true,snapshot:{agent:'claude',windows:[],admission:evidence,cost:null,identity:{plan:null,loginMethod:null,accountId:null},fetchedAt:Date.now(),source:'fixture',credentialSource:'keychain'}}))
 try {
  const baseline=await scope(), baselineHome=claudeHomeFingerprint(); expect(baseline).not.toBeNull(); await __test_refreshOne('claude')
  Object.assign(state,{numStartups:2,pluginUsage:{count:2},promptQueueUseCount:3,tipsHistory:['x'],cachedGrowthBookFeatures:{x:true}}); state.oauthAccount.profileFetchedAt=2; state.projects.other={lastCost:1}; state.projects[target].lastCost=42; write()
  writeFileSync(settings,'{ "verbose": false, "theme": "dark" }'); expect(claudeHomeFingerprint()).toBe(baselineHome); expect(await scope()).toBe(baseline); expect(usageForAdmission('claude',await scope()).evidence).toEqual(evidence)
  state.numStartups=3; state.projects.newProject={lastCost:9}; write(); expect(await scope()).toBe(baseline); expect(usageForAdmission('claude',await scope()).evidence).toEqual(evidence)
  for (const mutate of [(s:any)=>s.oauthAccount.accountUuid='z',(s:any)=>s.oauthAccount.organizationUuid='z',(s:any)=>s.oauthAccount.emailAddress='z',(s:any)=>s.userID='z',(s:any)=>s.customApiKeyResponses.approved.push('z'),(s:any)=>s.env.DISABLE_TELEMETRY='0',(s:any)=>s.mcpServers.example={command:'x'}]) {
   const saved=JSON.stringify(state); mutate(state); write(); expect(claudeHomeFingerprint()).not.toBe(baselineHome); expect(await scope()).not.toBe(baseline); expect(usageForAdmission('claude',await scope()).evidence).toBeNull(); state=JSON.parse(saved); write(); await __test_refreshOne('claude')
  }
  for (const mutate of [(s:any)=>s.projects[project].hasTrustDialogAccepted=false,(s:any)=>s.projects[target].mcpServers.example={command:'x'}]) {
   const saved=JSON.stringify(state); mutate(state); write(); expect(claudeHomeFingerprint()).toBe(baselineHome); expect(await scope()).not.toBe(baseline); expect(usageForAdmission('claude',baseline).evidence).toEqual(evidence); expect(usageForAdmission('claude',await scope()).evidence).toBeNull(); state=JSON.parse(saved); write(); await __test_refreshOne('claude')
  }
  writeFileSync(settings,'{"theme":"light","verbose":false}'); expect(claudeHomeFingerprint()).not.toBe(baselineHome); expect(await scope()).not.toBe(baseline); writeFileSync(settings,'{"theme":"dark","verbose":false}')
  state.pluginUsage={primaryApiKey:'bad'}; write(); expect(claudeHomeFingerprint()).toBeNull(); expect(await scope()).toBeNull()
  state.pluginUsage={}; state.projects.other={env:{ANTHROPIC_API_KEY:'bad'}}; write(); expect(claudeHomeFingerprint()).toBeNull(); expect(await scope()).toBeNull()
  state.projects.other={}; state.pluginUsage={data:'x'.repeat(1536*1024)}; write(); expect(claudeHomeFingerprint()).not.toBeNull(); expect(await scope()).not.toBeNull()
  state.pluginUsage={data:'x'.repeat(8*1024*1024)}; write(); expect(claudeHomeFingerprint()).toBeNull(); expect(await scope()).toBeNull()
 } finally { __test_setFetchOverride(null); process.env.HOME=oldHome }
}, 30000)

for (const mode of ['trailing', 'symlink'] as const) test(`project policy tracks ${mode} paths and distinct alias entries`, async () => {
 const { execFileSync } = await import('node:child_process')
 const { mkdirSync, realpathSync, symlinkSync } = await import('node:fs')
 const { inspectQuotaLaunchScope } = await import('../usage/launch-scope.js')
 const base = mkdtempSync(join(tmpdir(), 'quota-alias-')), home = join(base, 'home'), parent = join(base, 'actual'), alias = join(base, 'alias')
 mkdirSync(home); mkdirSync(parent); symlinkSync(parent, alias)
 const project = join(parent, 'repo'), viaAlias = join(alias, 'repo')
 mkdirSync(project); execFileSync('git', ['init', '-q', project]); execFileSync('git', ['-C', project, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture'])
 const canonical = realpathSync.native(project), file = join(home, '.claude.json')
 const input = { provider: 'claude' as const, projectPath: project + '/', worktreeRelativePath: 'worktree', config: { server: '', token: '', name: 'fixture' }, env: { HOME: home, PATH: process.env.PATH } }
 const fingerprint = async () => (await inspectQuotaLaunchScope(input))?.fingerprint ?? null
 let state: any = { projects: { [project]: { hasTrustDialogAccepted: true } } }
 const write = () => writeFileSync(file, JSON.stringify(state))
 if (mode === 'trailing') {
  write(); const trailing = await fingerprint(); expect(trailing).not.toBeNull()
  state.projects[project].hasTrustDialogAccepted = false; write(); expect(await fingerprint()).not.toBe(trailing)
  return
 }
 input.projectPath = viaAlias; state = { projects: { [canonical]: { hasTrustDialogAccepted: true } } }; write()
 const symlinked = await fingerprint(); expect(symlinked).not.toBeNull()
 state.projects[canonical].hasTrustDialogAccepted = false; write(); expect(await fingerprint()).not.toBe(symlinked)
  state.projects[viaAlias] = { mcpServers: { first: {} } }; write(); const both = await fingerprint()
  state.projects[viaAlias].mcpServers.first = { command: 'changed' }; write(); expect(await fingerprint()).not.toBe(both)
})

test('interactive success across an identity change drops and never rebinds to the new HOME', async () => {
  const originalHome = process.env.HOME
  const home = mkdtempSync(join(tmpdir(), 'quota-cache-home-'))
  process.env.HOME = home
  const file = join(home, '.claude.json')
  writeFileSync(file, '{}')
  const evidence = { complete: true, windows: [{ id: 'claude:0', scope: 'account' as const, percent: 20, resetsAt: null, valid: true }] }
  const snap = (source: string) => ({ agent: 'claude', windows: [], admission: evidence, cost: null, identity: { plan: null, loginMethod: null, accountId: null }, fetchedAt: Date.now(), source, credentialSource: 'keychain' as const })
  let finish!: (value: any) => void
  try {
    __test_setFetchOverride(async () => ({ ok: true as const, snapshot: snap('fixture-a') }))
    await __test_refreshOne('claude', { allowInteractive: true })
    expect(usageForAdmission('claude', 'scope').evidence).toEqual(evidence)
    expect(usageForHealth().find(e => e.agent === 'claude')!.source).toBe('fixture-a')
    __test_setFetchOverride(() => new Promise(resolve => { finish = resolve }))
    const pending = __test_refreshOne('claude', { allowInteractive: true })
    writeFileSync(file, '{"userID":"changed"}')
    finish({ ok: true, snapshot: snap('fixture-b') })
    await pending
    expect(usageForAdmission('claude', 'scope').evidence).toBeNull()
    expect(usageForHealth().find(e => e.agent === 'claude')!.source).toBe('fixture-a')
  } finally {
    __test_setFetchOverride(null)
    process.env.HOME = originalHome
  }
})

test('switching back to the original identity does not revive dropped admission until a fresh success', async () => {
  const originalHome = process.env.HOME
  const home = mkdtempSync(join(tmpdir(), 'quota-cache-home-'))
  process.env.HOME = home
  const file = join(home, '.claude.json')
  writeFileSync(file, '{}')
  const evidence = { complete: true, windows: [{ id: 'claude:0', scope: 'account' as const, percent: 20, resetsAt: null, valid: true }] }
  const snap = (source: string) => ({ agent: 'claude', windows: [], admission: evidence, cost: null, identity: { plan: null, loginMethod: null, accountId: null }, fetchedAt: Date.now(), source, credentialSource: 'keychain' as const })
  let finish!: (value: any) => void
  try {
    __test_setFetchOverride(async () => ({ ok: true as const, snapshot: snap('fixture-a') }))
    await __test_refreshOne('claude', { allowInteractive: true })
    expect(usageForAdmission('claude', 'scope').evidence).toEqual(evidence)
    __test_setFetchOverride(() => new Promise(resolve => { finish = resolve }))
    const pending = __test_refreshOne('claude', { allowInteractive: true })
    writeFileSync(file, '{"userID":"changed"}')
    finish({ ok: true, snapshot: snap('fixture-b') })
    await pending
    writeFileSync(file, '{}')
    expect(usageForAdmission('claude', 'scope').evidence).toBeNull()
    __test_setFetchOverride(async () => ({ ok: true as const, snapshot: snap('fixture-c') }))
    await __test_refreshOne('claude', { allowInteractive: true })
    expect(usageForAdmission('claude', 'scope').evidence).toEqual(evidence)
  } finally {
    __test_setFetchOverride(null)
    process.env.HOME = originalHome
  }
})

test('null baseline and valid-to-null baseline fail closed', async () => {
  const originalHome = process.env.HOME
  const home = mkdtempSync(join(tmpdir(), 'quota-cache-home-'))
  process.env.HOME = home
  const file = join(home, '.claude.json')
  const evidence = { complete: true, windows: [{ id: 'claude:0', scope: 'account' as const, percent: 20, resetsAt: null, valid: true }] }
  const snap = (source: string) => ({ agent: 'claude', windows: [], admission: evidence, cost: null, identity: { plan: null, loginMethod: null, accountId: null }, fetchedAt: Date.now(), source, credentialSource: 'keychain' as const })
  try {
    writeFileSync(file, '{"primaryApiKey":"x"}')
    __test_setFetchOverride(async () => ({ ok: true as const, snapshot: snap('null-null') }))
    await __test_refreshOne('claude', { allowInteractive: true })
    expect(usageForAdmission('claude', 'scope').evidence).toBeNull()
    writeFileSync(file, '{}')
    let finish!: (value: any) => void
    __test_setFetchOverride(() => new Promise(resolve => { finish = resolve }))
    const pending = __test_refreshOne('claude', { allowInteractive: true })
    writeFileSync(file, '{"primaryApiKey":"x"}')
    finish({ ok: true, snapshot: snap('valid-null') })
    await pending
    expect(usageForAdmission('claude', 'scope').evidence).toBeNull()
  } finally {
    __test_setFetchOverride(null)
    process.env.HOME = originalHome
  }
})

test('a superseded attempt settling after an identity change cannot invalidate a newer success', async () => {
  const originalHome = process.env.HOME
  const home = mkdtempSync(join(tmpdir(), 'quota-cache-home-'))
  process.env.HOME = home
  const file = join(home, '.claude.json')
  writeFileSync(file, '{}')
  const evidence = { complete: true, windows: [{ id: 'claude:0', scope: 'account' as const, percent: 20, resetsAt: null, valid: true }] }
  const snap = (source: string) => ({ agent: 'claude', windows: [], admission: evidence, cost: null, identity: { plan: null, loginMethod: null, accountId: null }, fetchedAt: Date.now(), source, credentialSource: 'keychain' as const })
  let finishOld!: (value: any) => void
  try {
    __test_setFetchOverride(() => new Promise(resolve => { finishOld = resolve }))
    const oldAttempt = __test_refreshOne('claude', { allowInteractive: true })
    __test_setFetchOverride(async () => ({ ok: true as const, snapshot: snap('fixture-new') }))
    await __test_refreshOne('claude', { allowInteractive: true })
    expect(usageForAdmission('claude', 'scope').evidence).toEqual(evidence)
    writeFileSync(file, '{"userID":"changed"}')
    finishOld({ ok: true, snapshot: snap('fixture-old') })
    await oldAttempt
    writeFileSync(file, '{}')
    expect(usageForAdmission('claude', 'scope').evidence).toEqual(evidence)
  } finally {
    __test_setFetchOverride(null)
    process.env.HOME = originalHome
  }
})

test('non-Claude refresh is unaffected by the acquisition fence', async () => {
  const evidence = { complete: true, windows: [{ id: 'codex:0', scope: 'account' as const, percent: 20, resetsAt: null, valid: true }] }
  __test_setFetchOverride(async () => ({ ok: true as const, snapshot: { agent: 'codex', windows: [], admission: evidence, cost: null, identity: { plan: null, loginMethod: null, accountId: null }, fetchedAt: Date.now(), source: 'fixture' } }))
  try {
    await __test_refreshOne('codex')
    expect(usageForAdmission('codex').evidence).toEqual(evidence)
  } finally { __test_setFetchOverride(null) }
})
