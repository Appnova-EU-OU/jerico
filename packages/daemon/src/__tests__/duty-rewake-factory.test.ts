import { repoPath,runnerNode } from './helpers/duty-rewake-test-runtime.js'
import { afterAll, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, renameSync, symlinkSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { buildSync } from 'esbuild'
class FakePty extends EventEmitter {pid=process.pid;writes:string[]=[];write(s:string){this.writes.push(s)};resize(){};kill(){};destroy(){};onData(f:(s:string)=>void){this.on('data',f)};onExit(f:(e:unknown)=>void){this.on('exit',f)}}
const native={...require('node-pty')};let proc:FakePty;let spawned:{args:string[];env:Record<string,string>}
mock.module('node-pty',()=>({...native,spawn:(_bin:string,args:string[],opts:{env:Record<string,string>})=>{spawned={args,env:opts.env};return proc=new FakePty()}}))
const {PtyManager}=await import('../pty/manager.js')
const {CLAUDE_FLAG_SETTINGS}=await import('../pty/agents.js')
const {prepareDutyRewakeLaunch,prepareDutyRewakeLaunchAfterRetirement,resolveDutyRewakeFiles}=await import('../hooks/duty-rewake-launch.js')
function requireLaunch(input:Parameters<typeof prepareDutyRewakeLaunch>[0]) { let reason:string|undefined;const result=prepareDutyRewakeLaunch({...input,onSkip:r=>{reason=r}});if(!result)throw Error(`duty rewake launch skipped: ${reason ?? 'unknown'}`);return result }
function expectSkipped(input:Parameters<typeof prepareDutyRewakeLaunch>[0], expected:string) { let reason:string|undefined;expect(prepareDutyRewakeLaunch({...input,onSkip:r=>{reason=r}})).toBeUndefined();expect(reason).toBe(expected) }
async function expectRetirementSkipped(input:Parameters<typeof prepareDutyRewakeLaunch>[0]) { let reason:string|undefined;expect(await prepareDutyRewakeLaunchAfterRetirement({...input,onSkip:r=>{reason=r}})).toBeUndefined();expect(reason).toBe('retirement_pending') }
async function requireLaunchAfterRetirement(input:Parameters<typeof prepareDutyRewakeLaunch>[0]) { let reason:string|undefined;const result=await prepareDutyRewakeLaunchAfterRetirement({...input,onSkip:r=>{reason=r}});if(!result)throw Error(`duty rewake launch skipped: ${reason ?? 'unknown'}`);return result }
const {DutyRewakeWsRouter}=await import('../hooks/duty-rewake-ws.js')
const {handleAgentHookRequest}=await import('../hooks/receiver.js')
const {__test_handleMessage,buildReadyCapabilities,isDutyInputSelected}=await import('../ws/client.js')
const {forgetClaudeDeliveryPanel}=await import('../hooks/claude-delivery.js')
afterAll(()=>mock.module('node-pty',()=>({...native})))
const node=runnerNode(),session='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',attempt='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' as any
const credential=`jpc1.${Buffer.from(JSON.stringify(['owner','daemon','agent',attempt])).toString('base64url')}.${Buffer.alloc(32,7).toString('base64url')}`
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms))
async function waitFor(fn:()=>boolean){const until=Date.now()+5000;while(!fn()&&Date.now()<until)await delay(10);expect(fn()).toBe(true)}

test('factory-selected spawn installs hooks, holds startup race and grants one real helper without PTY writes',async()=>{
  if(process.platform!=='darwin')return
  const root=realpathSync(mkdtempSync(path.join(tmpdir(),'duty-h3-test-'))),entry=path.join(root,'index.js'),helper=path.join(root,'duty-rewake-waiter.cjs')
  writeFileSync(entry,'// owned test entry\n',{mode:0o600});buildSync({entryPoints:[repoPath('packages/daemon/src/hooks/duty-rewake-waiter.ts')],bundle:true,platform:'node',format:'cjs',target:'node20',outfile:helper})
  const oldExec=process.execPath,oldEntry=process.argv[1],oldBun=process.versions.bun,oldHome=process.env.HOME,oldProfile=process.env.BRIDGE_PROFILE,oldKill=process.kill
  Object.defineProperty(process,'execPath',{value:node,configurable:true});process.argv[1]=entry;delete (process.versions as any).bun;process.env.HOME=root;process.env.BRIDGE_PROFILE='h3-test'
  process.kill=mock((pid:number,signal?:string|number)=>pid<0?true:oldKill(pid,signal as never)) as typeof process.kill
  const frames:any[]=[],ws={readyState:1,send:(s:string)=>frames.push(JSON.parse(s))} as never,manager=new PtyManager();manager.setCurrentWs(ws)
  let previousRetire=0;manager.onGenerationRetired=()=>{previousRetire++;throw Error('prior callback failure')}
  const router=new DutyRewakeWsRouter(manager,'daemon',1);router.bind(ws,true)
  const config={server:'',token:'',name:'test',dutyHookRewake:'hook_rewake_v1'} as const
  const args=['--dangerously-skip-permissions','--settings',CLAUDE_FLAG_SETTINGS,'--session-id',session]
  const launch={config,manager,runtime:router.runtime,agentKey:'claude',version:'2.1.316 (Claude Code)',role:'orchestrator',workspaceId:'workspace',projectId:'project',agentId:'agent',daemonId:'daemon',spawnAttemptId:attempt,sessionId:session,resume:false,panelCredential:credential,args,cwd:root}
  manager.setPanelMeta('agent',{agentId:'agent',agentKey:'claude',role:'orchestrator',workspaceId:'workspace',projectId:'project',spawnAttemptId:attempt,credentialBound:true})
  let child:ReturnType<typeof spawn>|undefined,server:ReturnType<typeof createServer>|undefined,suspended=false
  try {
    expect(resolveDutyRewakeFiles()).toEqual({runtimePath:node,helperPath:helper})
    const stored=path.join(root,'stored.cjs');renameSync(helper,stored)
    try { const cwd=process.cwd(),project=path.join(root,'project');mkdirSync(path.join(project,'packages/daemon/dist'),{recursive:true});writeFileSync(path.join(project,'packages/daemon/dist/duty-rewake-waiter.cjs'),'untrusted')
      try {process.chdir(project);expect(resolveDutyRewakeFiles()).toBeUndefined()} finally {process.chdir(cwd)}
      symlinkSync(stored,helper);expect(resolveDutyRewakeFiles()).toBeUndefined();unlinkSync(helper)
    } finally {renameSync(stored,helper)}
    for(const [variant,reason] of [[{version:'2.1.315'},'ineligible'], [{role:'developer'},'ineligible'], [{resume:true},'ineligible'], [{args:[...args,'-r','old']},'arguments_invalid'], [{args:[...args,'--settings',CLAUDE_FLAG_SETTINGS]},'arguments_invalid'], [{panelCredential:'foreign'},'credential_invalid'], [{projectEnv:{NODE_OPTIONS:'--inspect'}},'ineligible'], [{config:{...config,dutyNativeChannel:'development' as const}},'ineligible'], [{config:{...config,dutyProtectedInput:'protected_input_v1' as const}},'ineligible']] as const) expectSkipped({...launch,...variant},reason)
    const keys=['BASH_ENV','ENV','SHELLOPTS','BASHOPTS','PS4','BASH_XTRACEFD','BASH_FUNC_example%%','ZDOTDIR','DYLD_INSERT_LIBRARIES','LD_PRELOAD','LD_LIBRARY_PATH','NODE_OPTIONS','CLAUDE_CODE_SHELL','CLAUDE_CODE_SHELL_PREFIX']
    for(const key of keys){expectSkipped({...launch,projectEnv:{[key]:'FAKEKEY_SECRET'}},'ineligible');expectSkipped({...launch,agentEnv:{[key]:'FAKEKEY_SECRET'}},'ineligible');const prior=process.env[key];try{process.env[key]='FAKEKEY_SECRET';expectSkipped(launch,'ineligible')}finally{if(prior===undefined)delete process.env[key];else process.env[key]=prior}}
    for(const key of keys){const m=new PtyManager(),r=new DutyRewakeWsRouter(m,'daemon'),finalEnv:Record<string,string>={};const prepared=requireLaunch({...launch,manager:m,runtime:r.runtime,projectEnv:finalEnv});expect(prepared).toBeDefined();finalEnv[key]='FAKEKEY_SECRET';expect(m.spawn('agent','claude','/fake/claude',args,80,24,()=>{},()=>{},{serverUrl:'http://localhost',token:'machine',panelCredential:credential,workspaceId:'workspace' as any,projectId:'project' as any,agentId:'agent' as any,cwd:root,projectEnv:finalEnv,dutyHookLaunch:prepared},attempt,prepared.reservation)).toBe(true);expect(spawned.env.BRIDGE_DUTY_HOOK_SESSION_ID).toBeUndefined();expect(JSON.parse(spawned.args[spawned.args.indexOf('--settings')+1]!).hooks.SessionStart).toHaveLength(1);m.killAll()}
    const guardManager=new PtyManager(),guardRouter=new DutyRewakeWsRouter(guardManager,'daemon'),guarded=requireLaunch({...launch,manager:guardManager,runtime:guardRouter.runtime});expect(guarded).toBeDefined();expect(guarded.verifyExecution(args,{HOME:root})).toBe(true);for(const key of keys)expect(guarded.verifyExecution(args,{HOME:root,[key]:'FAKEKEY_SECRET'})).toBe(false)
    const settingDir=path.join(root,'.claude');mkdirSync(settingDir,{recursive:true,mode:0o700});const settingFile=path.join(settingDir,'settings.local.json');writeFileSync(settingFile,JSON.stringify({env:{SHELLOPTS:'FAKEKEY_SECRET'}}));expect(guarded.verifyExecution(args,{HOME:root})).toBe(false);expect(guardManager.spawn('agent','claude','/fake/claude',args,80,24,()=>{},()=>{},{serverUrl:'http://localhost',token:'machine',panelCredential:credential,workspaceId:'workspace' as any,projectId:'project' as any,agentId:'agent' as any,cwd:root,dutyHookLaunch:guarded},attempt,guarded.reservation)).toBe(true);expect(spawned.env.BRIDGE_DUTY_HOOK_SESSION_ID).toBeUndefined();expect(JSON.parse(spawned.args[spawned.args.indexOf('--settings')+1]!).hooks.Stop).toHaveLength(1);guardManager.killAll();unlinkSync(settingFile)
    const custom=path.join(root,'custom-config');mkdirSync(custom,{mode:0o700});writeFileSync(path.join(custom,'settings.json'),JSON.stringify({env:{BASH_ENV:'FAKEKEY_SECRET'}}));const warnings:string[]=[],priorWarn=console.warn;try{console.warn=(...args:unknown[])=>warnings.push(args.join(' '));expectSkipped({...launch,agentEnv:{CLAUDE_CONFIG_DIR:custom}},'settings_ineligible')}finally{console.warn=priorWarn}expect(warnings).toEqual(['[duty-hook] settings_ineligible']);expect(JSON.stringify(warnings)).not.toContain('FAKEKEY_SECRET')
    const pendingManager=new PtyManager(),pendingRouter=new DutyRewakeWsRouter(pendingManager,'daemon')
    expect(requireLaunch({...launch,manager:pendingManager,runtime:pendingRouter.runtime})).toBeDefined();pendingManager.killAll()
    const renewed=requireLaunch({...launch,manager:pendingManager,runtime:pendingRouter.runtime});expect(renewed).toBeDefined();renewed!.abort()
    const fallbackManager=new PtyManager(),fallbackRouter=new DutyRewakeWsRouter(fallbackManager,'daemon'),projectEnv:Record<string,string>={}
    const fallback=requireLaunch({...launch,manager:fallbackManager,runtime:fallbackRouter.runtime,projectEnv})!;expect(fallback).toBeDefined();projectEnv.NODE_OPTIONS='--inspect'
    expect(fallbackManager.spawn('agent','claude','/fake/claude',args,80,24,()=>{},()=>{},{serverUrl:'http://localhost',token:'machine',panelCredential:credential,workspaceId:'workspace' as any,projectId:'project' as any,agentId:'agent' as any,cwd:root,projectEnv,dutyHookLaunch:fallback},attempt,fallback.reservation)).toBe(true)
    expect(JSON.parse(spawned.args[spawned.args.indexOf('--settings')+1]!).hooks.SessionStart).toHaveLength(1);expect(spawned.env.BRIDGE_DUTY_HOOK_SESSION_ID).toBeUndefined();expect(await fallbackRouter.runtime.activate(fallback.reservation)).toBe(false);fallbackManager.killAll()
    const selected=requireLaunch(launch);expect(selected).toBeDefined();expect(await router.runtime.activate(selected.reservation)).toBe(false)
    const ctx={serverUrl:'http://localhost',token:'machine',panelCredential:credential,workspaceId:'workspace' as any,projectId:'project' as any,agentId:'agent' as any,cwd:root,dutyHookLaunch:selected,projectEnv:{BRIDGE_DUTY_HOOK_SESSION_ID:'forged'}}
    expect(manager.spawn('agent','claude','/fake/claude',args,80,24,()=>{},()=>{},ctx,attempt,selected.reservation)).toBe(true)
    expect(spawned.env.BRIDGE_DUTY_HOOK_SESSION_ID).toBe(session)
    const settings=JSON.parse(spawned.args[spawned.args.indexOf('--settings')+1]!);expect(settings.hooks.SessionStart).toHaveLength(2);expect(settings.hooks.Stop).toHaveLength(2);expect(settings.hooks.SessionStart[1].hooks[0]).toEqual({type:'command',command:node,args:[helper,'SessionStart'],asyncRewake:true,timeout:90000});expect(settings.hooks.Stop[1].hooks[0]).toEqual({type:'command',command:node,args:[helper,'Stop'],asyncRewake:true,timeout:90000});expect(settings.hooks.UserPromptSubmit).toHaveLength(1)
    server=createServer((req,res)=>{const end=res.end.bind(res);(res as any).end=(...v:any[])=>{if(typeof v[0]==='string'&&v[0].includes('"operation":"emit"')&&child){child.kill('SIGSTOP');suspended=true}return (end as any)(...v)};void handleAgentHookRequest(req,res,{manager,expectedToken:'shared',ws})});await new Promise<void>(r=>server!.listen(0,'127.0.0.1',r));const port=(server.address() as {port:number}).port
    writeFileSync(spawned.env.BRIDGE_HOOK_DESCRIPTOR!,JSON.stringify({url:`http://127.0.0.1:${port}/v1/agent-hooks/events`,hookToken:'unused'}),{mode:0o600})
    child=spawn(node,[helper,'SessionStart'],{env:spawned.env,stdio:['pipe','pipe','pipe']});let output='';child.stderr!.on('data',b=>output+=b.toString());child.stdin!.end(JSON.stringify({hook_event_name:'SessionStart',session_id:session}));const result=new Promise<number|null>(resolve=>child!.once('close',resolve))
    await delay(250);expect(child.exitCode).toBeNull();expect(frames.filter(f=>f.active===true)).toHaveLength(0)
    const instance=selected.reservation.instanceId,token=manager.getPanelEventToken('agent',instance)!
    const response=await fetch(`http://127.0.0.1:${port}/v1/agent-hooks/events`,{method:'POST',headers:{'content-type':'application/json','x-jerico-hook-source':'process','x-jerico-hook-protocol':'jerico-agent-hook','x-jerico-hook-protocol-version':'1','x-jerico-agent-id':'agent','x-jerico-panel-instance-id':String(instance),'x-jerico-event-token':token},body:JSON.stringify({hook_event_name:'SessionStart',session_id:session,source:'startup'})});expect(response.status).toBe(200)
    expect(await router.runtime.activate(selected.reservation)).toBe(true)
    await waitFor(()=>frames.some(f=>f.type==='duty_inbox_consumer_state'&&f.active===true));const active=frames.find(f=>f.type==='duty_inbox_consumer_state'&&f.active===true)
    expect(buildReadyCapabilities({version:1,providers:{}}, { platform: 'darwin', hookRewake: true }).dutyInboxHookRewakeV1).toBe(true)
    expect(isDutyInputSelected({dutyHookRewake:'hook_rewake_v1',dutyProtectedInput:'protected_input_v1'})).toBe(false)
    const hint={type:'duty_inbox_hint',version:1,transport:'hook_rewake_v1',evidence:'hook_waiter_admission_v1',daemonId:'daemon',workspaceId:'workspace',projectId:'project',agentId:'agent',panelInstanceId:instance,spawnAttemptId:attempt,sessionId:session,consumerEpoch:active.consumerEpoch,offerId:'offer',fingerprint:'a'.repeat(64),unreadCount:1}
    router.bind(ws,false);const noCapabilityCount=frames.length;router.handle(ws,hint as any);expect(frames).toHaveLength(noCapabilityCount);router.bind(ws,true)
    await __test_handleMessage(hint as any,ws,manager,config,{} as never,{hookRouter:router,nativeRouter:{handle:()=>{throw Error('wrong router')}} as never,inputRouter:{handle:()=>{throw Error('wrong router')}} as never})
    await waitFor(()=>suspended&&frames.some(f=>f.status==='issued'&&f.writeExtent==='possible'));expect(proc.writes).toEqual([])
    const nextFrames:any[]=[],nextWs={readyState:1,send:(s:string)=>nextFrames.push(JSON.parse(s))} as never;manager.setCurrentWs(nextWs);router.bind(nextWs,true);router.disconnect(ws)
    expect(nextFrames.at(-1)).toMatchObject({state:'present',active:false,consumerEpoch:active.consumerEpoch,sessionId:session})
    const priorNext=nextFrames.length;router.handle(ws,hint as any);expect(nextFrames).toHaveLength(priorNext);router.handle(nextWs,{...hint,offerId:'duplicate'} as any);expect(nextFrames.at(-1)).toMatchObject({status:'duplicate',originalStatus:'issued',writeExtent:'possible'})
    router.runtime.retire('agent',instance+1);router.handle(nextWs,{...hint,offerId:'after-old-retire'} as any);expect(nextFrames.at(-1)).toMatchObject({status:'duplicate',writeExtent:'possible'})
    const meta=manager.getPanelMetaForNative('agent',attempt)!;manager.setPanelMeta('agent',{...meta,credentialBound:false});manager.setPanelMeta('agent',meta);router.handle(nextWs,{...hint,offerId:'after-revoke'} as any);expect(nextFrames.at(-1)).toMatchObject({status:'unavailable',writeExtent:'none'})
    manager.killAll();expect(previousRetire).toBe(1);expect(nextFrames.some(f=>f.state==='removed'&&f.consumerEpoch===active.consumerEpoch)).toBe(true);forgetClaudeDeliveryPanel('agent',instance)
    const nextAttempt='cccccccc-cccc-4ccc-8ccc-cccccccccccc' as any,nextSession='dddddddd-dddd-4ddd-8ddd-dddddddddddd',nextCredential=`jpc1.${Buffer.from(JSON.stringify(['owner','daemon','agent',nextAttempt])).toString('base64url')}.${Buffer.alloc(32,7).toString('base64url')}`,nextArgs=['--dangerously-skip-permissions','--settings',CLAUDE_FLAG_SETTINGS,'--session-id',nextSession]
    const nextLaunch={...launch,spawnAttemptId:nextAttempt,sessionId:nextSession,panelCredential:nextCredential,args:nextArgs}
    await expectRetirementSkipped(nextLaunch)
    const otherCredential=`jpc1.${Buffer.from(JSON.stringify(['owner','daemon','other',nextAttempt])).toString('base64url')}.${Buffer.alloc(32,7).toString('base64url')}`,otherLaunch={...nextLaunch,agentId:'other',panelCredential:otherCredential}
    await expectRetirementSkipped(otherLaunch)
    child!.kill('SIGCONT');suspended=false;expect(await Promise.race([result,delay(5000).then(()=>null)])).toBe(2);expect(output).toContain('bridge_duty_inbox')
    const other=await requireLaunchAfterRetirement(otherLaunch);expect(other).toBeDefined();other!.abort()
    manager.setPanelMeta('agent',{agentId:'agent',agentKey:'claude',role:'orchestrator',workspaceId:'workspace',projectId:'project',spawnAttemptId:nextAttempt,credentialBound:true})
    const afterExit=await requireLaunchAfterRetirement(nextLaunch);expect(afterExit).toBeDefined();expect(afterExit!.reservation.instanceId).not.toBe(instance)
    expect(manager.spawn('agent','claude','/fake/claude',nextArgs,80,24,()=>{},()=>{},{...ctx,panelCredential:nextCredential,dutyHookLaunch:afterExit!},nextAttempt,afterExit!.reservation)).toBe(true)
    expect(await router.runtime.activate(afterExit!.reservation)).toBe(true);expect(spawned.env.BRIDGE_DUTY_HOOK_SESSION_ID).toBe(nextSession);manager.killAll();expect(previousRetire).toBe(2)
  } finally {
    if(suspended&&child)child.kill('SIGCONT');if(child&&child.exitCode===null)child.kill('SIGTERM');if(server){server.closeAllConnections();await new Promise<void>(r=>server!.close(()=>r()))};manager.killAll();process.kill=oldKill;process.argv[1]=oldEntry!;Object.defineProperty(process,'execPath',{value:oldExec,configurable:true});(process.versions as any).bun=oldBun
    if(oldHome===undefined)delete process.env.HOME;else process.env.HOME=oldHome;if(oldProfile===undefined)delete process.env.BRIDGE_PROFILE;else process.env.BRIDGE_PROFILE=oldProfile;rmSync(root,{recursive:true,force:true})
  }
},15000)
