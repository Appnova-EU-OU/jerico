import { expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bindSmokeCommand, smokeDigest, type SmokeExecutionBinding } from '@jerico/shared/duty-smoke-protocol'
import { SmokeJournal } from '../git/duty-smoke-journal.js'
import { SmokeJobManager } from '../git/duty-smoke-job.js'
import { runSmokeJob } from '../git/duty-smoke-run-job.js'
import type { LiveObservation, ExecutionBackend } from '@jerico/shared/live-recipe'
const hash=(x:string|Uint8Array)=>createHash('sha256').update(x).digest('hex')
const obs=(phase:LiveObservation['phase']):LiveObservation=>({phase,ok:true,at:new Date(0).toISOString()})
test('a receipt is derived from the sealed export and backend observations',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'run-smoke-')), repo=join(dir,'repo'), root=join(dir,'daemon'); mkdirSync(repo); mkdirSync(join(root,'manifests'),{recursive:true}); mkdirSync(join(root,'exports'),{recursive:true})
 const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim()
 try {
  git('init','-q','-b','main');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');mkdirSync(join(repo,'.jerico','smoke'),{recursive:true});writeFileSync(join(repo,'.jerico','smoke','recipe.json'),'recipe');writeFileSync(join(repo,'.jerico','smoke','run.mjs'),'runner');writeFileSync(join(repo,'check.mjs'),'x');git('add','.');git('commit','-qm','base')
  const baseSha=git('rev-parse','HEAD');writeFileSync(join(repo,'fix'),'fix');git('add','fix');git('commit','-qm','head');const headSha=git('rev-parse','HEAD'),treeSha=git('rev-parse','HEAD^{tree}')
  const diff=execFileSync('git',['diff','--no-ext-diff','--no-renames','--binary','--full-index',baseSha,headSha,'--'],{cwd:repo})
  const operationId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',scheduleId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',runId='cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const binding:SmokeExecutionBinding={userId:'user',daemonId:'daemon',workspaceId:'workspace',projectId:'project',scheduleId,runId,operationId,authorWorkId:'author',verifierAgentId:'verifier',verifierSpawnAttemptId:'spawn',verifierWorkId:'work',verifierSeat:'seat',verifierSeatId:'seat-id',candidateRevision:1,policyGeneration:1,policyDigest:'a'.repeat(64),baseSha,headSha,treeSha,diffDigest:hash(diff),recipeDigest:hash('recipe'),stageDigest:'1'.repeat(64),runnerDigest:hash('runner')}
  const exportPath=join(realpathSync(root),'exports','fixture.git');execFileSync('git',['clone','--bare','--quiet',repo,exportPath])
  writeFileSync(join(root,'manifests',`${operationId}-1.json`),JSON.stringify({version:1,operationId,workspaceId:'workspace',projectId:'project',scheduleId,runId,policyGeneration:1,policyDigest:binding.policyDigest,candidateRevision:1,candidateSha:headSha,baseSha,treeSha,diffDigest:binding.diffDigest,scratchPath:exportPath}))
  const blob=git('rev-parse',`${baseSha}:check.mjs`)
  const recipe={version:2 as const,profile:'fixture',port:4200,steps:[{name:'test',run:'test'}],live:{services:[],ready:{kind:'tcp' as const,service:'app',timeoutMs:100},checks:[{name:'check',blob,sha256:hash('x'),timeoutMs:100}],timeouts:{startMs:100,readyMs:100,checksMs:100,teardownMs:100}}}
  let n=0;const backend:ExecutionBackend={scope:'host_process_group',prepare:async()=>({id:`h${++n}`}),runStep:async h=>({name:'test',status:h.id==='h1'?'fail':'pass',exitCode:h.id==='h1'?1:0,durationMs:1,output:{excerpt:'fixture',truncated:false,sha256:'0'.repeat(64)}}),startLive:async()=>obs('started'),probe:async()=>obs('ready'),check:async()=>({...obs('check'),check:'check'}),terminateOwned:async()=>obs('terminated'),verifyGone:async()=>obs('gone'),recover:async()=>[],cancel:async()=>{}}
  const command=bindSmokeCommand({type:'duty_smoke_command',version:1,requestId:'dddddddd-dddd-4ddd-8ddd-dddddddddddd',action:'start',executionId:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',binding,bindingDigest:smokeDigest(binding),registeredProjectPath:repo,slotKey:'slot',payloadDigest:''})
  const journal=new SmokeJournal(join(root,'journal')),manager=new SmokeJobManager(journal);journal.start(command.executionId,command.bindingDigest)
  const result=await runSmokeJob(command,new AbortController().signal,root,manager,{recipe:{parseRecipeV2:()=>({ok:true,recipe}),recipeDigest:hash,stageDigest:()=>binding.stageDigest,sha256Hex:hash,buildManifestV2:(p,o)=>({version:2,recipeDigest:p.recipeDigest,baseSha:p.baseSha,headSha:p.headSha,before:{steps:'fail',observedFailure:true,proof:{reference:'before/test',excerpt:'failed',digest:hash('failed')}},after:{steps:'pass',observedPass:true,proof:{reference:'after/steps',excerpt:'passed',digest:hash('passed')}},smoke:{isolatedManifest:{reference:'live/stage',excerpt:'stage',digest:hash('stage')},observedPass:true,proof:{reference:'live/observations',excerpt:'live',digest:hash('live')}},prodGuard:{before:o.guardBefore,after:o.guardAfter,unchanged:true},live:{stageDigest:p.stageDigest,runnerDigest:p.runnerDigest,observations:o.live,observedPass:true}})},backend,guard:{snapshot:async()=> 'guard'},executorDigest:'3'.repeat(64)})
  expect(result.ok).toBe(true)
  expect(result.receipt).toMatchObject({executionId:command.executionId,bindingDigest:command.bindingDigest,outcome:'succeeded',cleanup:'verified_gone',manifest:{baseSha,headSha}})
 } finally {rmSync(dir,{recursive:true,force:true})}
})
