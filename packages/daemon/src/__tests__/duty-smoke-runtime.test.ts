import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bindSmokeCommand, smokeDigest, type SmokeExecutionBinding } from '@jerico/shared/duty-smoke-protocol'
import { SmokeJournal } from '../git/duty-smoke-journal.js'
import { createSmokeRuntime } from '../git/duty-smoke-runtime.js'
import type { ExecutionBackend } from '@jerico/shared/live-recipe'
const b:SmokeExecutionBinding={userId:'user',daemonId:'daemon',workspaceId:'workspace',projectId:'project',scheduleId:'schedule',runId:'run',operationId:'operation',authorWorkId:'author',verifierAgentId:'verifier',verifierSpawnAttemptId:'spawn',verifierWorkId:'work',verifierSeat:'seat',verifierSeatId:'seat-id',candidateRevision:1,policyGeneration:1,policyDigest:'a'.repeat(64),baseSha:'b'.repeat(40),headSha:'c'.repeat(40),treeSha:'d'.repeat(40),diffDigest:'e'.repeat(64),recipeDigest:'f'.repeat(64),stageDigest:'1'.repeat(64),runnerDigest:'2'.repeat(64)}
test('startup recovers owned handles before answering status and never certifies interrupted execution',async()=>{
 const root=mkdtempSync(join(tmpdir(),'smoke-runtime-'))
 try {
  const id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',digest=smokeDigest(b),journal=new SmokeJournal(join(root,'smoke-journal'))
  journal.start(id,digest);journal.attachHandle(id,digest,'handle')
  const recovered:string[]=[]
  const backend={scope:'host_process_group',recover:async(id:string)=>{recovered.push(id);return []}} as unknown as ExecutionBackend
  const runtime=await createSmokeRuntime(root,{backend,guard:{snapshot:async()=>''},executorDigest:'3'.repeat(64),recipe:{parseRecipeV2:()=>({ok:false,error:'fixture'}),recipeDigest:()=>'',stageDigest:()=>'',sha256Hex:()=>'',buildManifestV2:()=>{throw Error('not run')}}})
  const command=bindSmokeCommand({type:'duty_smoke_command',version:1,requestId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',action:'status',executionId:id,binding:b,bindingDigest:digest,payloadDigest:''})
  expect(recovered).toEqual(['handle'])
  const sent:unknown[]=[];runtime.handle(command,'daemon',v=>sent.push(v))
  for(let i=0;i<100&&!sent.length;i++)await new Promise(r=>setTimeout(r,1))
  expect(sent).toMatchObject([{state:'uncertain',executionId:id}])
 } finally {rmSync(root,{recursive:true,force:true})}
})

test('M2 operator status retries recovery and releases only proven disappearance',async()=>{
 const root=mkdtempSync(join(tmpdir(),'smoke-runtime-release-'))
 try{
  const id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',digest=smokeDigest(b),journal=new SmokeJournal(join(root,'smoke-journal'));journal.start(id,digest);journal.attachHandle(id,digest,'handle')
  let gone=false
  const backend={scope:'host_process_group',recover:async()=>[{phase:'gone',ok:gone,at:new Date().toISOString()}]} as unknown as ExecutionBackend
  const runtime=await createSmokeRuntime(root,{backend,guard:{snapshot:async()=>''},executorDigest:'3'.repeat(64),recipe:{parseRecipeV2:()=>({ok:false,error:'fixture'}),recipeDigest:()=>'',stageDigest:()=>'',sha256Hex:()=>'',buildManifestV2:()=>{throw Error('not run')}}})
  const command=bindSmokeCommand({type:'duty_smoke_command',version:1,requestId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',action:'status',executionId:id,binding:b,bindingDigest:digest,payloadDigest:''})
  const sent:unknown[]=[];runtime.handle(command,'daemon',v=>sent.push(v));for(let i=0;i<100&&!sent.length;i++)await new Promise(r=>setTimeout(r,1));expect(sent).toMatchObject([{state:'uncertain'}])
  gone=true;sent.length=0;runtime.handle(command,'daemon',v=>sent.push(v));for(let i=0;i<100&&!sent.length;i++)await new Promise(r=>setTimeout(r,1));expect(sent).toMatchObject([{state:'failed'}])
  expect(journal.read(id)?.state).toBe('failed')
 }finally{rmSync(root,{recursive:true,force:true})}
})
