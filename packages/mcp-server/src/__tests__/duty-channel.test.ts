import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { z } from 'zod'
import { classifyDutyPublication, createDutyChannelServer } from '../duty-channel-server.js'
import type { ChannelClock, ChannelParams, NativeEvent, NativeOffer } from '../duty-channel-core.js'
import { createPrivatePublicationObserver, type PublicationObserver } from '../duty-channel-observation.js'
import { mkdtempSync, mkdirSync, chmodSync, readFileSync, writeFileSync, rmSync, realpathSync, renameSync, linkSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

class FakeClock implements ChannelClock {
  time = 0; next = 0; timers = new Map<number, { at: number; fn: () => void }>()
  now = () => this.time
  set = (delay: number, fn: () => void) => { const id = ++this.next; this.timers.set(id, { at: this.time + delay, fn }); return id }
  clear = (id: unknown) => { this.timers.delete(id as number) }
  advance(ms: number) { const target = this.time + ms; for (;;) { const entry = [...this.timers].sort((a, b) => a[1].at - b[1].at)[0]; if (!entry || entry[1].at > target) break; this.time = entry[1].at; this.timers.delete(entry[0]); entry[1].fn() } this.time = target }
}
const binding = { ownerId: 'owner', workspaceId: 'workspace', projectId: 'project', agentId: 'agent', panelInstanceId: 1, spawnAttemptId: 'spawn', sessionId: 'session', adapterGeneration: 'adapter' }
const offer = (offerId: string, fingerprint = 'a'.repeat(64)): NativeOffer => ({ consumerEpoch: 'epoch', fingerprint, offerId, unreadCount: 2 })
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
async function fixture(listener = true, initialMode: 'normal' | 'fail' | 'hang' = 'normal', nonceOffset = 0, observer?: PublicationObserver) {
  let sendMode = initialMode
  const clock = new FakeClock(); const events: NativeEvent[] = []; const frames: ChannelParams[] = []; let sequence = nonceOffset
  const adapter = createDutyChannelServer(binding, e => events.push(e), { clock, random: () => (++sequence).toString(16).padStart(64, '0'), observer })
  const client = new Client({ name: 'client', version: '1' })
  if (listener) client.setNotificationHandler(z.object({ method: z.literal('notifications/claude/channel'), params: z.object({ content: z.string(), meta: z.object({ nonce: z.string() }) }) }), message => { frames.push(message.params) })
  const [ct, st] = InMemoryTransport.createLinkedPair(); const send = st.send.bind(st)
  st.send = async (message, options) => { if ('method' in message && message.method === 'notifications/claude/channel') { if (sendMode === 'fail') throw new Error('simulated'); if (sendMode === 'hang') return new Promise<void>(() => {}) } return send(message, options) }
  await Promise.all([adapter.server.connect(st), client.connect(ct)])
  const confirm = async (nonce: string, extra?: Record<string, unknown>) => client.callTool({ name: 'confirm_hint', arguments: { nonce, ...extra } })
  return { clock, events, frames, adapter, client, confirm, setMode: (mode: 'normal' | 'fail' | 'hang') => { sendMode = mode }, close: async () => { await client.close(); await adapter.server.close() } }
}
async function ready(f: Awaited<ReturnType<typeof fixture>>) { await f.client.listTools(); f.clock.advance(5000); await flush(); await f.confirm(f.frames[0]!.meta.nonce) }

describe('native duty channel SDK factory', () => {
  it('writes to an initialized client without a listener but never qualifies', async () => {
    const f = await fixture(false); try { assert.deepEqual(f.client.getServerCapabilities()?.experimental, { 'claude/channel': {} }); await f.client.listTools(); f.clock.advance(5000); await flush(); f.adapter.offer(offer('a')); assert.equal(f.events.filter(e => e.type === 'qualified').length, 0); assert.deepEqual(f.events.map(e => e.type === 'result' && e.status), ['no_subscriber']); f.clock.advance(130_000); await f.client.listTools(); f.clock.advance(100_000); assert.equal(f.events.filter(e => e.type === 'qualified').length, 0) } finally { await f.close() }
  })
  it('probes once after tools/list, enforces strict receipt, and keeps nonce out of results and control', async () => {
    const f = await fixture(); try {
      f.clock.advance(10_000); assert.equal(f.frames.length, 0)
      const list = await f.client.listTools(); assert.equal(list.tools.length, 1); assert.equal(list.tools[0]!.name, 'confirm_hint'); assert.equal(list.tools[0]!.inputSchema.additionalProperties, false)
      f.clock.advance(4999); assert.equal(f.frames.length, 0); f.clock.advance(1); await flush(); assert.equal(f.frames.length, 1)
      const nonce = f.frames[0]!.meta.nonce; assert.ok(!f.frames[0]!.content.includes(nonce)); assert.ok(!JSON.stringify(list).includes(nonce)); assert.ok(!JSON.stringify(f.client.getInstructions()).includes(nonce)); assert.equal(Buffer.byteLength(JSON.stringify(f.frames[0])), Buffer.byteLength(JSON.stringify(f.frames[0]), 'utf8'))
      const wrong = await f.confirm('f'.repeat(64)); const extra = await f.confirm(nonce, { ready: true }); assert.deepEqual(wrong, extra); assert.equal(f.events.length, 0)
      const valid = await f.confirm(nonce); assert.deepEqual(valid, wrong); assert.equal(f.events[0]?.type, 'qualified'); assert.ok(!JSON.stringify(f.events).includes(nonce)); await f.confirm(nonce); assert.equal(f.events.length, 1)
      await f.client.listTools(); f.clock.advance(200_000); await flush(); assert.equal(f.frames.length, 1)
    } finally { await f.close() }
  })
  it('expires probes without retry and rejects a foreign or replayed nonce', async () => {
    const a = await fixture(); const b = await fixture(true, 'normal', 100); try { await a.client.listTools(); await b.client.listTools(); a.clock.advance(5000); b.clock.advance(5000); await flush();
      await b.confirm(a.frames[0]!.meta.nonce); assert.equal(b.events.length, 0); a.clock.advance(120_000); await a.confirm(a.frames[0]!.meta.nonce); assert.equal(a.events.length, 0); await a.client.listTools(); a.clock.advance(200_000); assert.equal(a.frames.length, 1)
    } finally { await a.close(); await b.close() }
  })
  it('enforces cooldown, receipts, bounded attempts, late suppression, and state replacement', async () => {
    const f = await fixture(); try { await ready(f); assert.equal(f.events[0]?.type, 'qualified'); f.adapter.offer(offer('cool', 'b'.repeat(64))); assert.equal(f.events.at(-1)?.type === 'result' && (f.events.at(-1) as any).status, 'unavailable'); assert.equal(f.frames.length, 1)
      f.clock.advance(60_000); f.adapter.offer({ ...offer('foreign'), consumerEpoch: 'foreign' }); assert.equal((f.events.at(-1) as any).status, 'no_subscriber'); f.adapter.offer(offer('a')); await flush(); assert.equal(f.frames.length, 2); const a = f.frames[1]!.meta.nonce
      assert.equal(f.events.filter(e => e.type === 'result' && e.status === 'accepted').length, 0)
      f.clock.advance(55_000); assert.equal((f.events.at(-1) as any).status, 'unconfirmed'); f.clock.advance(5000); f.adapter.offer(offer('b')); await flush(); const b = f.frames[2]!.meta.nonce
      await f.confirm(a); assert.equal(f.events.at(-1)?.type, 'state_confirmed'); assert.ok(!f.events.some(e => e.type === 'result' && e.offer.offerId === 'b' && e.status === 'accepted'))
      await f.confirm(b); assert.equal((f.events.at(-1) as any).status, 'accepted'); f.adapter.offer(offer('c')); assert.equal((f.events.at(-1) as any).status, 'duplicate'); assert.equal(f.frames.length, 3)
      f.clock.advance(25 * 60 * 60_000); f.adapter.offer(offer('d')); assert.equal(f.frames.length, 3)
      f.adapter.offer(offer('new', 'b'.repeat(64))); await flush(); const newNonce = f.frames[3]!.meta.nonce; f.clock.advance(60_000); f.adapter.offer(offer('back')); await flush(); await f.confirm(newNonce); assert.ok(!f.events.some(e => e.type === 'state_confirmed' && e.offer.offerId === 'new')); assert.equal(f.frames.length, 5)
      for (const frame of f.frames) { assert.ok(Buffer.byteLength(JSON.stringify(frame), 'utf8') <= 512); assert.ok(!frame.content.includes(frame.meta.nonce)); assert.ok(!JSON.stringify(f.events).includes(frame.meta.nonce)) }
    } finally { await f.close() }
  })
  it('stops after three unanswered notifications and preserves no active TTL rearm', async () => {
    const f = await fixture(); try { await ready(f); f.clock.advance(60_000); for (let i = 0; i < 3; i++) { f.adapter.offer(offer(`o${i}`)); await flush(); f.clock.advance(60_000) }; assert.equal(f.events.filter(e => e.type === 'result' && e.status === 'unconfirmed').length, 3); f.clock.advance(25 * 60 * 60_000); f.adapter.offer(offer('four')); await flush(); assert.equal(f.frames.length, 4); assert.equal((f.events.at(-1) as any).status, 'unavailable') } finally { await f.close() }
  })
  it('emits only one late state confirmation and rejects a different epoch without resetting state', async () => {
    const f = await fixture(); try {
      await ready(f); f.clock.advance(60_000)
      f.adapter.offer(offer('first')); await flush(); const firstNonce = f.frames[1]!.meta.nonce
      f.clock.advance(60_000); f.adapter.offer(offer('second')); await flush(); const secondNonce = f.frames[2]!.meta.nonce
      f.clock.advance(60_000)
      const before = f.frames.length
      f.adapter.offer({ ...offer('foreign-epoch'), consumerEpoch: 'replacement' }); await flush()
      assert.equal(f.frames.length, before)
      assert.equal((f.events.at(-1) as any).status, 'no_subscriber')
      await f.confirm(firstNonce); await f.confirm(secondNonce)
      assert.equal(f.events.filter(e => e.type === 'state_confirmed').length, 1)
      assert.deepEqual(f.events.filter(e => e.type === 'result' && (e.offer.offerId === 'first' || e.offer.offerId === 'second')).map(e => (e as any).status), ['unconfirmed', 'unconfirmed'])
      f.adapter.offer(offer('third')); assert.equal((f.events.at(-1) as any).status, 'duplicate'); assert.equal(f.frames.length, before)
    } finally { await f.close() }
  })
  it('accepts before the deadline, never replays, and handles blocked and failed hint writes', async () => {
    const f = await fixture(); try {
      await ready(f); f.clock.advance(60_000); f.adapter.offer(offer('timely')); await flush(); const nonce = f.frames[1]!.meta.nonce
      f.clock.advance(54_999); await f.confirm(nonce); assert.equal((f.events.at(-1) as any).status, 'accepted'); const count = f.events.length; await f.confirm(nonce); assert.equal(f.events.length, count)
      f.clock.advance(5001); f.setMode('fail'); f.adapter.offer(offer('failed', 'b'.repeat(64))); await flush(); assert.equal((f.events.at(-1) as any).status, 'unavailable')
      f.clock.advance(60_000); f.setMode('hang'); f.adapter.offer(offer('blocked', 'b'.repeat(64))); await flush(); f.clock.advance(55_000); assert.equal((f.events.at(-1) as any).status, 'unavailable')
      assert.equal(f.events.filter(e => e.type === 'result' && e.offer.offerId === 'blocked').length, 1)
    } finally { await f.close() }
  })
  it('supports sustained valid receipts without a lifetime call limit', async () => {
    const f = await fixture(); try { await ready(f); for (let i = 0; i < 35; i++) { f.clock.advance(60_000); f.adapter.offer(offer(`h${i}`, i.toString(16).padStart(64, '0'))); await flush(); await f.confirm(f.frames.at(-1)!.meta.nonce) }; assert.equal(f.events.filter(e => e.type === 'result' && e.status === 'accepted').length, 35) } finally { await f.close() }
  })
  it('cleans pending state on transport close and refuses failed writes', async () => {
    const f = await fixture(); try { await ready(f); f.clock.advance(60_000); f.adapter.offer(offer('x')); await flush(); const nonce = f.frames[1]!.meta.nonce; await f.client.close(); assert.equal((f.events.at(-1) as any).status, 'unavailable'); f.clock.advance(100_000); assert.ok(!JSON.stringify(f.events).includes(nonce)); assert.equal(f.events.filter(e => e.type === 'result' && e.offer.offerId === 'x').length, 1) } finally { await f.close() }
    for (const mode of ['fail', 'hang'] as const) { const bad = await fixture(true, mode); try { await bad.client.listTools(); bad.clock.advance(5000); await flush(); bad.clock.advance(120_000); await flush(); bad.adapter.offer(offer('x')); assert.equal((bad.events.at(-1) as any).status, 'no_subscriber'); assert.equal(bad.events.filter(e => e.type === 'qualified').length, 0) } finally { await bad.close() } }
  })
})

describe('private publication observation', () => {
  it('only classifies the exact fixed probe or bounded hint grammar', () => {
    assert.equal(classifyDutyPublication('Duty channel readiness check. Call confirm_hint with the nonce in metadata.','project'),'probe')
    const suffix=' unread. Call bridge_duty_inbox to review. Call confirm_hint with the nonce in metadata.'
    assert.equal(classifyDutyPublication('Duty inbox v1: project project has 2'+suffix,'project'),'hint')
    for(const content of ['unknown','Duty inbox v1: project project has 0'+suffix,'Duty inbox v1: project project has 02'+suffix,'Duty inbox v1: project foreign has 2'+suffix,'Duty inbox v1: project project has 9007199254740992'+suffix]) assert.equal(classifyDutyPublication(content,'project'),undefined)
  })
  it('distinguishes attempts, SDK returns and rejection without supplying content or affecting delivery', async () => {
    const records: string[] = []
    const observer: PublicationObserver = { attempt: kind => records.push('attempt:' + kind), settled: (kind, result) => records.push(result + ':' + kind), invalidate: () => records.push('invalid'), close: () => records.push('close') }
    const f = await fixture(true, 'normal', 0, observer)
    try {
      await ready(f); assert.deepEqual(records.slice(0, 2), ['attempt:probe', 'returned:probe'])
      f.clock.advance(60_000); f.setMode('fail'); f.adapter.offer(offer('failed')); await flush()
      assert.deepEqual(records.slice(2, 4), ['attempt:hint', 'rejected:hint'])
      assert.equal((f.events.at(-1) as any).status, 'unavailable'); assert.ok(!JSON.stringify(records).includes(f.frames[0]!.meta.nonce))
    } finally { await f.close() }
    const fault: PublicationObserver = { attempt: () => { throw Error('observer') }, settled: () => { throw Error('observer') }, invalidate: () => { throw Error('observer') }, close: () => { throw Error('observer') } }
    const g = await fixture(true, 'normal', 0, fault); try { await ready(g); assert.equal(g.events[0]?.type, 'qualified'); assert.equal(g.frames.length, 1) } finally { await g.close() }
    const noListener = await fixture(false, 'normal', 0, observer); try { await noListener.client.listTools(); noListener.clock.advance(5000); await flush(); assert.equal(noListener.events.length, 0); assert.deepEqual(records.slice(-2), ['attempt:probe','returned:probe']) } finally { await noListener.close() }
  })
  it('requires the exact owned private target, child HOME/cwd, and a drained producer bookend', async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'jerico-sdv1-isolated-'))), originalCwd = process.cwd()
    const oldHome = process.env['HOME'], oldTmp = process.env['TMPDIR'], oldProfile = process.env['BRIDGE_PROFILE']
    const home = path.join(root, 'home'), project = path.join(root, 'project'), tmp = path.join(root, 'tmp'), profile = 'sdv1-123-456'
    for (const dir of [home, project, tmp, path.join(home,'.jerico'), path.join(home,'.jerico','profiles'), path.join(home,'.jerico','profiles',profile)]) mkdirSync(dir, { mode: 0o700 })
    const targetPath = path.join(root,'native-observation-target.json'), contextPath = path.join(root,'native-adapter-observation-context.json'), cfg = path.join(home,'.jerico','profiles',profile,'settings.json')
    const target = { version: 1, ownerId: binding.ownerId, workspaceId: binding.workspaceId, projectId: binding.projectId, daemonId: 'daemon', agentId: binding.agentId, spawnAttemptId: binding.spawnAttemptId }
    writeFileSync(targetPath, JSON.stringify(target), {mode:0o600}); writeFileSync(contextPath, JSON.stringify({version:1,profile}), {mode:0o600}); writeFileSync(cfg, JSON.stringify({dutyNativeChannel:'development'}), {mode:0o600})
    process.env['HOME'] = home; delete process.env['TMPDIR']; delete process.env['BRIDGE_PROFILE']; process.chdir(project)
    const wait = async (fn: () => boolean) => { const until = Date.now()+4000; while (!fn()) { if (Date.now()>until) throw Error('observation_timeout'); await new Promise(resolve => setTimeout(resolve,20)) } }
    let observer: PublicationObserver | undefined
    try {
      assert.equal(createPrivatePublicationObserver({...binding,ownerId:'wrong'}), undefined)
      assert.equal(createPrivatePublicationObserver({...binding,spawnAttemptId:'wrong'}), undefined)
      assert.equal(createPrivatePublicationObserver({...binding,workspaceId:'wrong'}), undefined)
      assert.equal(createPrivatePublicationObserver({...binding,projectId:'wrong'}), undefined)
      chmodSync(targetPath,0o644); assert.equal(createPrivatePublicationObserver(binding), undefined); chmodSync(targetPath,0o600)
      linkSync(targetPath, targetPath+'.link'); assert.equal(createPrivatePublicationObserver(binding), undefined); unlinkSync(targetPath+'.link')
      renameSync(contextPath,contextPath+'.real');symlinkSync(contextPath+'.real',contextPath);assert.equal(createPrivatePublicationObserver(binding),undefined);unlinkSync(contextPath);renameSync(contextPath+'.real',contextPath)
      writeFileSync(cfg,JSON.stringify({dutyNativeChannel:'disabled'}),{mode:0o600});assert.equal(createPrivatePublicationObserver(binding),undefined);writeFileSync(cfg,JSON.stringify({dutyNativeChannel:'development'}),{mode:0o600})
      process.env['TMPDIR']=root;assert.equal(createPrivatePublicationObserver(binding),undefined);delete process.env['TMPDIR']
      process.env['BRIDGE_PROFILE']='dev'; assert.equal(createPrivatePublicationObserver(binding), undefined); delete process.env['BRIDGE_PROFILE']
      const originalGetuid=process.getuid; try { (process as any).getuid=undefined; assert.equal(createPrivatePublicationObserver(binding),undefined) } finally { (process as any).getuid=originalGetuid }
      observer = createPrivatePublicationObserver(binding); assert.ok(observer)
      observer.attempt('probe'); observer.settled('probe','returned')
      const journal=path.join(root,'native-adapter-adapter.jsonl'), request=path.join(root,'native-adapter-adapter.request.json')
      await wait(() => { try { return readFileSync(journal,'utf8').trim().split('\n').length === 3 } catch { return false } })
      const lines=readFileSync(journal,'utf8').trim().split('\n').map(s=>JSON.parse(s)); assert.deepEqual(lines.map(x=>x.type),['birth','attempt','returned']); assert.equal(lines[2].counts.probeReturned,1); assert.equal(lines[2].pending,0)
      writeFileSync(request, JSON.stringify({version:1,producer:lines[0].producer,requestId:'fresh'}), {mode:0o600})
      await wait(() => readFileSync(journal,'utf8').includes('"requestId":"fresh"'))
      const end=JSON.parse(readFileSync(journal,'utf8').trim().split('\n').at(-1)!); assert.equal(end.type,'bookend'); assert.equal(end.sequence,4); assert.equal(end.pending,0)
      assert.equal(createPrivatePublicationObserver(binding), undefined)
      renameSync(journal,journal+'.old'); writeFileSync(journal,'', {mode:0o600})
      observer.attempt('hint'); observer.settled('hint','returned')
      await new Promise(resolve => setTimeout(resolve,100))
      writeFileSync(request, JSON.stringify({version:1,producer:lines[0].producer,requestId:'after-loss'}), {mode:0o600})
      await new Promise(resolve => setTimeout(resolve,1200))
      assert.equal(readFileSync(journal,'utf8'),''); assert.ok(!readFileSync(journal+'.old','utf8').includes('after-loss'))
      const overflow=createPrivatePublicationObserver({...binding,adapterGeneration:'overflow'}); assert.ok(overflow)
      try {
        const overflowJournal=path.join(root,'native-adapter-overflow.jsonl'), overflowRequest=path.join(root,'native-adapter-overflow.request.json')
        await wait(()=>{try{return readFileSync(overflowJournal,'utf8').includes('"type":"birth"')}catch{return false}})
        const producer=JSON.parse(readFileSync(overflowJournal,'utf8').trim().split('\n')[0]!).producer
        for(let i=0;i<17;i++)overflow!.attempt('hint')
        writeFileSync(overflowRequest,JSON.stringify({version:1,producer,requestId:'overflow-cut'}),{mode:0o600})
        await new Promise(resolve=>setTimeout(resolve,1200))
        assert.ok(!readFileSync(overflowJournal,'utf8').includes('overflow-cut'))
      } finally {overflow?.close()}
    } finally {
      observer?.close(); await new Promise(resolve => setTimeout(resolve,20)); process.chdir(originalCwd)
      for (const [key,value] of [['HOME',oldHome],['TMPDIR',oldTmp],['BRIDGE_PROFILE',oldProfile]] as const) { if (value === undefined) delete process.env[key]; else process.env[key]=value }
      rmSync(root,{recursive:true,force:true})
    }
  })
})
