import { expect, test } from 'bun:test'
import { executePreparedSmoke } from '../git/duty-smoke-executor.js'
import type { ExecutionBackend, LiveObservation, LivePlan } from '@jerico/shared/live-recipe'
const obs = (phase: LiveObservation['phase'], ok = true): LiveObservation => ({ phase, ok, at: new Date(0).toISOString() })
const plan: LivePlan = { recipe: { version:2, profile:'fixture', port:4200, steps:[{name:'test',run:'test'}], live:{services:[],ready:{kind:'tcp',service:'app',timeoutMs:100},checks:[{name:'check',blob:'a'.repeat(40),sha256:'2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881',timeoutMs:100}],timeouts:{startMs:100,readyMs:100,checksMs:100,teardownMs:100}} }, recipeDigest:'f'.repeat(64),stageDigest:'1'.repeat(64),runnerDigest:'2'.repeat(64),baseSha:'a'.repeat(40),headSha:'b'.repeat(40) }
const backend = (): ExecutionBackend => { let n=0; return {scope:'host_process_group',prepare:async()=>({id:`h${++n}`}),runStep:async h=>({name:'test',status:h.id==='h1'?'fail':'pass',exitCode:h.id==='h1'?1:0,durationMs:1,output:{excerpt:'fixture',truncated:false,sha256:'0'.repeat(64)}}),startLive:async()=>obs('started'),probe:async()=>obs('ready'),check:async(_h,c)=>({...obs('check'),check:c.name}),terminateOwned:async()=>obs('terminated'),verifyGone:async()=>obs('gone'),recover:async()=>[],cancel:async()=>{}} }
test('only a fully observed differential with unchanged guard can invoke the trusted manifest builder',async()=>{
 let called=0
 const result=await executePreparedSmoke(backend(),plan,'/base','/head',{snapshot:async()=> 'guard'},async()=>new TextEncoder().encode('x'),async()=>{},(_p,o)=>{called++;return {observed:o.live.length}})
 expect(result.ok).toBe(true);expect(result.cleanupVerified).toBe(true);expect(called).toBe(1)
 const failed=backend();failed.verifyGone=async()=>obs('gone',false)
 const bad=await executePreparedSmoke(failed,plan,'/base','/head',{snapshot:async()=> 'guard'},async()=>new TextEncoder().encode('x'),async()=>{},()=>{called++;return {}})
 expect(bad.ok).toBe(false);expect(bad.cleanupVerified).toBe(false);expect(called).toBe(1)
})

test('failed live check retains bounded untrusted diagnostics without invoking a manifest builder', async () => {
 const failed = backend()
 failed.check = async (_h,c) => ({...obs('check', false), check:c.name, exitCode:1, timedOut:false, detail:'Error: event length validation failed /Users/test-fixture/secret token=abc123 ' + 'x'.repeat(6000)}) as LiveObservation
 const result = await executePreparedSmoke(failed,plan,'/base','/head',{snapshot:async()=> 'guard'},async()=>new TextEncoder().encode('x'),async()=>{},()=>{throw Error('must not build success')})
 expect(result.ok).toBe(false)
 expect(result.manifest).toBeNull()
 expect(result.failure).toMatchObject({version:1, trust:'untrusted_daemon_diagnostic', phase:'live/check', step:'check', exitCode:1, timedOut:false})
 expect(result.failure?.excerpt).toContain('event length validation failed')
 expect(result.failure?.excerpt).not.toContain('/Users/test-fixture')
 expect(result.failure?.excerpt).not.toContain('abc123')
 expect(Buffer.byteLength(result.failure!.excerpt)).toBeLessThanOrEqual(2048)
})

test.each(['before','after'] as const)('%s step timeouts retain the step, exit and excerpt', async phase => {
 const failed=backend(), original=failed.runStep
 failed.runStep=async(h,s,t)=> phase==='before' && h.id==='h1' || phase==='after' && h.id==='h2'
  ? {name:s.name,status:'timeout',exitCode:null,durationMs:100,output:{excerpt:'assertion timed out',truncated:false,sha256:'0'.repeat(64)}}
  : original(h,s,t)
 const result=await executePreparedSmoke(failed,plan,'/base','/head',{snapshot:async()=> 'guard'},async()=>new TextEncoder().encode('x'),async()=>{},()=>{throw Error('no manifest')})
 expect(result.ok).toBe(false)
 expect(result.failure).toMatchObject({phase:`${phase}/test`,step:'test',exitCode:null,timedOut:true,excerpt:'assertion timed out'})
})
test('a thrown pinned-check read retains its phase and cleanup still runs',async()=>{
 const result=await executePreparedSmoke(backend(),plan,'/base','/head',{snapshot:async()=> 'guard'},async()=>{throw Error('check blob unavailable')},async()=>{},()=>{throw Error('no manifest')})
 expect(result.ok).toBe(false);expect(result.cleanupVerified).toBe(true)
 expect(result.failure).toMatchObject({phase:'live/check',step:'check',excerpt:'check blob unavailable'})
})
