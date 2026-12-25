import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SmokeJournal } from '../git/duty-smoke-journal.js'
import { SmokeJobManager } from '../git/duty-smoke-job.js'

test('duplicate start never launches a second execution and terminal receipt is replayable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-job-'))
  try {
    const id = '33333333-3333-4333-8333-333333333333', binding = 'a'.repeat(64)
    let runs = 0
    const manager = new SmokeJobManager(new SmokeJournal(dir))
    let complete!: (value: { ok: boolean; receipt: unknown; cleanupVerified: boolean }) => void
    const run = () => { runs++; return new Promise<{ ok: boolean; receipt: unknown; cleanupVerified: boolean }>(resolve => { complete = resolve }) }
    expect(manager.start(id, binding, run).created).toBe(true)
    expect(manager.start(id, binding, run).created).toBe(false)
    await Promise.resolve()
    expect(runs).toBe(1)
    complete({ ok: true, receipt: { version: 1 }, cleanupVerified: true })
    await manager.wait(id)
    expect(manager.status(id)?.state).toBe('succeeded')
    expect(manager.start(id, binding, run)).toMatchObject({ created: false, entry: { state: 'succeeded' } })
    expect(runs).toBe(1)
    expect(new SmokeJournal(dir).read(id)?.receipt).toEqual({ version: 1 })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('restart treats in-flight execution as uncertain and refuses a duplicate launch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-job-'))
  try {
    const id = '44444444-4444-4444-8444-444444444444', binding = 'b'.repeat(64)
    new SmokeJournal(dir).start(id, binding)
    const manager = new SmokeJobManager(new SmokeJournal(dir))
    expect(manager.recover()[0]?.state).toBe('uncertain')
    expect(() => manager.start(id, binding, async () => ({ ok: true, receipt: {}, cleanupVerified: true }))).toThrow()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('recovery invokes backend cleanup for the durable handle and keeps the result uncertain', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-job-'))
  try {
    const id = '55555555-5555-4555-8555-555555555555', binding = 'c'.repeat(64)
    const journal = new SmokeJournal(dir)
    journal.start(id, binding)
    journal.attachHandle(id, binding, 'backend-handle')
    journal.attachHandle(id, binding, 'other-handle')
    const handles: string[] = []
    const manager = new SmokeJobManager(new SmokeJournal(dir))
    await manager.recoverOwned(async handle => { handles.push(handle) })
    expect(handles).toEqual(['backend-handle', 'other-handle'])
    expect(manager.status(id)?.state).toBe('uncertain')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('cancel cannot report success even if the executor races to a successful result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-job-'))
  try {
    const id = '66666666-6666-4666-8666-666666666666', binding = 'd'.repeat(64)
    const manager = new SmokeJobManager(new SmokeJournal(dir))
    let complete!: (value: { ok: boolean; receipt: unknown; cleanupVerified: boolean }) => void
    manager.start(id, binding, () => new Promise(resolve => { complete = resolve }))
    await Promise.resolve()
    expect(manager.cancel(id, 'e'.repeat(64))).toBe(false)
    expect(manager.cancel(id, binding)).toBe(true)
    complete({ ok: true, receipt: { cleanup: 'verified_gone' }, cleanupVerified: true })
    await manager.wait(id)
    expect(manager.status(id)?.state).toBe('cancelled')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('unexpected executor failure stays uncertain and blocks duplicate execution', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-job-'))
  try {
    const id = '77777777-7777-4777-8777-777777777777', binding = 'f'.repeat(64)
    const manager = new SmokeJobManager(new SmokeJournal(dir))
    manager.start(id, binding, async () => { throw new Error('lost cleanup') })
    await manager.wait(id)
    expect(manager.status(id)?.state).toBe('uncertain')
    expect(() => manager.start(id, binding, async () => ({ ok: true, receipt: {}, cleanupVerified: true }))).toThrow()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('executor success without verified cleanup remains uncertain', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-job-'))
  try {
    const id = '88888888-8888-4888-8888-888888888888', binding = 'a'.repeat(64)
    const manager = new SmokeJobManager(new SmokeJournal(dir))
    manager.start(id, binding, async () => ({ ok: true, receipt: {}, cleanupVerified: false }))
    await manager.wait(id)
    expect(manager.status(id)?.state).toBe('uncertain')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a new process recovering an interrupted job never reports success', () => {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-restart-'))
  try {
    const id = '99999999-9999-4999-8999-999999999999', binding = '9'.repeat(64)
    const { spawnSync } = require('node:child_process') as typeof import('node:child_process')
    const journalModule = new URL('../git/duty-smoke-journal.ts', import.meta.url).pathname
    const jobModule = new URL('../git/duty-smoke-job.ts', import.meta.url).pathname
    const first = spawnSync('bun',['-e',`import { SmokeJournal } from ${JSON.stringify(journalModule)}; import { SmokeJobManager } from ${JSON.stringify(jobModule)}; const m=new SmokeJobManager(new SmokeJournal(${JSON.stringify(dir)})); m.start(${JSON.stringify(id)},${JSON.stringify(binding)},()=>new Promise(()=>{})); await Promise.resolve(); process.exit(0);`],{encoding:'utf8'})
    expect(first.status).toBe(0)
    const second = spawnSync('bun',['-e',`import { SmokeJournal } from ${JSON.stringify(journalModule)}; import { SmokeJobManager } from ${JSON.stringify(jobModule)}; const m=new SmokeJobManager(new SmokeJournal(${JSON.stringify(dir)})); m.recover(); process.stdout.write(m.status(${JSON.stringify(id)}).state);`],{encoding:'utf8'})
    expect(second.status).toBe(0)
    expect(second.stdout).toBe('uncertain')
  } finally { rmSync(dir, { recursive:true,force:true }) }
})
test('M2 proven-gone recovery releases the journal as failed', async () => {
 const dir=mkdtempSync(join(tmpdir(),'smoke-recovered-'))
 try {
  const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',binding='a'.repeat(64),j=new SmokeJournal(dir);j.start(id,binding);j.attachHandle(id,binding,'owned')
  const m=new SmokeJobManager(j);await m.recoverOwned(async()=>[{phase:'gone',ok:true,at:new Date().toISOString()}])
  expect(m.status(id)?.state).toBe('failed')
 }finally{rmSync(dir,{recursive:true,force:true})}
})
test('M3 daemon jobs queue until the previous execution has cleaned up', async () => {
 const dir=mkdtempSync(join(tmpdir(),'smoke-queue-'))
 try {
  const m=new SmokeJobManager(new SmokeJournal(dir)),binding='a'.repeat(64),a='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',b='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  let finish!:()=>void;const starts:string[]=[]
  m.start(a,binding,async()=>{starts.push('a');await new Promise<void>(r=>{finish=r});return {ok:false,cleanupVerified:true,receipt:{}}})
  m.start(b,binding,async()=>{starts.push('b');return {ok:false,cleanupVerified:true,receipt:{}}})
  await new Promise(r=>setTimeout(r,0));expect(starts).toEqual(['a']);finish();await m.wait(b);expect(starts).toEqual(['a','b'])
 }finally{rmSync(dir,{recursive:true,force:true})}
})
test('M3 uncertainty blocks queued executions; queued cancellation never spawns', async () => {
 const dir=mkdtempSync(join(tmpdir(),'smoke-queue-blocked-'))
 try{
  const m=new SmokeJobManager(new SmokeJournal(dir)),binding='a'.repeat(64),a='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',b='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',c='cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  let release!:()=>void,ran=false
  m.start(a,binding,async()=>{await new Promise<void>(r=>{release=r});return {ok:false,cleanupVerified:false,receipt:{}}})
  m.start(b,binding,async()=>{ran=true;return {ok:true,cleanupVerified:true,receipt:{}}})
  m.start(c,binding,async()=>{ran=true;return {ok:true,cleanupVerified:true,receipt:{}}})
  expect(m.cancel(c,binding)).toBe(true);await new Promise(r=>setTimeout(r,0));release();await m.wait(c)
  expect(ran).toBe(false);expect(m.status(a)?.state).toBe('uncertain');expect(m.status(b)?.state).toBe('failed');expect(m.status(c)?.state).toBe('cancelled')
 }finally{rmSync(dir,{recursive:true,force:true})}
})
test('M2 recovery leaves active executions untouched', async () => {
 const dir=mkdtempSync(join(tmpdir(),'smoke-recovery-active-'))
 try{
  const m=new SmokeJobManager(new SmokeJournal(dir)),binding='a'.repeat(64),id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';let release!:()=>void
  m.start(id,binding,async()=>{await new Promise<void>(r=>{release=r});return {ok:false,cleanupVerified:true,receipt:{}}})
  await new Promise(r=>setTimeout(r,0));expect(await m.recoverOwned(async()=>{throw Error('must not recover active')})).toEqual([]);expect(m.status(id)?.state).toBe('running');release();await m.wait(id)
 }finally{rmSync(dir,{recursive:true,force:true})}
})
