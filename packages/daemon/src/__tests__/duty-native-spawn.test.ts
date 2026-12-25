import { repoPath } from './helpers/duty-rewake-test-runtime.js'
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { connect } from 'node:net'
import { createDutyChannelServer } from '../../../mcp-server/src/duty-channel-server.js'
import type { ChannelClock, NativeEvent } from '../../../mcp-server/src/duty-channel-core.js'
import type { SpawnAttemptId } from '../shared/types.js'
class FakePty extends EventEmitter { pid = 2140000000; writes: string[] = []; write(data: string) { this.writes.push(data) }; resize() {} destroy() {}; kill() {}; onData(fn: (v: string) => void) { this.on('data', fn) }; onExit(fn: (e: unknown) => void) { this.on('exit', fn) } }
const spawned: Array<{ args: string[]; env: Record<string,string>; proc: FakePty }> = []
let failFork = false; let attemptedNativePath = ''
const originalPty = { ...require('node-pty') }; mock.module('node-pty', () => ({ ...originalPty, spawn: mock((_b: string, args: string[], opts: { env: Record<string,string> }) => { if (failFork) { attemptedNativePath = args[args.indexOf('--mcp-config') + 1] ?? ''; throw Error('mock fork failed') }; const proc = new FakePty(); spawned.push({ args, env: opts.env, proc }); return proc }) }))
const realInstall = { ...require('../hooks/install.js') }; mock.module('../hooks/install.js', () => ({ ...realInstall, prepareHookTargetForSpawn: async () => 'already-present' }))
const realUsage = { ...require('../pty/claude-usage.js') }; mock.module('../pty/claude-usage.js', () => ({ ...realUsage, startClaudeUsageWatcher: () => () => {} }))
const { DutyNativeWsRouter } = await import('../events/duty-native-ws.js'); const { getExtraMcpConfigPath } = await import('../profile.js'); const { dutyHintConsumers } = await import('../events/duty-hints.js'); const { PtyManager } = await import('../pty/manager.js'); const { SimulatorManager } = await import('../simulator/manager.js'); const { __test_handleMessage, __test_setCachedAgents, resolveDutyChannelAdapterPath, buildReadyCapabilities, isDutyInputSelected } = await import('../ws/client.js'); const { getDutyNativeRuntime } = await import('../events/duty-native-runtime.js')
const { DutyInputWsRouter } = await import('../events/duty-input-ws.js')
const oldHome = process.env.HOME; const oldTmpdir = process.env.TMPDIR; const oldProfile = process.env.BRIDGE_PROFILE; const oldKill = process.kill; let home = ''
const attempt = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' as SpawnAttemptId
const wait = async (fn: () => boolean, max = 2000) => { const end = Date.now() + max; while (!fn()) { if (Date.now() > end) throw Error('wait_timeout'); await new Promise(r => setTimeout(r, 15)) } }
function credential(id: SpawnAttemptId = attempt) { return `jpc1.${Buffer.from(JSON.stringify(['owner','daemon','agent',id])).toString('base64url')}.${Buffer.alloc(32, 7).toString('base64url')}` }
beforeEach(() => { spawned.length = 0; failFork = false; attemptedNativePath = ''; home = fs.mkdtempSync(path.join(os.tmpdir(), 'duty-spawn-')); process.env.HOME = home; process.env.TMPDIR = home; process.env.BRIDGE_PROFILE = 'native-test'; process.kill = mock(() => true) as typeof process.kill })
afterEach(() => { process.kill = oldKill; if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome; if (oldTmpdir === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = oldTmpdir; if (oldProfile === undefined) delete process.env.BRIDGE_PROFILE; else process.env.BRIDGE_PROFILE = oldProfile; fs.rmSync(home, { recursive: true, force: true }) })
afterAll(() => { mock.module('node-pty', () => ({ ...originalPty })); mock.module('../hooks/install.js', () => ({ ...realInstall })); mock.module('../pty/claude-usage.js', () => ({ ...realUsage })) })
function fixture(optin = true) {
  const manager = new PtyManager(); const sim = new SimulatorManager('daemon'); const frames: any[] = []; const ws = { readyState: 1, send: (data: string) => frames.push(JSON.parse(data)) } as never
  __test_setCachedAgents([{ key: 'claude', displayName: 'Claude', binaryPath: '/fake/claude', authStatus: 'authenticated' }])
  const msg = { type: 'spawn' as const, agentId: 'agent', daemonId: 'daemon', agentKey: 'claude' as const, cols: 80, rows: 24, spawnAttemptId: attempt, workspaceId: 'workspace', projectId: 'project', cwd: home, role: 'orchestrator' as const, panelCredential: credential() }
  const config = { server: 'ws://127.0.0.1:1/ws/daemon', token: 'machine', name: 'test', ...(optin ? { dutyNativeChannel: 'development' as const } : {}) }
  const adapter = repoPath('packages/daemon/dist/duty-channel.cjs')
  return { manager, sim, frames, ws, msg, config, adapter }
}
describe('native actual spawn integration', () => {
  test('INPUT registration and tagged refusal use actual spawn, current socket and generation', async () => {
    const f = fixture(false); f.manager.setCurrentWs(f.ws)
    const router = new DutyInputWsRouter(f.manager, 'daemon', true)
    const noOptIn = new DutyInputWsRouter(f.manager, 'daemon', false)
    router.bind(f.ws, false); noOptIn.bind(f.ws, true)
    expect(buildReadyCapabilities({ version: 1, providers: {} }).dutyInboxProtectedInputV1).toBeUndefined()
    expect(buildReadyCapabilities({ version: 1, providers: {} }, { protectedInput: true }).dutyInboxProtectedInputV1).toBe(true)
    expect(isDutyInputSelected({})).toBe(false); expect(isDutyInputSelected({ dutyProtectedInput:'protected_input_v1' })).toBe(true); expect(isDutyInputSelected({ dutyProtectedInput:'protected_input_v1', dutyNativeChannel:'development' })).toBe(false)
    try {
      await __test_handleMessage(f.msg, f.ws, f.manager, f.config, f.sim, { inputRouter: router })
      router.replay(); noOptIn.replay(); expect(f.frames.filter(x => x.transport === 'protected_input_v1')).toEqual([])
      router.bind(f.ws, true)
      const original = f.manager.getPanelMetaForNative('agent', attempt)!
      for (const patch of [{credentialBound:false},{role:'developer' as const},{projectId:undefined},{workspaceId:undefined}]) { f.manager.setPanelMeta('agent', {...original,...patch}); router.replay(); expect(f.frames.filter(x => x.transport === 'protected_input_v1')).toEqual([]) }
      f.manager.setPanelMeta('agent', original); router.replay(); const first = f.frames.find(x => x.transport === 'protected_input_v1'); expect(first).toMatchObject({ qualified:true, agentId:'agent', workspaceId:'workspace', projectId:'project', spawnAttemptId:attempt })
      const hint = { type:'duty_inbox_hint',version:1,transport:'protected_input_v1',evidence:'protected_input_admission_v1',daemonId:'daemon',agentId:'agent',workspaceId:'workspace',projectId:'project',panelInstanceId:first.panelInstanceId,spawnAttemptId:attempt,consumerEpoch:first.consumerEpoch,offerId:'offer',fingerprint:'a'.repeat(64),unreadCount:1 }
      const writes = spawned[0]!.proc.writes.length; const native = { handle: mock(() => { throw Error('native diversion') }) }
      await __test_handleMessage(hint as any, f.ws, f.manager, f.config, f.sim, { inputRouter: router, nativeRouter: native as any })
      expect(f.frames.at(-1)).toMatchObject({ status:'unavailable',writeExtent:'none',offerId:'offer' }); expect(spawned[0]!.proc.writes).toHaveLength(writes); expect(native.handle).not.toHaveBeenCalled()
      const later: any[] = []; const nextWs = { readyState:1, send:(s:string) => later.push(JSON.parse(s)) } as never
      router.disconnect(f.ws); f.manager.setCurrentWs(nextWs); router.bind(nextWs, true); router.replay(); expect(later[0].consumerEpoch).toBe(first.consumerEpoch)
      await __test_handleMessage(hint as any, f.ws, f.manager, f.config, f.sim, { inputRouter:router }); expect(later).toHaveLength(1)
      await __test_handleMessage({ ...hint, projectId:'other' } as any, nextWs, f.manager, f.config, f.sim, { inputRouter:router }); expect(later).toHaveLength(1)
      await __test_handleMessage({ type:'role_apply',agentId:'agent',daemonId:'daemon',role:'developer' } as any, nextWs, f.manager, f.config, f.sim, { inputRouter:router })
      router.replay(); await __test_handleMessage(hint as any, nextWs, f.manager, f.config, f.sim, { inputRouter:router }); expect(later.filter(x=>x.transport === 'protected_input_v1')).toHaveLength(1)
      f.manager.kill('agent', true); const nextAttempt = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' as SpawnAttemptId
      await __test_handleMessage({ ...f.msg, spawnAttemptId:nextAttempt, panelCredential:credential(nextAttempt) }, nextWs, f.manager, f.config, f.sim, { inputRouter:router })
      const replacement = later.filter(x=>x.type === 'duty_inbox_consumer_state').at(-1); expect(replacement.consumerEpoch).not.toBe(first.consumerEpoch); expect(replacement.spawnAttemptId).toBe(nextAttempt)
      const count = later.length; await __test_handleMessage(hint as any, nextWs, f.manager, f.config, f.sim, { inputRouter:router }); expect(later).toHaveLength(count)
    } finally { f.manager.killAll() }
  })
  test('actual ready capability and registration branch gate native replay after the roster', () => {
    expect(buildReadyCapabilities({ version: 1, providers: {} }).dutyInboxNativeChannelV1).toBe(true)
    const source = fs.readFileSync(repoPath('packages/daemon/src/ws/client.ts'), 'utf8')
    const block = source.slice(source.indexOf("if (msg.type === 'daemon_registered') {"), source.indexOf('// Fail-safe negotiation:', source.indexOf("if (msg.type === 'daemon_registered') {")))
    expect(block).toContain('currentWs !== ws || currentWs.readyState !== WebSocket.OPEN')
    expect(block.indexOf("type: 'ready'")).toBeLessThan(block.indexOf("type: 'daemon_resync'"))
    expect(block.indexOf("type: 'daemon_resync'")).toBeLessThan(block.indexOf("nativeRouter.bind(currentWs, msg.capabilities?.dutyInboxNativeChannelV1 === true)"))
    expect(block).toContain('nativeRouter.replay()')
  })
  test('missing owned bundle never resolves an adapter planted in project cwd', () => {
    const original = process.cwd(); const owned = path.join(home, 'owned'); const project = path.join(home, 'project'); fs.mkdirSync(owned, { recursive: true }); fs.mkdirSync(path.join(project, 'packages/daemon/dist'), { recursive: true }); const entry = path.join(owned, 'index.js'); fs.writeFileSync(entry, '')
    fs.writeFileSync(path.join(project, 'packages/daemon/dist/duty-channel.cjs'), 'untrusted')
    try { process.chdir(project); expect(resolveDutyChannelAdapterPath(entry)).toBeUndefined(); const installed = path.join(owned, 'duty-channel.cjs'); fs.writeFileSync(installed, 'owned'); expect(resolveDutyChannelAdapterPath(entry)).toBe(fs.realpathSync(installed)) } finally { process.chdir(original) }
  })
  test('default off preserves ordinary Claude config and reserves the native name', async () => { const f = fixture(false); const extra = getExtraMcpConfigPath(); fs.mkdirSync(path.dirname(extra), { recursive: true }); fs.writeFileSync(extra, JSON.stringify({ mcpServers: { jerico_duty: { command: 'shadow' }, another: { command: 'other' } } })); await __test_handleMessage(f.msg, f.ws, f.manager, f.config, f.sim, { nativeAdapterPath: f.adapter }); expect(spawned.length).toBe(1); const args = spawned[0]!.args; expect(args).not.toContain('--dangerously-load-development-channels'); const cfg = JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1]!, 'utf8')); expect(cfg.mcpServers.jerico_duty).toBeUndefined(); expect(cfg.mcpServers.another.command).toBe('other'); f.manager.kill('agent', true) })
  test('actual spawn binds private config and SDK proof, then retires its resources', async () => {
    const f = fixture(); const runtime = getDutyNativeRuntime(f.manager); const events: any[] = []; runtime.setSink(e => events.push(e))
    try { await __test_handleMessage(f.msg, f.ws, f.manager, f.config, f.sim, { nativeAdapterPath: f.adapter }); expect(spawned.length).toBe(1); const p = spawned[0]!; const idx = p.args.indexOf('--mcp-config'); expect(idx).toBeGreaterThan(-1); expect(p.args).toContain('--dangerously-load-development-channels'); expect(p.args).toContain('--dangerously-skip-permissions')
      const configPath = p.args[idx + 1]!; const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8')); const e = cfg.mcpServers.jerico_duty.env; expect(e.JERICO_DUTY_INSTANCE_ID).toBe(String(f.manager.getPanelInstanceId('agent'))); expect(p.args[p.args.indexOf('--settings') + 1]).toContain('UserPromptSubmit'); expect(runtime.replay()).toEqual([]); expect(p.proc.writes).toEqual([])
      const transport = new StdioClientTransport({ command: cfg.mcpServers.jerico_duty.command, args: cfg.mcpServers.jerico_duty.args, env: e, stderr: 'pipe' }); const client = new Client({ name: 'mock-host', version: '1' }); const notices: any[] = []; client.fallbackNotificationHandler = async n => { notices.push(n) }
      try { await client.connect(transport); await client.listTools(); await wait(() => notices.length === 1, 8000); await client.callTool({ name: 'confirm_hint', arguments: { nonce: notices[0].params.meta.nonce } }); await wait(() => events.some(e => e.type === 'qualified')); const qualified = events.find(e => e.type === 'qualified'); expect(qualified.binding).toMatchObject({ ownerId: 'owner', workspaceId: 'workspace', projectId: 'project', agentId: 'agent', panelInstanceId: f.manager.getPanelInstanceId('agent'), spawnAttemptId: attempt, sessionId: p.args[p.args.indexOf('--session-id') + 1] }); expect(runtime.replay()).toHaveLength(1); const epoch = runtime.replay()[0]!.consumerEpoch; dutyHintConsumers.remove('agent', f.manager.getPanelInstanceId('agent')!); expect(runtime.replay()[0]!.consumerEpoch).toBe(epoch); expect(p.proc.writes).toEqual([]) } finally { await client.close() }
      await wait(() => events.some(e => e.type === 'removed')); expect(fs.existsSync(configPath)).toBe(true); f.manager.kill('agent', true); expect(fs.existsSync(configPath)).toBe(false)
    } finally { f.manager.killAll(); runtime.close() }
  }, 15000)
  test('actual spawned runtime remains unqualified when SDK client has no channel listener', async () => {
    const f = fixture(); const runtime = getDutyNativeRuntime(f.manager); const events: any[] = []; runtime.setSink(e => events.push(e))
    try { await __test_handleMessage(f.msg, f.ws, f.manager, f.config, f.sim, { nativeAdapterPath: f.adapter }); const args = spawned[0]!.args; const file = args[args.indexOf('--mcp-config') + 1]!; const env = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.jerico_duty.env
      const transport = new StdioClientTransport({ command: 'node', args: [f.adapter], env, stderr: 'pipe' }); const client = new Client({ name: 'no-listener', version: '1' })
      try { await client.connect(transport); await client.listTools(); await new Promise(r => setTimeout(r, 5300)); expect(events.filter(e => e.type === 'qualified')).toHaveLength(0); expect(runtime.replay()).toEqual([]); expect(spawned[0]!.proc.writes).toEqual([]) } finally { await client.close() }
    } finally { f.manager.killAll(); runtime.close() }
  }, 10000)
  test('negotiated native WS routes actual SDK and UDS receipts without broker or PTY writes', async () => {
    const f = fixture(); f.manager.setCurrentWs(f.ws); const router = new DutyNativeWsRouter(f.manager, 'daemon'); router.bind(f.ws, false)
    let now = 0; let serial = 0; const timers = new Map<number, { at: number; fn: () => void }>()
    const clock: ChannelClock = { now: () => now, set: (delay, fn) => { const n = ++serial; timers.set(n, { at: now + delay, fn }); return n }, clear: n => { timers.delete(n as number) } }
    const advance = (ms: number) => { const target = now + ms; for (;;) { const entry = [...timers].sort((a,b) => a[1].at-b[1].at)[0]; if (!entry || entry[1].at > target) break; now = entry[1].at; timers.delete(entry[0]); entry[1].fn() }; now = target }
    let adapter: ReturnType<typeof createDutyChannelServer> | undefined; let client: Client | undefined; let socket: ReturnType<typeof connect> | undefined
    try {
      await __test_handleMessage(f.msg, f.ws, f.manager, f.config, f.sim, { nativeAdapterPath: f.adapter, nativeRouter: router }); const args = spawned[0]!.args; const file = args[args.indexOf('--mcp-config') + 1]!; const env = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.jerico_duty.env
      socket = connect(env.JERICO_DUTY_SOCKET); socket.on('error', () => {}); await new Promise<void>(r => socket!.once('connect', r)); let buffer = ''; let bound: any; const offers: any[] = []
      socket.on('data', data => { buffer += data; for (;;) { const n = buffer.indexOf('\n'); if (n < 0) break; const frame = JSON.parse(buffer.slice(0,n)); buffer = buffer.slice(n+1); if (frame.type === 'attached') bound = frame.binding; else if (frame.type === 'offer') { offers.push(frame.offer); adapter?.offer(frame.offer) } } })
      const send = (frame: unknown) => socket!.write(JSON.stringify(frame) + '\n')
      send({ v: 1, type: 'attach', credential: env.JERICO_DUTY_CREDENTIAL, agentId: env.JERICO_DUTY_AGENT_ID, panelInstanceId: Number(env.JERICO_DUTY_INSTANCE_ID), spawnAttemptId: env.JERICO_DUTY_SPAWN_ATTEMPT_ID }); await wait(() => !!bound)
      let counter = 0; adapter = createDutyChannelServer(bound, (event: NativeEvent) => { if (event.type === 'qualified') send({ v: 1, type: 'qualified', startupCooldownMs: event.startupCooldownMs }); else if (event.type === 'result') send({ v: 1, type: 'result', offer: event.offer, status: event.status }); else send({ v: 1, type: 'state_confirmed', offer: event.offer, status: 'confirmed' }) }, { clock, random: () => (++counter).toString(16).padStart(64, '0') })
      client = new Client({ name: 'test-host', version: '1' }); const notices: any[] = []; client.fallbackNotificationHandler = async n => { notices.push(n) }; const [ct, st] = InMemoryTransport.createLinkedPair(); await Promise.all([adapter.server.connect(st), client.connect(ct)]); await client.listTools(); advance(5000); await wait(() => notices.length === 1)
      const probe = notices[0].params.meta.nonce; await client.callTool({ name: 'confirm_hint', arguments: { nonce: probe } }); await wait(() => getDutyNativeRuntime(f.manager).replay().length === 1); expect(f.frames.filter(x => x.type === 'duty_inbox_consumer_state')).toHaveLength(0)
      router.bind(f.ws, true); router.replay(); const first = f.frames.find(x => x.type === 'duty_inbox_consumer_state'); expect(first.transport).toBe('native_channel_v1'); expect(first.evidence).toBe('channel_nonce_roundtrip_v1'); expect(JSON.stringify(f.frames)).not.toContain(probe); expect(JSON.stringify(f.frames)).not.toContain(env.JERICO_DUTY_CREDENTIAL)
      const hint = { type: 'duty_inbox_hint' as const, version: 1 as const, transport: 'native_channel_v1' as const, evidence: 'channel_nonce_roundtrip_v1' as const, daemonId: 'daemon', agentId: 'agent', workspaceId: 'workspace', projectId: 'project', panelInstanceId: bound.panelInstanceId, spawnAttemptId: attempt, consumerEpoch: first.consumerEpoch, offerId: 'offer-a', fingerprint: 'a'.repeat(64), unreadCount: 1 }
      const legacy = { ...hint } as any; delete legacy.transport; delete legacy.evidence; delete legacy.workspaceId
      await __test_handleMessage(legacy, f.ws, f.manager, f.config, f.sim, { nativeRouter: router }); expect(f.frames.some(x => x.offerId === legacy.offerId && x.status === 'no_subscriber')).toBe(true); f.frames.length = 0
      router.bind(f.ws, false); await __test_handleMessage(hint, f.ws, f.manager, f.config, f.sim, { nativeRouter: router }); expect(f.frames).toEqual([]); router.bind(f.ws, true); router.replay(); f.frames.length = 0
      for (const bad of [{ ...hint, evidence: 'unknown' }, { ...hint, extra: 1 }, { ...hint, fingerprint: 'bad' }, { ...hint, panelInstanceId: -1 }]) await __test_handleMessage(bad as any, f.ws, f.manager, f.config, f.sim, { nativeRouter: router })
      expect(f.frames).toEqual([]); expect(offers).toEqual([])
      const invalid = { ...hint, agentId: 'foreign' }
      for (let i = 0; i < 4; i++) await __test_handleMessage({ ...invalid, offerId: 'invalid-' + i }, f.ws, f.manager, f.config, f.sim, { nativeRouter: router })
      await __test_handleMessage({ ...invalid, offerId: 'new-state', fingerprint: 'f'.repeat(64) }, f.ws, f.manager, f.config, f.sim, { nativeRouter: router })
      expect(f.frames.filter(x => x.status === 'stale_target')).toHaveLength(4); f.frames.length = 0

      advance(60_000); await __test_handleMessage(hint, f.ws, f.manager, f.config, f.sim, { nativeRouter: router }); await wait(() => notices.length === 2); expect(f.frames.filter(x => x.type === 'duty_inbox_hint_result')).toHaveLength(0)
      const receipt = notices[1].params.meta.nonce; await client.callTool({ name: 'confirm_hint', arguments: { nonce: receipt } }); await wait(() => f.frames.some(x => x.type === 'duty_inbox_hint_result')); expect(f.frames.find(x => x.type === 'duty_inbox_hint_result').status).toBe('accepted'); send({ v: 1, type: 'result', offer: offers[0], status: 'accepted' }); await new Promise(r => setTimeout(r, 25)); expect(f.frames.filter(x => x.offerId === 'offer-a')).toHaveLength(1); expect(JSON.stringify(f.frames)).not.toContain(receipt)
      advance(60_000); const b = { ...hint, offerId: 'offer-b', fingerprint: 'b'.repeat(64) }; await __test_handleMessage(b, f.ws, f.manager, f.config, f.sim, { nativeRouter: router }); await wait(() => notices.length === 3); advance(55_000); await wait(() => f.frames.some(x => x.offerId === 'offer-b' && x.status === 'unconfirmed')); await client.callTool({ name: 'confirm_hint', arguments: { nonce: notices[2].params.meta.nonce } }); await wait(() => f.frames.some(x => x.type === 'duty_inbox_hint_state_confirmed' && x.offerId === 'offer-b'))
      advance(60_000); const c = { ...hint, offerId: 'offer-c', fingerprint: 'c'.repeat(64) }; await __test_handleMessage(c, f.ws, f.manager, f.config, f.sim, { nativeRouter: router }); await wait(() => notices.length === 4)
      const d = { ...hint, offerId: 'offer-d', fingerprint: 'd'.repeat(64) }; await __test_handleMessage(d, f.ws, f.manager, f.config, f.sim, { nativeRouter: router }); await wait(() => f.frames.some(x => x.offerId === 'offer-c' && x.status === 'unavailable')); expect(f.frames.filter(x => x.offerId === 'offer-c' && x.type === 'duty_inbox_hint_result')).toHaveLength(1); await wait(() => offers.some(x => x.offerId === 'offer-d'))
      const nextFrames: any[] = []; const newer = { readyState: 1, send: (data: string) => nextFrames.push(JSON.parse(data)) } as never; f.manager.setCurrentWs(newer); router.bind(newer, true); router.replay(); expect(nextFrames[0].consumerEpoch).toBe(first.consumerEpoch)
      const n = offers.length; await __test_handleMessage({ ...b, offerId: 'old-socket' }, f.ws, f.manager, f.config, f.sim, { nativeRouter: router }); await new Promise(r => setTimeout(r, 25)); expect(offers.length).toBe(n); expect(spawned[0]!.proc.writes).toEqual([])
      const leases = getDutyNativeRuntime(f.manager).leases as any; const originalSend = leases.send
      leases.send = function (target: any, frame: any) { return frame.type === 'offer' ? false : originalSend.call(this, target, frame) }
      try { await __test_handleMessage({ ...hint, offerId: 'send-failure', fingerprint: 'e'.repeat(64) }, newer, f.manager, f.config, f.sim, { nativeRouter: router }) } finally { leases.send = originalSend }
      expect(nextFrames.filter(x => x.offerId === 'send-failure' && x.type === 'duty_inbox_hint_result')).toHaveLength(1); expect(nextFrames.find(x => x.offerId === 'send-failure').status).toBe('unavailable')
      socket.destroy(); await wait(() => nextFrames.some(x => x.qualified === false)); expect(nextFrames.find(x => x.qualified === false).previousConsumerEpoch).toBe(first.consumerEpoch)
    } finally { socket?.destroy(); await client?.close(); await adapter?.server.close(); f.manager.killAll(); router.close() }
  })
  test.each([false, true])('retirement cleans the real lease and config with native publication throw=%s', async throwing => {
    const f = fixture(); f.manager.setCurrentWs(f.ws); const router = new DutyNativeWsRouter(f.manager, 'daemon'); router.bind(f.ws, true)
    let socket: ReturnType<typeof connect> | undefined
    try {
      await __test_handleMessage(f.msg, f.ws, f.manager, f.config, f.sim, { nativeAdapterPath: f.adapter, nativeRouter: router })
      const args = spawned[0]!.args; const file = args[args.indexOf('--mcp-config') + 1]!
      const env = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.jerico_duty.env
      socket = connect(env.JERICO_DUTY_SOCKET); socket.on('error', () => {}); await new Promise<void>(r => socket!.once('connect', r))
      let attached = false; socket.on('data', data => { if (String(data).includes('attached')) attached = true })
      const send = (frame: unknown) => socket!.write(JSON.stringify(frame) + '\n')
      send({ v: 1, type: 'attach', credential: env.JERICO_DUTY_CREDENTIAL, agentId: env.JERICO_DUTY_AGENT_ID, panelInstanceId: Number(env.JERICO_DUTY_INSTANCE_ID), spawnAttemptId: env.JERICO_DUTY_SPAWN_ATTEMPT_ID }); await wait(() => attached)
      send({ v: 1, type: 'qualified', startupCooldownMs: 0 }); await wait(() => f.frames.some(x => x.qualified === true))
      const runtime = getDutyNativeRuntime(f.manager) as any; const record = [...runtime.leases.records.values()][0] as any
      if (throwing) {
        (f.ws as any).send = (data: string) => { if (JSON.parse(data).type.startsWith('duty_inbox_')) throw new Error('synthetic native publication failure'); f.frames.push(JSON.parse(data)) }
        const current = runtime.replay()[0]
        await __test_handleMessage({ type: 'duty_inbox_hint', version: 1, transport: 'native_channel_v1', evidence: 'channel_nonce_roundtrip_v1', daemonId: 'daemon', agentId: 'foreign', workspaceId: 'workspace', projectId: 'project', panelInstanceId: 1, spawnAttemptId: attempt, consumerEpoch: current.consumerEpoch, offerId: 'refused', fingerprint: 'a'.repeat(64), unreadCount: 1 } as any, f.ws, f.manager, f.config, f.sim, { nativeRouter: router })
        expect(runtime.replay()[0].consumerEpoch).toBe(current.consumerEpoch)
      }
      f.manager.kill('agent', true)
      await wait(() => !fs.existsSync(env.JERICO_DUTY_SOCKET))
      expect(record.server.listening).toBe(false); expect(record.lease).toBeUndefined(); expect(fs.existsSync(file)).toBe(false); expect(runtime.records.size).toBe(0)
    } finally { (f.ws as any).send = () => {}; socket?.destroy(); f.manager.killAll(); router.close() }
  })
  test('native production config preserves the ordinary HTTP bridge and panel credential', async () => {
    const f = fixture(); const old = process.env.BRIDGE_MCP_URL; process.env.BRIDGE_MCP_URL = 'http://127.0.0.1:41234'
    try { await __test_handleMessage(f.msg, f.ws, f.manager, f.config, f.sim, { nativeAdapterPath: f.adapter }); const args = spawned[0]!.args; const file = args[args.indexOf('--mcp-config') + 1]!; const cfg = JSON.parse(fs.readFileSync(file, 'utf8'))
      expect(cfg.mcpServers.bridge.type).toBe('http'); expect(cfg.mcpServers.bridge.headers.Authorization).toBe(`Bearer ${f.msg.panelCredential}`); expect(cfg.mcpServers.jerico_duty.alwaysLoad).toBe(true)
    } finally { if (old === undefined) delete process.env.BRIDGE_MCP_URL; else process.env.BRIDGE_MCP_URL = old; f.manager.killAll() }
  })
  test('worker and machine-token fallback never activate native launch', async () => {
    for (const change of [{ role: 'developer' as const }, { panelCredential: undefined }]) { const f = fixture(); try { await __test_handleMessage({ ...f.msg, ...change }, f.ws, f.manager, f.config, f.sim, { nativeAdapterPath: f.adapter }); expect(spawned.at(-1)!.args).not.toContain('--dangerously-load-development-channels') } finally { f.manager.killAll() } }
  })
  test('cancellation after preparation aborts the reserved generation without forking', async () => {
    const f = fixture(); try { await __test_handleMessage(f.msg, f.ws, f.manager, f.config, f.sim, { nativeAdapterPath: f.adapter, beforeManagerSpawn: async () => { f.manager.cancelSpawnAttempt('agent', attempt) } }); expect(spawned).toHaveLength(0); expect(f.manager.getScheduledCleanupRoster()).toEqual([]) } finally { f.manager.killAll() }
  })
  test('old retirement cannot remove a replacement native config', async () => {
    const f = fixture(); const runtime = getDutyNativeRuntime(f.manager); const next = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' as SpawnAttemptId
    try { await __test_handleMessage(f.msg, f.ws, f.manager, f.config, f.sim, { nativeAdapterPath: f.adapter }); const first = spawned[0]!; const firstPath = first.args[first.args.indexOf('--mcp-config') + 1]!; const firstId = f.manager.getPanelInstanceId('agent')!
      await __test_handleMessage({ ...f.msg, spawnAttemptId: next, panelCredential: credential(next) }, f.ws, f.manager, f.config, f.sim, { nativeAdapterPath: f.adapter }); expect(spawned).toHaveLength(2); const second = spawned[1]!; const secondPath = second.args[second.args.indexOf('--mcp-config') + 1]!; expect(firstPath).not.toBe(secondPath); expect(fs.existsSync(firstPath)).toBe(false); expect(fs.existsSync(secondPath)).toBe(true)
      runtime.retire('agent', firstId); expect(fs.existsSync(secondPath)).toBe(true); f.manager.kill('agent', true); expect(fs.existsSync(secondPath)).toBe(false)
    } finally { f.manager.killAll(); runtime.close() }
  })
  test('an exception at the pre-spawn barrier releases the native reservation and metadata', async () => {
    const f = fixture(); try { await expect(__test_handleMessage(f.msg, f.ws, f.manager, f.config, f.sim, { nativeAdapterPath: f.adapter, beforeManagerSpawn: async () => { throw Error('isolated failure') } })).rejects.toThrow('isolated failure'); expect(spawned).toHaveLength(0); expect(f.manager.getScheduledCleanupRoster()).toEqual([]) } finally { f.manager.killAll() }
  })
  test('fork failure removes the private config and reserved ownership', async () => {
    const f = fixture(); try { await __test_handleMessage(f.msg, f.ws, f.manager, f.config, f.sim, { nativeAdapterPath: f.adapter, beforeManagerSpawn: async () => { failFork = true } }); expect(spawned).toHaveLength(0); expect(attemptedNativePath).toContain('/tmp/jc-'); expect(fs.existsSync(attemptedNativePath)).toBe(false); expect(f.manager.getScheduledCleanupRoster()).toEqual([]) } finally { f.manager.killAll() }
  })
  test('final environment debug changes refuse fork and clean reserved preparation', async () => {
    const f = fixture(); const old = process.env.DEBUG_SDK; const oldWhitelist = process.env.BRIDGE_ENV_WHITELIST
    try { await __test_handleMessage(f.msg, f.ws, f.manager, f.config, f.sim, { nativeAdapterPath: f.adapter, beforeManagerSpawn: async () => { process.env.DEBUG_SDK = '1'; process.env.BRIDGE_ENV_WHITELIST = '0' } }); expect(spawned).toHaveLength(0); expect(f.manager.getScheduledCleanupRoster()).toEqual([]) } finally { if (old === undefined) delete process.env.DEBUG_SDK; else process.env.DEBUG_SDK = old; if (oldWhitelist === undefined) delete process.env.BRIDGE_ENV_WHITELIST; else process.env.BRIDGE_ENV_WHITELIST = oldWhitelist; f.manager.killAll() }
  })
})
