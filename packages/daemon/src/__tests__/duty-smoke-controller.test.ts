import { expect, test } from 'bun:test'
import { executeLive } from '../git/duty-smoke-controller.js'
import type { ExecutionBackend, LiveObservation, LivePlan } from '@jerico/shared/live-recipe'
const observation = (phase: LiveObservation['phase'], ok = true): LiveObservation => ({ phase, ok, at: new Date(0).toISOString() })
const plan: LivePlan = { recipe: { version: 2, profile: 'test', port: 1234, steps: [], live: { services: [], ready: { kind: 'tcp', service: 'app', timeoutMs: 100 }, checks: [{ name: 'health', blob: 'a'.repeat(40), sha256: '2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881', timeoutMs: 100 }], timeouts: { startMs: 100, readyMs: 100, checksMs: 100, teardownMs: 100 } } }, recipeDigest: '', stageDigest: '', runnerDigest: '', baseSha: '', headSha: '' }
function backend(): ExecutionBackend {
  return { scope: 'host_process_group', prepare: async () => ({ id: 'fixture' }), runStep: async (_h, step) => ({ name: step.name, status: 'pass', exitCode: 0, durationMs: 0, output: { excerpt: 'fixture', truncated: false, sha256: '0'.repeat(64) } }), startLive: async () => observation('started'), probe: async () => observation('ready'), check: async (_h, c) => ({ ...observation('check'), check: c.name }), terminateOwned: async () => observation('terminated'), verifyGone: async () => observation('gone'), recover: async () => [], cancel: async () => {} }
}
test('check bytes are pinned and teardown failure never yields success', async () => {
  const b = backend()
  b.verifyGone = async () => observation('gone', false)
  let attached = false
  const start = b.startLive
  b.startLive = async h => { expect(attached).toBe(true); return start(h) }
  const result = await executeLive(b, plan, '/fixture', async () => new TextEncoder().encode('x'), async h => { expect(h.id).toBe('fixture'); attached = true })
  expect(result.ok).toBe(false)
  expect(result.observations.map(x => x.phase)).toEqual(['port_free', 'started', 'ready', 'check', 'terminated', 'gone'])
})
test('wrong check bytes are refused and owned resources are terminated', async () => {
  const b = backend()
  let checked = false, terminated = false
  b.check = async () => { checked = true; return observation('check') }
  b.terminateOwned = async () => { terminated = true; return observation('terminated') }
  const result = await executeLive(b, plan, '/fixture', async () => new TextEncoder().encode('bad'), async () => {})
  expect(result.ok).toBe(false)
  expect(checked).toBe(false)
  expect(terminated).toBe(true)
})
test('M4 aggregate budget includes all checks and asset reads', async () => {
 const b=backend(), p=structuredClone(plan);p.recipe.live.timeouts.checksMs=50
 p.recipe.live.checks=[{...p.recipe.live.checks[0]!,name:'one'},{...p.recipe.live.checks[0]!,name:'two'}]
 const budgets:number[]=[]
 b.check=async(_h,c)=>{budgets.push(c.timeoutMs);await new Promise(r=>setTimeout(r,30));return {...observation('check'),check:c.name}}
 const result=await executeLive(b,p,'/fixture',async()=>{await new Promise(r=>setTimeout(r,10));return new TextEncoder().encode('x')},async()=>{})
 expect(result.ok).toBe(false);expect(result.cleanupVerified).toBe(true)
 expect(budgets[0]).toBeLessThanOrEqual(50)
 expect(budgets[1]??0).toBeLessThan(budgets[0]!)
})
test('M4 real host cannot pass a 1ms checks phase with a 300ms pinned check', async () => {
 const {HostProcessGroupBackend}=await import('@jerico/shared/live-host-backend'),{mkdtempSync,writeFileSync,rmSync}=await import('node:fs'),{tmpdir}=await import('node:os'),{join}=await import('node:path'),{createServer}=await import('node:net'),{createHash}=await import('node:crypto')
 const root=mkdtempSync(join(tmpdir(),'checks-deadline-')),s=createServer();await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));const port=(s.address() as {port:number}).port;await new Promise<void>(r=>s.close(()=>r()))
 writeFileSync(join(root,'service.mjs'),`import net from 'node:net';net.createServer(()=>{}).listen(${port},'127.0.0.1')`)
 const script=Buffer.from("await new Promise(r=>setTimeout(r,300));console.log(JSON.stringify({version:1,ok:true}))"),p=structuredClone(plan)
 p.recipe.port=port;p.recipe.live.services=[{name:'app',argv:['node','service.mjs'],cwd:'.',port,env:{}}];p.recipe.live.timeouts={startMs:3000,readyMs:3000,checksMs:1,teardownMs:1000};p.recipe.live.checks=[{name:'slow',blob:'a'.repeat(40),sha256:createHash('sha256').update(script).digest('hex'),timeoutMs:2000}]
 try{const result=await executeLive(new HostProcessGroupBackend(root),p,root,async()=>script,async()=>{});expect(result.ok).toBe(false);expect(result.cleanupVerified).toBe(true)}finally{rmSync(root,{recursive:true,force:true})}
},15000)
