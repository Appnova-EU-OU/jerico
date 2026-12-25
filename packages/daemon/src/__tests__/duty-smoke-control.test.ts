import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bindSmokeCommand, smokeDigest, type SmokeExecutionBinding } from '@jerico/shared/duty-smoke-protocol'
import { SmokeJournal } from '../git/duty-smoke-journal.js'
import { SmokeJobManager } from '../git/duty-smoke-job.js'
import { handleSmokeCommand, smokeTerminalEvent } from '../git/duty-smoke-control.js'
const binding: SmokeExecutionBinding = { userId:'user', daemonId:'daemon', workspaceId:'workspace', projectId:'project', scheduleId:'schedule', runId:'run', operationId:'operation', authorWorkId:'author', verifierAgentId:'verifier', verifierSpawnAttemptId:'spawn', verifierWorkId:'work', verifierSeat:'seat', verifierSeatId:'seat-id', candidateRevision:1, policyGeneration:1, policyDigest:'a'.repeat(64), baseSha:'b'.repeat(40), headSha:'c'.repeat(40), treeSha:'d'.repeat(40), diffDigest:'e'.repeat(64), recipeDigest:'f'.repeat(64), stageDigest:'1'.repeat(64), runnerDigest:'2'.repeat(64) }
const command = () => bindSmokeCommand({ type:'duty_smoke_command', version:1, requestId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', action:'start', executionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', binding, bindingDigest:smokeDigest(binding), registeredProjectPath:'/tmp/project', slotKey:'slot', payloadDigest:'' })
test('control refuses mismatched binding and never runs duplicate starts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-control-'))
  try {
    const manager = new SmokeJobManager(new SmokeJournal(dir))
    let count = 0
    const run = async () => { count++; return { ok: false, cleanupVerified: true, receipt: { reason: 'test' } } }
    expect(handleSmokeCommand({ ...command(), binding: { ...binding, headSha:'3'.repeat(40) } }, 'daemon', manager, run)).toBeNull()
    expect(handleSmokeCommand(command(), 'wrong-daemon', manager, run)).toBeNull()
    expect(handleSmokeCommand(command(), 'daemon', manager, run)).toMatchObject({ accepted:true, state:'running' })
    expect(handleSmokeCommand(command(), 'daemon', manager, run)).toMatchObject({ accepted:true, state:'running' })
    await manager.wait(command().executionId)
    expect(count).toBe(1)
    expect(smokeTerminalEvent(manager, command().executionId, command().bindingDigest)).toBeNull()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
test('successful durable receipt is replayed only for its exact binding', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-control-'))
  try {
    const manager = new SmokeJobManager(new SmokeJournal(dir)), c=command()
    handleSmokeCommand(c,'daemon',manager,async()=>({ok:true,cleanupVerified:true,receipt:{executionId:c.executionId}}))
    await manager.wait(c.executionId)
    expect(smokeTerminalEvent(manager,c.executionId,c.bindingDigest)).toEqual({type:'duty_smoke_terminal',receipt:{executionId:c.executionId}})
    expect(smokeTerminalEvent(manager,c.executionId,'0'.repeat(64))).toBeNull()
  } finally { rmSync(dir, { recursive:true,force:true }) }
})
test('M2 a missing write-ahead journal proves not_started, never a new launch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-control-'))
  try {
    const manager = new SmokeJobManager(new SmokeJournal(dir)), c=command()
    const status = bindSmokeCommand({type:c.type,version:c.version,requestId:c.requestId,action:'status',executionId:c.executionId,binding:c.binding,bindingDigest:c.bindingDigest,payloadDigest:''})
    expect(handleSmokeCommand(status,'daemon',manager,async()=>{ throw Error('must not run') })).toMatchObject({accepted:true,state:'not_started'})
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
test('M2 not_started tombstone fences a delayed start', async () => {
 const dir=mkdtempSync(join(tmpdir(),'smoke-delayed-'))
 try{const m=new SmokeJobManager(new SmokeJournal(dir)),c=command();const status=bindSmokeCommand({type:c.type,version:c.version,requestId:c.requestId,action:'status',executionId:c.executionId,binding:c.binding,bindingDigest:c.bindingDigest,payloadDigest:''})
 expect(handleSmokeCommand(status,'daemon',m,async()=>{throw Error('must not run')})).toMatchObject({state:'not_started'})
 let ran=false;expect(handleSmokeCommand(c,'daemon',m,async()=>{ran=true;return {ok:true,cleanupVerified:true,receipt:{}}})).toMatchObject({state:'failed'})
 await m.wait(c.executionId);expect(ran).toBe(false)
 }finally{rmSync(dir,{recursive:true,force:true})}
})
test('M1 export refusal before backend preparation becomes failed, not uncertain', async () => {
 const dir=mkdtempSync(join(tmpdir(),'smoke-prepare-refusal-'))
 try{const m=new SmokeJobManager(new SmokeJournal(dir)),c=command(),{runSmokeJob}=await import('../git/duty-smoke-run-job.js'),recipe=await import('@jerico/shared/live-recipe')
 const backend={scope:'host_process_group'} as import('@jerico/shared/live-recipe').ExecutionBackend
 handleSmokeCommand(c,'daemon',m,(cmd,signal)=>runSmokeJob(cmd,signal,dir,m,{recipe,backend,guard:{snapshot:async()=> 'guard'},executorDigest:'a'.repeat(64)}))
 await m.wait(c.executionId);expect(m.status(c.executionId)).toMatchObject({state:'failed',receipt:{reason:'smoke_preparation_failed'}})
 }finally{rmSync(dir,{recursive:true,force:true})}
})

test('failed diagnostics survive journal reload and never become a success receipt', async () => {
 const dir=mkdtempSync(join(tmpdir(),'smoke-failure-'))
 try {
  const c=command(), m=new SmokeJobManager(new SmokeJournal(dir))
  const failure={version:1 as const,trust:'untrusted_daemon_diagnostic' as const,phase:'live/check',step:'check',exitCode:1,timedOut:false,excerpt:'event length validation failed'}
  handleSmokeCommand(c,'daemon',m,async()=>({ok:false,cleanupVerified:true,receipt:{reason:'smoke_failed',failure}}))
  await m.wait(c.executionId)
  const reloaded=new SmokeJobManager(new SmokeJournal(dir))
  const status=bindSmokeCommand({type:c.type,version:c.version,requestId:c.requestId,action:'status',executionId:c.executionId,binding:c.binding,bindingDigest:c.bindingDigest,payloadDigest:''})
  expect(handleSmokeCommand(status,'daemon',reloaded,async()=>{throw Error('must not execute')})).toMatchObject({state:'failed',failure})
  expect(smokeTerminalEvent(reloaded,c.executionId,c.bindingDigest)).toBeNull()
 } finally {rmSync(dir,{recursive:true,force:true})}
})
