import { repoPath,runnerNode } from './helpers/duty-rewake-test-runtime.js'
import { afterAll, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { buildSync } from 'esbuild'
import type { SpawnAttemptId } from '../shared/types.js'
class FakePty extends EventEmitter { pid=process.pid; writes:string[]=[];write(v:string){this.writes.push(v)};resize(){};destroy(){};kill(){};onData(fn:(v:string)=>void){this.on('data',fn)};onExit(fn:(v:unknown)=>void){this.on('exit',fn)} }
const realPty={...require('node-pty')};let fake:FakePty
mock.module('node-pty',()=>({...realPty,spawn:()=>fake=new FakePty()}))
const {PtyManager}=await import('../pty/manager.js')
const {CLAUDE_FLAG_SETTINGS}=await import('../pty/agents.js')
const {noteClaudeSessionStart,forgetClaudeDeliveryPanel}=await import('../hooks/claude-delivery.js')
const {installDutyRewakeRuntime,DutyRewakeRuntime}=await import('../hooks/duty-rewake-runtime.js')
const {handleAgentHookRequest}=await import('../hooks/receiver.js')
const {readHookProcess}=await import('../hooks/duty-rewake-peer.js')
afterAll(()=>mock.module('node-pty',()=>({...realPty})))
const node=runnerNode(),session='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',attempt='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' as SpawnAttemptId
async function bounded<T>(promise:Promise<T>):Promise<T>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('owned_child_timeout')),4000)})])}finally{if(timer)clearTimeout(timer)}}

test('capacity refuses without eviction and exact retirement releases a pending reservation',()=>{
  const manager={isGenerationPending:()=>true} as never,runtime=new DutyRewakeRuntime(manager),pending:any[]=[]
  const launch=(i:number)=>({reservation:{agentId:`panel-${i}`,instanceId:i,spawnAttemptId:attempt} as any,ownerId:'owner',daemonId:'daemon',workspaceId:'workspace-1',projectId:'project-1',sessionId:session,runtimePath:node,helperPath:'/tmp/fixed-helper'})
  for(let i=0;i<10000;i++){const value=launch(i);pending.push(value);expect(runtime.prepare(value)).toBe(true)}
  expect(runtime.prepare(launch(10000))).toBe(false);runtime.retire('panel-0',999);expect(runtime.prepare(launch(10000))).toBe(false)
  runtime.retire('panel-0',0);expect(runtime.prepare(launch(10000))).toBe(true)
})

test('real helper, authenticated receiver and manager reach one committed grant without PTY writes',async()=>{
  if(process.platform!=='darwin')return
  const oldHome=process.env.HOME,oldTmp=process.env.TMPDIR,oldProfile=process.env.BRIDGE_PROFILE,oldKill=process.kill
  const root=realpathSync(mkdtempSync(path.join(tmpdir(),'duty-h2-test-'))),helper=path.join(root,'waiter.cjs');process.env.HOME=root;process.env.TMPDIR=root;process.env.BRIDGE_PROFILE='h2-test';process.kill=mock((pid:number,signal?:string|number)=>{if(pid<0)return true;return oldKill(pid,signal as never)}) as typeof process.kill
  buildSync({entryPoints:[repoPath('packages/daemon/src/hooks/duty-rewake-waiter.ts')],bundle:true,platform:'node',format:'cjs',target:'node20',outfile:helper})
  const manager=new PtyManager(),events:any[]=[],ws={readyState:1,send:()=>{}} as never;manager.setCurrentWs(ws)
  let priorRetire=0;manager.onGenerationRetired=()=>{priorRetire++;throw Error('synthetic prior sink failure')}
  let fakeNow=0
  const runtime=installDutyRewakeRuntime(manager,e=>{events.push(e);throw Error('synthetic observer failure')},()=>fakeNow,1);runtime.bind(ws,true)
  const host=await readHookProcess(process.pid);expect(host).toBeDefined()
  manager.setPanelMeta('agent',{agentId:'agent',agentKey:'claude',role:'orchestrator',workspaceId:'workspace-1',projectId:'project-1',spawnAttemptId:attempt,credentialBound:true})
  const reservation=manager.reserveGeneration('agent',attempt)!;expect(reservation).toBeDefined()
  const launch={reservation,ownerId:'owner',daemonId:'daemon',workspaceId:'workspace-1',projectId:'project-1',sessionId:session,runtimePath:node,helperPath:helper}
  expect('host' in launch).toBe(false)
  expect(runtime.prepare(launch)).toBe(true);expect(await runtime.activate(reservation)).toBe(false)
  expect(manager.spawn('agent','claude','/fake/claude',['--settings',CLAUDE_FLAG_SETTINGS,'--session-id',session],80,24,()=>{},()=>{},undefined,attempt,reservation)).toBe(true)
  expect(await runtime.activate(reservation)).toBe(true)
  const nextReservation=manager.reserveGeneration('next',attempt)!;expect(runtime.prepare({...launch,reservation:nextReservation})).toBe(false)
  let dropIssue=false,freezeIssue=true,freezeOffer=false
  const server=createServer((req,res)=>{const original=res.end.bind(res);(res as any).end=(...args:any[])=>{if(typeof args[0]==='string'&&args[0].includes('"operation":"offer"')&&freezeOffer&&child){freezeOffer=false;suspended=child;child.kill('SIGSTOP')}if(typeof args[0]==='string'&&args[0].includes('"operation":"emit"')){if(dropIssue){res.destroy();return res}if(freezeIssue&&child){freezeIssue=false;suspended=child;child.kill('SIGSTOP')}}return (original as any)(...args)};void handleAgentHookRequest(req,res,{manager,expectedToken:'shared-test-token',ws})})
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as {port:number}).port,descriptor=path.join(root,'endpoint.json');writeFileSync(descriptor,JSON.stringify({url:`http://127.0.0.1:${port}/v1/agent-hooks/events`,hookToken:'must-not-be-used'}),{mode:0o600})
  const eventToken=manager.getPanelEventToken('agent',reservation.instanceId)!
  const env={BRIDGE_PANEL_ID:'agent',BRIDGE_PANEL_INSTANCE_ID:String(reservation.instanceId),BRIDGE_SPAWN_ATTEMPT_ID:attempt,BRIDGE_WORKSPACE_ID:'workspace-1',BRIDGE_PROJECT_ID:'project-1',BRIDGE_PANEL_EVENT_TOKEN:eventToken,BRIDGE_DUTY_HOOK_SESSION_ID:session,BRIDGE_HOOK_DESCRIPTOR:descriptor}
  let child:ReturnType<typeof spawn>|undefined, suspended:ReturnType<typeof spawn>|undefined, killStarted=false;const extraChildren:Array<ReturnType<typeof spawn>>=[]
  try {
    const route=`http://127.0.0.1:${port}/v1/agent-hooks/events`, body={type:'duty_hook_rewake',version:1,operation:'wait',agentId:'agent',panelInstanceId:reservation.instanceId,spawnAttemptId:attempt,workspaceId:'workspace-1',projectId:'project-1',sessionId:session,event:'Stop',waiterId:'waiter'}
    const headers={'content-type':'application/json','x-jerico-hook-source':'process','x-jerico-hook-pid':String(process.pid),'x-jerico-hook-protocol':'jerico-agent-hook','x-jerico-hook-protocol-version':'1','x-jerico-agent-id':'agent','x-jerico-panel-instance-id':String(reservation.instanceId)}
    expect((await fetch(route,{method:'POST',headers:{...headers,'x-jerico-event-token':eventToken},body:JSON.stringify(body)})).status).toBe(409)
    noteClaudeSessionStart('agent',reservation.instanceId,session)
    expect((await fetch(route,{method:'POST',headers:{...headers,'x-jerico-hook-token':'shared-test-token'},body:JSON.stringify(body)})).status).toBe(403)
    expect((await fetch(route,{method:'POST',headers:{...headers,'x-jerico-event-token':'a'.repeat(64)},body:JSON.stringify(body)})).status).toBe(403)
    expect((await fetch(route,{method:'POST',headers:{...headers,'x-jerico-event-token':eventToken},body:JSON.stringify({...body,sessionId:'cccccccc-cccc-4ccc-8ccc-cccccccccccc'})})).status).toBe(409)
    expect((await fetch(route,{method:'POST',headers:{...headers,'x-jerico-event-token':eventToken},body:JSON.stringify({...body,projectId:'other'})})).status).toBe(409)
    child=spawn(node,[helper,'SessionStart'],{env,stdio:['pipe','pipe','pipe']});let stdout='',stderr='';child.stdout!.on('data',b=>stdout+=b.toString());child.stderr!.on('data',b=>stderr+=b.toString());child.stdin!.end(JSON.stringify({hook_event_name:'SessionStart',session_id:session,transcript_path:'never-forward'}))
    const result=new Promise<number|null>(resolve=>child!.once('close',resolve))
    const deadline=Date.now()+5000;while(!events.some(e=>e.type==='availability'&&e.active===true)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10))
    const state=events.find(e=>e.type==='availability'&&e.active===true);expect(state).toBeDefined()
    const target={ownerId:'owner',daemonId:'daemon',workspaceId:'workspace-1',projectId:'project-1',agentId:'agent',panelInstanceId:reservation.instanceId,spawnAttemptId:attempt}
    const duplicate=spawn(node,[helper,'Stop'],{env,stdio:['pipe','pipe','pipe']});extraChildren.push(duplicate);let duplicateOutput='';duplicate.stderr!.on('data',b=>duplicateOutput+=b.toString());duplicate.stdin!.end(JSON.stringify({hook_event_name:'Stop',session_id:session}))
    expect(await bounded(new Promise(resolve=>duplicate.once('close',resolve)))).toBe(0);expect(duplicateOutput).toBe('')
    const activeWs={readyState:1,send:()=>{}} as never;manager.setCurrentWs(activeWs);runtime.bind(activeWs,true);runtime.disconnect(ws)
    expect(events.at(-1)).toMatchObject({type:'availability',active:true,consumerEpoch:state.consumerEpoch,sessionId:session})
    expect(runtime.offer('agent',ws,{...target,consumerEpoch:state.consumerEpoch,offerId:'stale',fingerprint:'a'.repeat(64),unreadCount:1})).toEqual({status:'unavailable',writeExtent:'none'})
    expect(runtime.offer('agent',activeWs,{...target,projectId:'other',consumerEpoch:state.consumerEpoch,offerId:'foreign',fingerprint:'a'.repeat(64),unreadCount:1})).toEqual({status:'unavailable',writeExtent:'none'})
    expect(runtime.offer('agent',activeWs,{...target,consumerEpoch:state.consumerEpoch,offerId:'offer',fingerprint:'a'.repeat(64),unreadCount:1})).toEqual({status:'reserved'})
    const issuedWait=Date.now()+5000;while(!suspended&&Date.now()<issuedWait)await new Promise(r=>setTimeout(r,10));expect(suspended).toBeDefined()
    const duringEmit=spawn(node,[helper,'Stop'],{env,stdio:['pipe','pipe','pipe']});extraChildren.push(duringEmit);let concurrentStderr='';duringEmit.stderr!.on('data',b=>concurrentStderr+=b.toString());duringEmit.stdin!.end(JSON.stringify({hook_event_name:'Stop',session_id:session}))
    expect(await bounded(new Promise(resolve=>duringEmit.once('close',resolve)))).toBe(0);expect(concurrentStderr).toBe('');expect(events.filter(e=>e.type==='issued')).toHaveLength(1)
    suspended!.kill('SIGCONT');suspended=undefined
    expect(await bounded(result)).toBe(2);expect(stdout).toBe('');expect(stderr).toContain('bridge_duty_inbox');expect(fake.writes).toEqual([])
    expect(events.filter(e=>e.type==='issued')).toHaveLength(1);expect(runtime.offer('agent',activeWs,{...target,consumerEpoch:state.consumerEpoch,offerId:'again',fingerprint:'a'.repeat(64),unreadCount:1})).toEqual({status:'duplicate',originalStatus:'issued',writeExtent:'possible'})
    const inactiveWs={readyState:1,send:()=>{}} as never;manager.setCurrentWs(inactiveWs);runtime.bind(inactiveWs,true)
    expect(events.at(-1)).toMatchObject({type:'availability',active:false,consumerEpoch:state.consumerEpoch,sessionId:session})
    expect(runtime.offer('agent',inactiveWs,{...target,consumerEpoch:state.consumerEpoch,offerId:'still-duplicate',fingerprint:'a'.repeat(64),unreadCount:1})).toEqual({status:'duplicate',originalStatus:'issued',writeExtent:'possible'})
    manager.setCurrentWs(activeWs);runtime.bind(activeWs,true)
    const priorActive=events.filter(e=>e.type==='availability'&&e.active).length;dropIssue=true
    child=spawn(node,[helper,'Stop'],{env,stdio:['pipe','pipe','pipe']});let lostStdout='',lostStderr='';child.stdout!.on('data',b=>lostStdout+=b.toString());child.stderr!.on('data',b=>lostStderr+=b.toString());child.stdin!.end(JSON.stringify({hook_event_name:'Stop',session_id:session}))
    const lostResult=new Promise<number|null>(resolve=>child!.once('close',resolve));const waitUntil=Date.now()+5000;while(events.filter(e=>e.type==='availability'&&e.active).length===priorActive&&Date.now()<waitUntil)await new Promise(r=>setTimeout(r,10))
    expect(events.filter(e=>e.type==='availability'&&e.active).length).toBe(priorActive+1)
    expect(runtime.offer('agent',activeWs,{...target,consumerEpoch:state.consumerEpoch,offerId:'lost',fingerprint:'b'.repeat(64),unreadCount:1})).toEqual({status:'reserved'})
    expect(await bounded(lostResult)).toBe(0);expect(lostStdout).toBe('');expect(lostStderr).toBe('');expect(events.filter(e=>e.type==='issued')).toHaveLength(2);fakeNow+=25*60*60_000
    expect(runtime.offer('agent',activeWs,{...target,consumerEpoch:state.consumerEpoch,offerId:'retry',fingerprint:'b'.repeat(64),unreadCount:1})).toEqual({status:'duplicate',originalStatus:'issued',writeExtent:'possible'});expect(fake.writes).toEqual([])
    const beforeExpiry=events.filter(e=>e.type==='availability'&&e.active).length;dropIssue=false
    child=spawn(node,[helper,'Stop'],{env,stdio:['pipe','pipe','pipe']});let expiredStderr='';child.stderr!.on('data',b=>expiredStderr+=b.toString());child.stdin!.end(JSON.stringify({hook_event_name:'Stop',session_id:session}));const expiredResult=new Promise<number|null>(resolve=>child!.once('close',resolve))
    const expiryWait=Date.now()+5000;while(events.filter(e=>e.type==='availability'&&e.active).length===beforeExpiry&&Date.now()<expiryWait)await new Promise(r=>setTimeout(r,10))
    expect(events.filter(e=>e.type==='availability'&&e.active).length).toBe(beforeExpiry+1)
    expect(runtime.offer('agent',activeWs,{...target,consumerEpoch:state.consumerEpoch,offerId:'expired',fingerprint:'c'.repeat(64),unreadCount:1})).toEqual({status:'reserved'});fakeNow+=5001
    expect(await bounded(expiredResult)).toBe(0);expect(expiredStderr).toBe('');expect(events.filter(e=>e.type==='issued')).toHaveLength(2)
    const beforeRebind=events.filter(e=>e.type==='availability'&&e.active).length
    child=spawn(node,[helper,'Stop'],{env,stdio:['pipe','pipe','pipe']});let rebindStderr='';child.stderr!.on('data',b=>rebindStderr+=b.toString());child.stdin!.end(JSON.stringify({hook_event_name:'Stop',session_id:session}));const rebindResult=new Promise<number|null>(resolve=>child!.once('close',resolve))
    const rebindWait=Date.now()+5000;while(events.filter(e=>e.type==='availability'&&e.active).length===beforeRebind&&Date.now()<rebindWait)await new Promise(r=>setTimeout(r,10))
    expect(events.filter(e=>e.type==='availability'&&e.active).length).toBe(beforeRebind+1);freezeOffer=true
    expect(runtime.offer('agent',activeWs,{...target,consumerEpoch:state.consumerEpoch,offerId:'rebind',fingerprint:'d'.repeat(64),unreadCount:1})).toEqual({status:'reserved'});expect(suspended).toBeDefined()
    const newestWs={readyState:1,send:()=>{}} as never;manager.setCurrentWs(newestWs);runtime.bind(newestWs,true);runtime.disconnect(activeWs);suspended!.kill('SIGCONT');suspended=undefined
    expect(events.at(-1)).toMatchObject({type:'availability',active:false,consumerEpoch:state.consumerEpoch,sessionId:session})
    expect(await bounded(rebindResult)).toBe(0);expect(rebindStderr).toBe('');expect(events.filter(e=>e.type==='issued')).toHaveLength(2)
    noteClaudeSessionStart('agent',reservation.instanceId,'cccccccc-cccc-4ccc-8ccc-cccccccccccc');expect(runtime.offer('agent',newestWs,{...target,consumerEpoch:state.consumerEpoch,offerId:'later',fingerprint:'b'.repeat(64),unreadCount:1})).toEqual({status:'unavailable',writeExtent:'none'})
    killStarted=true;manager.kill('agent',true);expect(priorRetire).toBe(1);expect(events.some(e=>e.type==='retired')).toBe(true);expect(await runtime.reapRetired('agent')).toBe(true)
    expect(runtime.prepare({...launch,reservation:nextReservation})).toBe(true);runtime.retire('next',nextReservation.instanceId);manager.releaseGeneration(nextReservation)
    const other=new PtyManager(),otherRuntime=installDutyRewakeRuntime(other),otherReservation=other.reserveGeneration('other',attempt)!
    other.setPanelMeta('other',{agentId:'other',agentKey:'claude',role:'orchestrator',workspaceId:'workspace-1',projectId:'project-1',spawnAttemptId:attempt,credentialBound:true})
    expect(otherRuntime.prepare({...launch,reservation:otherReservation,sessionId:'cccccccc-cccc-4ccc-8ccc-cccccccccccc'})).toBe(true)
    expect(other.spawn('other','claude','/fake/claude',['--settings',CLAUDE_FLAG_SETTINGS,'--session-id',session],80,24,()=>{},()=>{},undefined,attempt,otherReservation)).toBe(true)
    expect(await otherRuntime.activate(otherReservation)).toBe(false);otherRuntime.cancelPreparation(otherReservation);other.killAll()
    for(const options of [[],['--session-id',session,'--session-id',session],['--session-id',session,'--resume','other'],['--session-id',session,'--continue']]) {
      const probe=new PtyManager(),reserved=probe.reserveGeneration('probe',attempt)!
      expect(probe.spawn('probe','claude','/fake/claude',['--settings',CLAUDE_FLAG_SETTINGS,...options],80,24,()=>{},()=>{},undefined,attempt,reserved)).toBe(true)
      expect(probe.getLiveHookTarget('probe',reserved.instanceId)?.controlledSessionId).toBeUndefined();probe.killAll()
    }
  } finally {
    if(suspended)suspended.kill('SIGCONT');if(child&&child.exitCode===null)child.kill('SIGTERM');for(const extra of extraChildren)if(extra.exitCode===null)extra.kill('SIGTERM');server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));manager.killAll();forgetClaudeDeliveryPanel('agent',reservation.instanceId);if(killStarted)await new Promise(r=>setTimeout(r,2100));process.kill=oldKill
    if(oldHome===undefined)delete process.env.HOME;else process.env.HOME=oldHome;if(oldTmp===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=oldTmp;if(oldProfile===undefined)delete process.env.BRIDGE_PROFILE;else process.env.BRIDGE_PROFILE=oldProfile;rmSync(root,{recursive:true,force:true})
  }
},15000)
