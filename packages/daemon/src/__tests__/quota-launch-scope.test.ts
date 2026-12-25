import { expect, test, spyOn } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyQuotaLaunchScope } from '../usage/launch-scope.js'
import { seedWorkspaceTrust } from '../workspace-trust.js'
const root=mkdtempSync(join(tmpdir(),'quota-scope-fixture-')), bin=join(root,'bin'), home=join(root,'home'), project=join(root,'project')
mkdirSync(bin);mkdirSync(home);mkdirSync(project)
writeFileSync(join(bin,'git'),`#!/bin/sh\ncase "$1" in\n  rev-parse) if [ "$2" = --show-toplevel ]; then pwd; else printf '%s\\n' aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; fi ;;\n  ls-tree) if [ "$2" != -r ]; then printf '%s blob aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\t.claude/settings.json\\n' "\${TEST_MODE:-100644}"; elif [ -n "$TEST_TREE" ]; then printf '%s\\n' "$TEST_TREE"; elif [ -n "$TEST_CONFIG" ]; then printf '%s\\n' .jerico/settings.json; fi ;;\n  show) if [ -n "$TEST_CLAUDE" ]; then printf '%s' "$TEST_CLAUDE"; else printf '%s' "$TEST_CONFIG"; fi ;;\n  *) exit 1 ;;\nesac\n`,{mode:0o755})
const config={server:'',token:'',name:'fixture'}
const env={HOME:home,PATH:`${bin}:${process.env.PATH ?? ''}`}
const input={provider:'codex' as const,projectPath:project,worktreeRelativePath:'.jerico/sched/id/slot',config,env}
test('git failures report timeout, exit and spawn causes', async () => {
 const warn = spyOn(console, 'warn').mockImplementation(() => {})
 try {
  expect(await verifyQuotaLaunchScope({...input, gitBudgetMs: 0})).toBeNull()
  expect(warn).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({reason:'git', detail:'rev-parse --show-toplevel: git:timeout'}))
  const slowBin = join(root, 'slow-bin'); mkdirSync(slowBin)
  writeFileSync(join(slowBin, 'git'), '#!/bin/sh\nexec /bin/sleep 1\n', {mode:0o755})
  expect(await verifyQuotaLaunchScope({...input, gitBudgetMs: 30, env:{...env,PATH:slowBin}})).toBeNull()
  expect(warn).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({reason:'git', detail:'rev-parse --show-toplevel: git:timeout'}))
  const exitBin = join(root, 'exit-bin'); mkdirSync(exitBin)
  writeFileSync(join(exitBin, 'git'), '#!/bin/sh\nexit 7\n', {mode:0o755})
  expect(await verifyQuotaLaunchScope({...input, env:{...env,PATH:exitBin}})).toBeNull()
  expect(warn).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({reason:'git', detail:'rev-parse --show-toplevel: git:exit:7'}))
  expect(await verifyQuotaLaunchScope({...input, env:{...env,PATH:join(root, 'missing')}})).toBeNull()
  expect(warn).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({reason:'git', detail:'rev-parse --show-toplevel: git:spawn:ENOENT'}))
 } finally { warn.mockRestore() }
})
for(const kind of ['signal','maxbuffer']) test(`git ${kind} has a distinct label`, async () => {
 const warn=spyOn(console,'warn').mockImplementation(()=>{})
 try {
  const testBin=join(root,`${kind}-bin`);mkdirSync(testBin)
  writeFileSync(join(testBin,'git'),kind==='signal'?'#!/bin/sh\nkill -TERM $$\n':'#!/bin/sh\n/usr/bin/yes x | /usr/bin/head -c 100000\n',{mode:0o755})
  expect(await verifyQuotaLaunchScope({...input,env:{...env,PATH:testBin}})).toBeNull()
  expect(warn).toHaveBeenLastCalledWith(expect.anything(),expect.objectContaining({detail:`rev-parse --show-toplevel: git:${kind==='signal'?'signal:SIGTERM':'maxbuffer'}`}))
 } finally {warn.mockRestore()}
})
test('later git failures retain their command labels and refusal reasons', async () => {
 const failBin = join(root, 'fail-bin'); mkdirSync(failBin)
 writeFileSync(join(failBin, 'git'), `#!/bin/sh
case "$1:$2" in
 rev-parse:--show-toplevel) pwd ;;
 rev-parse:--verify)
  if [ "$TEST_FAIL" = head ]; then exit 7; fi
  if [ "$TEST_FAIL" = final ]; then
   if [ -e "$TEST_MARKER" ]; then exit 7; fi
   : > "$TEST_MARKER"
  fi
  printf '%s\\n' aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ;;
 ls-tree:-r)
  if [ "$TEST_FAIL" = listing ]; then exit 7; fi
  if [ "$TEST_FAIL" = entry ] || [ "$TEST_FAIL" = claude ]; then printf '%s\\n' .claude/settings.json; fi
  if [ "$TEST_FAIL" = jerico ]; then printf '%s\\n' .jerico/settings.json; fi ;;
 ls-tree:*)
  if [ "$TEST_FAIL" = entry ]; then exit 7; fi
  printf '100644 blob aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\t.claude/settings.json\\n' ;;
 show:*) exit 7 ;;
esac
`, {mode:0o755})
 const warn = spyOn(console, 'warn').mockImplementation(() => {})
 try {
  for (const [failure, provider, reason, label] of [
   ['head', 'codex', 'git', 'rev-parse HEAD'],
   ['listing', 'codex', 'git', 'ls-tree'],
   ['entry', 'claude', 'tracked_claude_settings', 'ls-tree .claude/settings.json'],
   ['claude', 'claude', 'git', 'show .claude/settings.json'],
   ['jerico', 'codex', 'tracked_jerico_settings', 'show .jerico/settings.json'],
   ['final', 'codex', 'head_changed', 'rev-parse HEAD (final)'],
  ] as const) {
   expect(await verifyQuotaLaunchScope({...input, provider, gitBudgetMs:10000, env:{...env, PATH:failBin, TEST_FAIL:failure, TEST_MARKER:join(root,'head-marker')}})).toBeNull()
   expect(warn).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({reason, detail:`${label}: git:exit:7`}))
  }
 } finally { warn.mockRestore() }
})
test('verified default returns the inspected commit',async()=>expect(await verifyQuotaLaunchScope(input)).toBe('a'.repeat(40)))
test('invalid or overriding project settings cannot become defaults',async()=>{
 expect(await verifyQuotaLaunchScope({...input,env:{...env,TEST_CONFIG:'{bad'}})).toBeNull()
 expect(await verifyQuotaLaunchScope({...input,env:{...env,TEST_CONFIG:'{"env":{"OPENAI_BASE_URL":"other"}}'}})).toBeNull()
 expect(await verifyQuotaLaunchScope({...input,env:{...env,CODEX_HOME:'/alternate'}})).toBeNull()
 expect(await verifyQuotaLaunchScope({...input,config:{...config,agentPaths:{codex:'/wrapper'}}})).toBeNull()
})
test('actual trust seeding preserves two subsequent default checks in one home',async()=>{
 const isolated=mkdtempSync(join(tmpdir(),'quota-trust-home-'))
 const scoped={...input,env:{...env,HOME:isolated}}
 expect(await verifyQuotaLaunchScope(scoped)).toBe('a'.repeat(40))
 const result=seedWorkspaceTrust({agentKey:'codex',cwd:project,cwdSource:'daemon_override',setVia:'ui',orchestratorOwned:false,codexHome:isolated})
 expect(result.status).toBe('installed')
 expect(await verifyQuotaLaunchScope(scoped)).toBe('a'.repeat(40))
 expect(await verifyQuotaLaunchScope(scoped)).toBe('a'.repeat(40))
})
test('unknown, malformed, oversized and symlinked Codex configurations fail closed',async()=>{
 for(const content of ['unknown = "other"\n','[projects."/tmp/p"]\ntrust_level="trusted"\nmodel="other"\n','[broken','x'.repeat(65537)]) {
  const isolated=mkdtempSync(join(tmpdir(),'quota-unsafe-home-'));mkdirSync(join(isolated,'.codex'));writeFileSync(join(isolated,'.codex/config.toml'),content)
  expect(await verifyQuotaLaunchScope({...input,env:{...env,HOME:isolated}})).toBeNull()
 }
 const isolated=mkdtempSync(join(tmpdir(),'quota-link-home-'));mkdirSync(join(isolated,'.codex'))
 symlinkSync(join(root,'missing'),join(isolated,'.codex/config.toml'))
 expect(await verifyQuotaLaunchScope({...input,env:{...env,HOME:isolated}})).toBeNull()
})
test('empty Claude user config can be verified',async()=>{
 const isolated=mkdtempSync(join(tmpdir(),'quota-claude-home-'));writeFileSync(join(isolated,'.claude.json'),'{}')
 expect(await verifyQuotaLaunchScope({...input,provider:'claude',env:{...env,HOME:isolated}})).toBe('a'.repeat(40))
})

test('tracked config directory entry in pinned tree is unverified',async()=>{
 for(const entry of ['.codex','.claude']) expect(await verifyQuotaLaunchScope({...input,env:{...env,TEST_TREE:entry}})).toBeNull()
})

const claudeInput = {...input, provider:'claude' as const}
const accepted: Record<string, unknown> = {model:'sonnet', language:'English', outputStyle:'default', theme:'dark', verbose:false, permissions:{allow:['Read']},hooks:{SessionStart:[{hooks:[{type:'command',command:'fixture'}]}]},statusLine:{type:'command',command:'fixture'},enabledPlugins:{'fixture@market':true},effortLevel:'high',modelSettings:{},promptSuggestionEnabled:true,skipDangerousModePermissionPrompt:false,switchModelsOnFlag:false,agentPushNotifEnabled:false,defaultMode:'default',autoUpdaterStatus:'enabled',autoCompactEnabled:true,env:{DISABLE_TELEMETRY:'1'}}
const rejected: Record<string, unknown> = {apiKeyHelper:'cmd', env:{ANTHROPIC_API_KEY:'secret'}, awsAuthRefresh:'cmd', awsCredentialExport:'cmd', forceLoginMethod:'console', otelHeadersHelper:'cmd', primaryApiKey:'fixture', unknownSetting:true}
for (const [key,value] of Object.entries(accepted)) test(`Claude accepts documented ${key} at home and HEAD`,async()=>{
 const isolated=mkdtempSync(join(tmpdir(),'quota-claude-safe-'));mkdirSync(join(isolated,'.claude'));writeFileSync(join(isolated,'.claude/settings.json'),JSON.stringify({[key]:value}))
 expect(await verifyQuotaLaunchScope({...claudeInput,env:{...env,HOME:isolated}})).toBe('a'.repeat(40))
 expect(await verifyQuotaLaunchScope({...claudeInput,env:{...env,HOME:isolated,TEST_TREE:'.claude/settings.json',TEST_CLAUDE:JSON.stringify({[key]:value})}})).toBe('a'.repeat(40))
})
for (const [key,value] of Object.entries(rejected)) test(`Claude rejects ${key} at home and HEAD`,async()=>{
 const isolated=mkdtempSync(join(tmpdir(),'quota-claude-unsafe-'));mkdirSync(join(isolated,'.claude'));writeFileSync(join(isolated,'.claude/settings.json'),JSON.stringify({[key]:value}))
 expect(await verifyQuotaLaunchScope({...claudeInput,env:{...env,HOME:isolated}})).toBeNull()
 expect(await verifyQuotaLaunchScope({...claudeInput,env:{...env,TEST_TREE:'.claude/settings.json',TEST_CLAUDE:JSON.stringify({[key]:value})}})).toBeNull()
})
test('Claude ignores skill and memory paths but rejects other tracked configuration',async()=>{
 for(const path of ['.claude/skills/tool/SKILL.md','.claude/projects/p/memory/note.md']) expect(await verifyQuotaLaunchScope({...claudeInput,env:{...env,TEST_TREE:path}})).toBe('a'.repeat(40))
 for(const path of ['.claude/settings.local.json','.claude/other.json']) expect(await verifyQuotaLaunchScope({...claudeInput,env:{...env,TEST_TREE:path}})).toBeNull()
})
test('Claude rejects malformed, oversized and symlinked user files',async()=>{
 for(const content of ['{bad', 'x'.repeat(1048577)]) { const isolated=mkdtempSync(join(tmpdir(),'quota-claude-bad-'));writeFileSync(join(isolated,'.claude.json'),content);expect(await verifyQuotaLaunchScope({...claudeInput,env:{...env,HOME:isolated}})).toBeNull() }
 const isolated=mkdtempSync(join(tmpdir(),'quota-claude-link-'));symlinkSync(join(root,'missing'),join(isolated,'.claude.json'))
 expect(await verifyQuotaLaunchScope({...claudeInput,env:{...env,HOME:isolated}})).toBeNull()
})

test('Claude rejects credential and provider environment switches at home and HEAD',async()=>{
 for (const name of ['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','ANTHROPIC_BASE_URL','CLAUDE_CODE_USE_BEDROCK','CLAUDE_CODE_USE_VERTEX','CLAUDE_CONFIG_DIR','AWS_PROFILE','GOOGLE_APPLICATION_CREDENTIALS']) {
  const isolated=mkdtempSync(join(tmpdir(),'quota-claude-env-'));const content=JSON.stringify({env:{[name]:'fixture'}});mkdirSync(join(isolated,'.claude'));writeFileSync(join(isolated,'.claude/settings.json'),content)
  expect(await verifyQuotaLaunchScope({...claudeInput,env:{...env,HOME:isolated}})).toBeNull()
  expect(await verifyQuotaLaunchScope({...claudeInput,env:{...env,TEST_TREE:'.claude/settings.json',TEST_CLAUDE:content}})).toBeNull()
 }
})
test('Claude rejects symlinked project settings',async()=>{
 const project2=mkdtempSync(join(tmpdir(),'quota-claude-project-'));mkdirSync(join(project2,'.claude'));symlinkSync(join(root,'missing'),join(project2,'.claude/settings.json'))
 expect(await verifyQuotaLaunchScope({...claudeInput,projectPath:project2})).toBeNull()
})

test('Claude rejects a symlink recorded as HEAD settings',async()=>{
 expect(await verifyQuotaLaunchScope({...claudeInput,env:{...env,TEST_TREE:'.claude/settings.json',TEST_CLAUDE:'{}',TEST_MODE:'120000'}})).toBeNull()
})
test('malformed documented values are rejected',async()=>{
 for (const content of ['{"model":{}}','{"verbose":"yes"}']) expect(await verifyQuotaLaunchScope({...claudeInput,env:{...env,TEST_TREE:'.claude/settings.json',TEST_CLAUDE:content}})).toBeNull()
})

test('global Claude state accepts ordinary metadata and rejects stored credentials',async()=>{
 for(const [content,accepted] of [[{numStartups:4,oauthAccount:{accountUuid:'fixture'},projects:{p:{trusted:true}}},true],[{primaryApiKey:'fixture'},false],[{nested:{accessToken:'fixture'}},false],[{mcpServers:{service:{env:{THIRD_PARTY_API_KEY:'fixture'}}}},true]] as const) {
  const isolated=mkdtempSync(join(tmpdir(),'quota-state-'));writeFileSync(join(isolated,'.claude.json'),JSON.stringify(content))
  expect(await verifyQuotaLaunchScope({...claudeInput,env:{...env,HOME:isolated}})).toBe(accepted ? 'a'.repeat(40) : null)
 }
})

test('MCP server env and headers are exempt only at documented state paths',async()=>{
 const { classifyClaudeConfig } = await import('../usage/launch-scope.js')
 for(const container of [{mcpServers:{example:{env:{ANTHROPIC_API_KEY:'fixture'},headers:{Authorization:'fixture'}}}}, {projects:{'/fixture':{mcpServers:{example:{env:{ANTHROPIC_API_KEY:'fixture'},headers:{Authorization:'fixture'}}}}}}])
  expect(classifyClaudeConfig(JSON.stringify(container),'state')).toBeNull()
 for(const container of [{env:{ANTHROPIC_API_KEY:'fixture'}}, {other:{env:{ANTHROPIC_API_KEY:'fixture'}}}, {mcpServers:{example:{primaryApiKey:'fixture'}}}, {other:{headers:{Authorization:'fixture'}}}, {mcpServers:{example:{env:{KEY:{nested:'fixture'}}}}}, {projects:{'/fixture':{other:{example:{env:{ANTHROPIC_API_KEY:'fixture'}}}}}}])
  expect(classifyClaudeConfig(JSON.stringify(container),'state')).not.toBeNull()
})

test('owner-approved hooks do not exempt credentials in other fields',async()=>{
 const { classifyClaudeConfig } = await import('../usage/launch-scope.js')
 expect(classifyClaudeConfig(JSON.stringify({hooks:{SessionStart:[]},hookOptions:{apiKey:'fixture'}}))).not.toBeNull()
 expect(classifyClaudeConfig(JSON.stringify({hooks:{SessionStart:[]},env:{ANTHROPIC_AUTH_TOKEN:'fixture'}}))).not.toBeNull()
 expect(classifyClaudeConfig(JSON.stringify({hookOptions:{accessToken:'fixture'}}),'state')).not.toBeNull()
})

test('nested provider environment names reject outside exact MCP slots, case insensitively',async()=>{
 const { classifyClaudeConfig } = await import('../usage/launch-scope.js')
 for(const name of ['CLAUDE_CODE_OAUTH_TOKEN','claude_code_oauth_token','CLAUDE_CODE_USE_FOUNDRY','claude_code_use_custom','AWS_PROFILE','aws_region','ANTHROPIC_BASE_URL','CLAUDE_CONFIG_DIR','GOOGLE_EXTERNAL_CREDENTIALS_FILE','SERVICE_TOKEN','SERVICE_KEY','SERVICE_SECRET']) {
  expect(classifyClaudeConfig(JSON.stringify({projects:{'/fixture':{env:{[name]:'fixture'}}}}),'state')).not.toBeNull()
  for(const path of [{mcpServers:{server:{env:{[name]:'fixture'}}}},{projects:{'/fixture':{mcpServers:{server:{headers:{[name]:'fixture'}}}}}}]) expect(classifyClaudeConfig(JSON.stringify(path),'state')).toBeNull()
 }
})
test('Codex model metadata is accepted and config changes alter scope fingerprint', async () => {
 const isolated = mkdtempSync(join(tmpdir(), 'quota-codex-model-'))
 mkdirSync(join(isolated, '.codex'))
 const file = join(isolated, '.codex/config.toml')
 writeFileSync(file, 'model = "fixture"\n')
 const { inspectQuotaLaunchScope } = await import('../usage/launch-scope.js')
 const first = await inspectQuotaLaunchScope({...input,env:{...env,HOME:isolated}})
 expect(first).not.toBeNull()
 writeFileSync(file, 'model = "fixture2"\n')
 const second = await inspectQuotaLaunchScope({...input,env:{...env,HOME:isolated}})
 expect(second).not.toBeNull()
 expect(second?.fingerprint).not.toBe(first?.fingerprint)
})
