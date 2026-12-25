import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HostProcessGroupBackend } from '@jerico/shared/live-host-backend'
import type { LivePlan } from '@jerico/shared/live-recipe'
import { SmokeJournal } from '../git/duty-smoke-journal.js'
import { SmokeJobManager } from '../git/duty-smoke-job.js'
import { executeDifferential } from '../git/duty-smoke-differential.js'

const plan = (): LivePlan => ({recipe:{version:2,profile:'fixture',port:49192,steps:[],live:{services:[],ready:{kind:'tcp',service:'app',timeoutMs:100},checks:[],timeouts:{startMs:1000,readyMs:1000,checksMs:1000,teardownMs:1000}}},recipeDigest:'a'.repeat(64),stageDigest:'b'.repeat(64),runnerDigest:'c'.repeat(64),baseSha:'d'.repeat(40),headSha:'e'.repeat(40)})

test.each(['interrupted','already-cleaned'])('A+C real recovery releases %s ownership as failed',async state=>{
 const root=mkdtempSync(join(tmpdir(),'smoke-host-recovery-')),scratch=join(root,'backend');mkdirSync(scratch)
 const backend=new HostProcessGroupBackend(scratch),journal=new SmokeJournal(join(root,'journal')),manager=new SmokeJobManager(journal)
 const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',binding='a'.repeat(64)
 try{
  journal.start(id,binding);const h=await backend.prepare(plan(),root);journal.attachHandle(id,binding,h.id)
  if(state==='already-cleaned')await backend.cancel(h)
  await manager.recoverOwned(handle=>backend.recover(handle))
  expect(manager.status(id)?.state).toBe('failed')
  expect(existsSync(join(scratch,'handles',h.id+'.json'))).toBe(false)
  expect(existsSync(join(scratch,h.id+'-home'))).toBe(false)
 }finally{backend.shutdownSync();rmSync(root,{recursive:true,force:true})}
})

test('A+C real cancellation keeps final cleanup provable and does not resurrect a ledger',async()=>{
 const root=mkdtempSync(join(tmpdir(),'smoke-host-cancel-')),scratch=join(root,'backend');mkdirSync(scratch)
 const backend=new HostProcessGroupBackend(scratch),p=plan(),abort=new AbortController(),marker=join(root,'started')
 p.recipe.steps=[{name:'wait',run:`exec node -e 'require("fs").writeFileSync("started","yes");setInterval(()=>{},1000)'`}]
 let handle=''
 try{
  const execution=executeDifferential(backend,p,root,root,{snapshot:async()=> 'unchanged'},async()=>Buffer.alloc(0),async h=>{handle=h.id},abort.signal)
  for(let i=0;i<500&&!existsSync(marker);i++)await new Promise(r=>setTimeout(r,10))
  expect(existsSync(marker)).toBe(true);abort.abort()
  expect(await execution).toMatchObject({ok:false,cleanupVerified:true})
  expect(existsSync(join(scratch,'handles',handle+'.json'))).toBe(false)
 }finally{backend.shutdownSync();rmSync(root,{recursive:true,force:true})}
},15000)
