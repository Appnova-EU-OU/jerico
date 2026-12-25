import { expect, test } from 'bun:test'
import { executeDifferential } from '../git/duty-smoke-differential.js'
import type { ExecutionBackend, LiveObservation, LivePlan, StepResult } from '@jerico/shared/live-recipe'
const obs = (phase: LiveObservation['phase'], ok = true): LiveObservation => ({ phase, ok, at: new Date(0).toISOString() })
const plan: LivePlan = { recipe: { version:2, profile:'fixture', port:4200, steps:[{ name:'test', run:'test' }], live:{ services:[], ready:{ kind:'tcp', service:'app', timeoutMs:100 }, checks:[{ name:'check', blob:'a'.repeat(40), sha256:'2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881', timeoutMs:100 }], timeouts:{ startMs:100, readyMs:100, checksMs:100, teardownMs:100 } } }, recipeDigest:'', stageDigest:'', runnerDigest:'', baseSha:'a'.repeat(40), headSha:'b'.repeat(40) }
function backend(): ExecutionBackend {
  let n = 0
  return { scope:'host_process_group', prepare:async () => ({ id:`handle-${++n}` }), runStep:async h => ({ name:'test', status:h.id === 'handle-1' ? 'fail' : 'pass', exitCode:h.id === 'handle-1' ? 1 : 0, durationMs:1, output:{ excerpt:'fixture', truncated:false, sha256:'0'.repeat(64) } } satisfies StepResult), startLive:async () => obs('started'), probe:async () => obs('ready'), check:async (_h,c) => ({...obs('check'),check:c.name}), terminateOwned:async () => obs('terminated'), verifyGone:async () => obs('gone'), recover:async () => [], cancel:async () => {} }
}
test('runs base and head independently and records both handles before use', async () => {
  const handles: string[] = [], guards: string[] = []
  const result = await executeDifferential(backend(), plan, '/base', '/head', { snapshot:async () => { guards.push('guard'); return 'unchanged' } }, async () => new TextEncoder().encode('x'), async h => { handles.push(h.id) })
  expect(result.ok).toBe(true)
  expect(result.cleanupVerified).toBe(true)
  expect(handles).toEqual(['handle-1','handle-2','handle-3'])
  expect(guards).toHaveLength(2)
  expect(result.observations.live.map(o => o.phase)).toEqual(['port_free','started','ready','check','terminated','gone'])
})
test('passing base cannot yield success and changed guard fails closed', async () => {
  const b = backend()
  b.runStep = async () => ({ name:'test', status:'pass', exitCode:0, durationMs:1, output:{ excerpt:'fixture', truncated:false, sha256:'0'.repeat(64) } })
  let snapshots = 0
  const result = await executeDifferential(b, plan, '/base', '/head', { snapshot:async () => String(++snapshots) }, async () => new TextEncoder().encode('x'), async () => {})
  expect(result.ok).toBe(false)
})
test('cancellation interrupts the active handle and cannot report success', async () => {
  const b = backend(), abort = new AbortController()
  let cancelled = false, release!: () => void
  b.runStep = async () => { await new Promise<void>(resolve => { release = resolve }); return {name:'test',status:'fail',exitCode:1,durationMs:1,output:{excerpt:'fixture',truncated:false,sha256:'0'.repeat(64)}} }
  b.cancel = async () => { cancelled = true; release() }
  const result = executeDifferential(b,plan,'/base','/head',{snapshot:async()=> 'guard'},async()=>new TextEncoder().encode('x'),async()=>{},abort.signal)
  await new Promise(resolve => setTimeout(resolve, 0))
  abort.abort()
  const ended = await result
  expect(cancelled).toBe(true)
  expect(ended.ok).toBe(false)
  expect(ended.cleanupVerified).toBe(true)
})
test('malformed backend step output cannot become successful evidence', async () => {
 const b=backend(), step=b.runStep
 b.runStep=async(h,s,t)=>({...await step(h,s,t),output:{excerpt:'x'.repeat(4097),truncated:false,sha256:'0'.repeat(64)}})
 const result=await executeDifferential(b,plan,'/base','/head',{snapshot:async()=> 'guard'},async()=>new TextEncoder().encode('x'),async()=>{})
 expect(result.ok).toBe(false)
})
test.each([1,2,3])('M1 prepare refusal at phase %s is a clean failure', async phase => {
 const b=backend(),prepare=b.prepare;let count=0;b.prepare=async(p,w)=>{if(++count===phase)throw Error('live_port_busy');return prepare(p,w)}
 const result=await executeDifferential(b,plan,'/base','/head',{snapshot:async()=> 'guard'},async()=>new TextEncoder().encode('x'),async()=>{})
 expect(result).toMatchObject({ok:false,cleanupVerified:true})
})
