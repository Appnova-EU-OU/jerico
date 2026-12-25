import { test, expect } from 'bun:test'
import { mkdtempSync, realpathSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { runnerNode } from './helpers/duty-rewake-test-runtime.js'
import { CLAUDE_FLAG_SETTINGS } from '../pty/agents.js'
import { prepareDutyRewakeLaunch, prepareDutyRewakeLaunchAfterRetirement, resolveDutyRewakeFiles } from '../hooks/duty-rewake-launch.js'

const attempt='attempt' as any, session='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const credential=`jpc1.${Buffer.from(JSON.stringify(['owner','daemon','agent',attempt])).toString('base64url')}.${Buffer.alloc(32,7).toString('base64url')}`
async function fixture(run:(input:any, root:string)=>void|Promise<void>) {
  const root=realpathSync(mkdtempSync(path.join(tmpdir(),'rewake-reasons-'))), entry=path.join(root,'index.js')
  writeFileSync(entry,'', {mode:0o600});writeFileSync(path.join(root,'duty-rewake-waiter.cjs'),'',{mode:0o600})
  const old={platform:process.platform,exec:process.execPath,entry:process.argv[1],bun:process.versions.bun,home:process.env.HOME}
  Object.defineProperty(process,'platform',{value:'darwin',configurable:true});Object.defineProperty(process,'execPath',{value:runnerNode(),configurable:true});process.argv[1]=entry;delete (process.versions as any).bun;process.env.HOME=root
  const manager={reserveGeneration:()=>({}),releaseGeneration:()=>{},isGenerationPending:()=>true,isGenerationExecuting:()=>false},runtime={prepare:()=>true,reapForLaunch:async()=>true,cancelPreparation:()=>{}}
  const input={config:{dutyHookRewake:'hook_rewake_v1'},manager,runtime,agentKey:'claude',version:'2.1.316',role:'orchestrator',workspaceId:'workspace',projectId:'project',agentId:'agent',daemonId:'daemon',spawnAttemptId:attempt,sessionId:session,resume:false,panelCredential:credential,args:['--settings',CLAUDE_FLAG_SETTINGS,'--session-id',session],cwd:root}
  try {await run(input,root)} finally {Object.defineProperty(process,'platform',{value:old.platform,configurable:true});Object.defineProperty(process,'execPath',{value:old.exec,configurable:true});process.argv[1]=old.entry!;(process.versions as any).bun=old.bun;if(old.home===undefined)delete process.env.HOME;else process.env.HOME=old.home;rmSync(root,{recursive:true,force:true})}
}
const cases:[string,(i:any,root:string)=>void][]=[
  ['ineligible',i=>{i.resume=true}],
  ['settings_ineligible',i=>{i.cwd='/nonexistent-rewake-settings'}],
  ['credential_invalid',i=>{i.panelCredential='invalid'}],
  ['runtime_unsupported',()=>{Object.defineProperty(process,'platform',{value:'linux',configurable:true})}],
  ['entry_missing',()=>{process.argv[1]='relative'}],
  ['entry_unsafe',(_i,root)=>{chmodSync(path.join(root,'index.js'),0o666)}],
  ['files_unsafe',(_i,root)=>{chmodSync(path.join(root,'duty-rewake-waiter.cjs'),0o666)}],
  ['files_resolution_failed',(_i,root)=>{process.argv[1]=path.join(root,'missing')}],
  ['arguments_invalid',i=>{i.args=[]}],
  ['reservation_unavailable',i=>{i.manager.reserveGeneration=()=>undefined}],
  ['preparation_failed',i=>{i.runtime.prepare=()=>false}],
]
for(const [reason,alter] of cases)test(`reports ${reason}`,async()=>fixture((input,root)=>{alter(input,root);const reasons:string[]=[];expect(prepareDutyRewakeLaunch({...input,onSkip:(r:string)=>reasons.push(r)})).toBeUndefined();expect(reasons).toEqual([reason])}))
test('reports retirement_pending',async()=>fixture(async input=>{input.runtime.reapForLaunch=async()=>false;const reasons:string[]=[];expect(await prepareDutyRewakeLaunchAfterRetirement({...input,onSkip:(r:string)=>reasons.push(r)})).toBeUndefined();expect(reasons).toEqual(['retirement_pending'])}))

for(const kind of ['launch','retirement','resolver']) test(`throwing observer is isolated: ${kind}`,async()=>fixture(async input=>{
 const reasons:string[]=[];const onSkip=(reason:string)=>{reasons.push(reason);throw Error('observer')}
 if(kind==='launch'){input.resume=true;expect(prepareDutyRewakeLaunch({...input,onSkip})).toBeUndefined();expect(reasons).toEqual(['ineligible'])}
 if(kind==='retirement'){input.runtime.reapForLaunch=async()=>false;expect(await prepareDutyRewakeLaunchAfterRetirement({...input,onSkip})).toBeUndefined();expect(reasons).toEqual(['retirement_pending'])}
 if(kind==='resolver'){process.argv[1]='relative';expect(resolveDutyRewakeFiles(onSkip)).toBeUndefined();expect(reasons).toEqual(['entry_missing'])}
}))
