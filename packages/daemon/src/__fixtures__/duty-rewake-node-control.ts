import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PtyManager } from '../pty/manager.js'
import { CLAUDE_FLAG_SETTINGS } from '../pty/agents.js'
import { prepareDutyRewakeLaunch, prepareDutyRewakeLaunchAfterRetirement, resolveDutyRewakeFiles } from '../hooks/duty-rewake-launch.js'
import { DutyRewakeWsRouter } from '../hooks/duty-rewake-ws.js'
import { handleAgentHookRequest } from '../hooks/receiver.js'
import { buildDutyRewakeNotice } from '../hooks/duty-rewake-waiter.js'
import type { SpawnAttemptId } from '../shared/types.js'

async function main():Promise<void> {
  assert.equal(process.versions.bun,undefined)
  const attempt='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' as SpawnAttemptId,session='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const credential=`jpc1.${Buffer.from(JSON.stringify(['owner','daemon','agent',attempt])).toString('base64url')}.${Buffer.alloc(32,7).toString('base64url')}`
  const expectedHelper=path.join(path.dirname(process.argv[1]!),'duty-rewake-waiter.cjs')
  assert.deepEqual(resolveDutyRewakeFiles(),{runtimePath:process.execPath,helperPath:expectedHelper})
  const frames:any[]=[],ws={readyState:1,send:(value:string)=>frames.push(JSON.parse(value))} as never,manager=new PtyManager();manager.setCurrentWs(ws)
  const router=new DutyRewakeWsRouter(manager,'daemon');router.bind(ws,true)
  manager.setPanelMeta('agent',{agentId:'agent',agentKey:'claude',role:'orchestrator',workspaceId:'workspace',projectId:'project',spawnAttemptId:attempt,credentialBound:true})
  const args=['--dangerously-skip-permissions','--settings',CLAUDE_FLAG_SETTINGS,'--session-id',session]
  const selected=prepareDutyRewakeLaunch({config:{server:'',token:'',name:'test',dutyHookRewake:'hook_rewake_v1'},manager,runtime:router.runtime,agentKey:'claude',version:'2.1.316 (Claude Code)',role:'orchestrator',workspaceId:'workspace',projectId:'project',agentId:'agent',daemonId:'daemon',spawnAttemptId:attempt,sessionId:session,resume:false,panelCredential:credential,args,cwd:process.env.HOME!})
  assert.ok(selected);assert.equal(await router.runtime.activate(selected.reservation),false)
  const context={serverUrl:'http://localhost',token:'machine',panelCredential:credential,workspaceId:'workspace' as any,projectId:'project' as any,agentId:'agent' as any,cwd:process.env.HOME!,dutyHookLaunch:selected}
  assert.equal(manager.spawn('agent','claude','/fake/claude',args,80,24,()=>{},()=>{},context,attempt,selected.reservation),true)
  const actual=(globalThis as any).__fakePtySpawn as {args:string[];env:Record<string,string>;writes:string[]}
  assert.equal(actual.env.BRIDGE_DUTY_HOOK_SESSION_ID,session)
  const settings=JSON.parse(actual.args[actual.args.indexOf('--settings')+1]!)
  const configured=settings.hooks.SessionStart[1].hooks[0]
  assert.deepEqual(configured,{type:'command',command:process.execPath,args:[expectedHelper,'SessionStart'],timeout:90000,asyncRewake:true})
  let helperRequests=0
  const server=createServer((req,res)=>{if(req.headers['x-jerico-hook-pid'])helperRequests++;void handleAgentHookRequest(req,res,{manager,expectedToken:'shared',ws})});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const port=(server.address() as {port:number}).port
  mkdirSync(path.dirname(actual.env.BRIDGE_HOOK_DESCRIPTOR!),{recursive:true,mode:0o700});writeFileSync(actual.env.BRIDGE_HOOK_DESCRIPTOR!,JSON.stringify({url:`http://127.0.0.1:${port}/v1/agent-hooks/events`,hookToken:'unused'}),{mode:0o600})
  let child:ReturnType<typeof spawn>|undefined
  const oldKill=process.kill;process.kill=((pid:number,signal?:any)=>pid<0?true:oldKill(pid,signal)) as typeof process.kill
  try {
    const runProbe=async(env:NodeJS.ProcessEnv,nodeArgs:string[]=[])=>{
      const probe=spawn(process.execPath,[...nodeArgs,expectedHelper,'SessionStart'],{env,stdio:['pipe','pipe','pipe']});let out='',err='';probe.stdout!.on('data',b=>out+=b);probe.stderr!.on('data',b=>err+=b);probe.stdin!.on('error',()=>{});probe.stdin!.end(JSON.stringify({hook_event_name:'SessionStart',session_id:session}));const code=await new Promise<number|null>(resolve=>probe.once('close',resolve));return {code,out,err}
    }
    for(const [key,value] of [['BASH_ENV','/unused'],['SHELLOPTS','xtrace'],['PS4','marker'],['NODE_OPTIONS','--no-warnings'],['CLAUDE_CODE_SHELL','/bin/bash'],['CLAUDE_CODE_SHELL_PREFIX','marker']] as const)assert.deepEqual(await runProbe({...actual.env,[key]:value}),{code:0,out:'',err:''})
    assert.deepEqual(await runProbe(actual.env,['--no-warnings']),{code:0,out:'',err:''})
    const preload=path.join(process.env.HOME!,'owned-preload.cjs');writeFileSync(preload,"process.stderr.write('OWNED_PREENTRY_PREFIX\\n')\n",{mode:0o600})
    assert.deepEqual(await runProbe({...actual.env,NODE_OPTIONS:`--require ${preload}`}),{code:0,out:'',err:'OWNED_PREENTRY_PREFIX\n'})
    assert.equal(helperRequests,0)
    child=spawn(configured.command,configured.args,{env:actual.env,stdio:['pipe','pipe','pipe']});let stdout='',stderr='';child.stdout!.on('data',b=>stdout+=b);child.stderr!.on('data',b=>stderr+=b);child.stdin!.end(JSON.stringify({hook_event_name:'SessionStart',session_id:session}))
    const childExit=new Promise<number|null>(resolve=>child!.once('close',resolve))
    await new Promise(r=>setTimeout(r,250));assert.equal(child.exitCode,null)
    const instance=selected.reservation.instanceId,token=manager.getPanelEventToken('agent',instance)!
    const generic=await fetch(`http://127.0.0.1:${port}/v1/agent-hooks/events`,{method:'POST',headers:{'content-type':'application/json','x-jerico-hook-source':'process','x-jerico-hook-protocol':'jerico-agent-hook','x-jerico-hook-protocol-version':'1','x-jerico-agent-id':'agent','x-jerico-panel-instance-id':String(instance),'x-jerico-event-token':token},body:JSON.stringify({hook_event_name:'SessionStart',session_id:session,source:'startup'})});assert.equal(generic.status,200)
    assert.equal(await router.runtime.activate(selected.reservation),true)
    const end=Date.now()+5000;while(!frames.some(f=>f.active===true)&&Date.now()<end)await new Promise(r=>setTimeout(r,10))
    const state=frames.find(f=>f.active===true);assert.ok(state)
    router.handle(ws,{type:'duty_inbox_hint',version:1,transport:'hook_rewake_v1',evidence:'hook_waiter_admission_v1',daemonId:'daemon',workspaceId:'workspace',projectId:'project',agentId:'agent',panelInstanceId:instance,spawnAttemptId:attempt,sessionId:session,consumerEpoch:state.consumerEpoch,offerId:'offer',fingerprint:'a'.repeat(64),unreadCount:1})
    const exit=await Promise.race([childExit,new Promise<null>(resolve=>setTimeout(()=>resolve(null),5000))]);assert.equal(exit,2);assert.equal(stdout,'');assert.equal(stderr,buildDutyRewakeNotice('project',1));assert.deepEqual(actual.writes,[]);assert.ok(frames.some(f=>f.status==='issued'&&f.writeExtent==='possible'))
    manager.killAll()
    const nextAttempt='cccccccc-cccc-4ccc-8ccc-cccccccccccc' as SpawnAttemptId,nextSession='dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    const nextCredential=`jpc1.${Buffer.from(JSON.stringify(['owner','daemon','agent',nextAttempt])).toString('base64url')}.${Buffer.alloc(32,7).toString('base64url')}`
    const nextArgs=['--dangerously-skip-permissions','--settings',CLAUDE_FLAG_SETTINGS,'--session-id',nextSession]
    manager.setPanelMeta('agent',{agentId:'agent',agentKey:'claude',role:'orchestrator',workspaceId:'workspace',projectId:'project',spawnAttemptId:nextAttempt,credentialBound:true})
    const next=await prepareDutyRewakeLaunchAfterRetirement({config:{server:'',token:'',name:'test',dutyHookRewake:'hook_rewake_v1'},manager,runtime:router.runtime,agentKey:'claude',version:'2.1.316 (Claude Code)',role:'orchestrator',workspaceId:'workspace',projectId:'project',agentId:'agent',daemonId:'daemon',spawnAttemptId:nextAttempt,sessionId:nextSession,resume:false,panelCredential:nextCredential,args:nextArgs,cwd:process.env.HOME!})
    assert.ok(next);assert.notEqual(next.reservation.instanceId,instance)
    assert.equal(manager.spawn('agent','claude','/fake/claude',nextArgs,80,24,()=>{},()=>{},{...context,panelCredential:nextCredential,dutyHookLaunch:next},nextAttempt,next.reservation),true)
    assert.equal(await router.runtime.activate(next.reservation),true)
    process.stdout.write('NODE_FACTORY_RECEIVER_CONTROL_OK\n')
  } finally {if(child&&child.exitCode===null)child.kill('SIGTERM');server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));manager.killAll();process.kill=oldKill}
}
main().catch(()=>{process.stderr.write('NODE_FACTORY_RECEIVER_CONTROL_FAILED\n');process.exitCode=1})
