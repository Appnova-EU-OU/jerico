import { repoPath } from './helpers/duty-rewake-test-runtime.js'
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { SpawnAttemptId } from '../shared/types.js'

class FakePty extends EventEmitter {
  pid = 2_000_000_001 + processes.length
  fail = false
  writes: string[] = []
  write(value: string) { if (this.fail) throw new Error('simulated write failure'); this.writes.push(value) }
  resize() {} destroy() {} kill() {}
  onData(fn: (data: string) => void) { this.on('data', fn) }
  onExit(fn: (event: { exitCode: number; signal: number | null }) => void) { this.on('exit', fn) }
}
const processes: FakePty[] = []
const realNodePty = { ...require('node-pty') }
mock.module('node-pty', () => ({ ...realNodePty, spawn: () => { const p = new FakePty(); processes.push(p); return p } }))
const { PtyManager } = await import('../pty/manager.js')
const { nativeInputEvidenceEnabled, newNativeInputCounters, addNativeInputCounter } = await import('../pty/native-input-evidence.js')
const attempt = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' as SpawnAttemptId
const replacement = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' as SpawnAttemptId
const names = ['HOME', 'TMPDIR', 'BRIDGE_PROFILE', 'JERICO_ISOLATED_HARNESS', 'JERICO_SDV1_DESCENDANT_PROOF', 'JERICO_HARNESS_FILE_TOKEN_STORE', 'SDV1_ACK_EVIDENCE_PATH'] as const
const oldEnv = Object.fromEntries(names.map(k => [k, process.env[k]]))
const oldCwd = process.cwd(); const oldKill = process.kill
let root: string
const enc = (value: string) => Buffer.from(value).toString('base64')
const start = (m: InstanceType<typeof PtyManager>, generation: SpawnAttemptId = attempt) => m.spawn('panel', 'claude', '/fake/claude', [], 80, 24, () => {}, () => {}, undefined, generation)
const duty = (m: InstanceType<typeof PtyManager>) => {
  const s = m.getDutyInputState('panel')!
  expect(m.confirmDutyInputObservation('panel', s.panelInstanceId, s.spawnAttemptId, s.mutationVersion)).toBe(true)
  return m.beginDutyInput({ agentId: 'panel', panelInstanceId: s.panelInstanceId, spawnAttemptId: s.spawnAttemptId, workspaceId: 'workspace', projectId: 'project', consumerEpoch: 'epoch', socket: {}, offerId: 'offer', fingerprint: 'a'.repeat(64) }, s.mutationVersion)!
}
beforeEach(() => {
  processes.length = 0; root = realpathSync(mkdtempSync(path.join(tmpdir(), 'jerico-sdv1-isolated-')))
  const home = path.join(root, 'home'), temp = path.join(root, 'tmp'), profile = 'sdv1-123-456'
  mkdirSync(temp); mkdirSync(path.join(home, '.jerico', 'profiles', profile), { recursive: true })
  writeFileSync(path.join(home, '.jerico', 'profiles', profile, 'settings.json'), '{}', { mode: 0o600 })
  Object.assign(process.env, { HOME: home, TMPDIR: temp, BRIDGE_PROFILE: profile, JERICO_ISOLATED_HARNESS: '1', JERICO_SDV1_DESCENDANT_PROOF: '1', JERICO_HARNESS_FILE_TOKEN_STORE: '1', SDV1_ACK_EVIDENCE_PATH: path.join(root, 'receipt-ack.json') })
  process.chdir(root); process.kill = mock(() => true) as typeof process.kill
})
afterEach(() => {
  process.chdir(oldCwd); process.kill = oldKill
  for (const key of names) { const value = oldEnv[key]; if (value === undefined) delete process.env[key]; else process.env[key] = value }
  rmSync(root, { recursive: true, force: true })
})
afterAll(() => { mock.module('node-pty', () => ({ ...realNodePty })) })

describe('private actual PTY input evidence', () => {
  test('duty ownership, foreign mutation before write, and generation hold', () => {
    const m = new PtyManager(); expect(start(m)).toBe(true)
    const s = m.getDutyInputState('panel')!; expect(s.valid).toBe(false)
    const token = duty(m); expect(m.writeDutyInput(token, 'payload', 'notice')).toBe(true)
    const before = m.getDutyInputState('panel')!.mutationVersion
    const p = processes[0]!; const original = p.write.bind(p)
    p.write = value => { expect(m.getDutyInputState('panel')!.mutationVersion).toBe(before + 1); original(value) }
    expect(m.write('panel', enc('draft'), 'user')).toBe(true)
    expect(m.getDutyInputState('panel')).toMatchObject({ frozen: true, valid: false })
    expect(m.writeDutyInput(token, 'submit', '\r')).toBe(false)
    expect(m.write('panel', enc('task'), 'orchestrator', { raw: true, deliveryOwned: true })).toBe(false)
    expect(m.write('panel', enc('\r'), 'orchestrator', { raw: true })).toBe(false)
    expect(p.writes).toEqual(['notice', 'draft'])
    expect(m.getDutyInputEvidence()).toMatchObject([{ purpose: 'payload', outcome: 'success', bytes: 6 }])
    m.killAll()
  })
  test('exact purpose, successful submit, refusal, resize and partial throw', () => {
    const m = new PtyManager(); expect(m.write('missing', enc('x'), 'orchestrator')).toBe(false); expect(start(m)).toBe(true)
    let token = duty(m); expect(m.writeDutyInput({ ...token }, 'payload', 'notice')).toBe(false)
    expect(m.writeDutyInput(token, 'payload', 'notice')).toBe(true); expect(m.writeDutyInput(token, 'submit', '\r')).toBe(true)
    expect(m.getDutyInputEvidence()?.map(e => e.purpose)).toEqual(['payload', 'submit'])
    token = duty(m); m.resize('panel', 80, 24); expect(m.writeDutyInput(token, 'payload', 'notice')).toBe(false)
    expect(m.getDutyInputState('panel')?.valid).toBe(false)
    token = duty(m); processes[0]!.fail = true
    expect(() => m.writeDutyInput(token, 'payload', 'notice')).toThrow()
    expect(m.getDutyInputState('panel')?.frozen).toBe(true)
    expect(m.getDutyInputEvidence()?.at(-1)).toMatchObject({ purpose: 'payload', outcome: 'unknown' })
    expect(m.write('panel', enc('task'), 'orchestrator')).toBe(false)
    m.kill('panel', true); expect(start(m, replacement)).toBe(true)
    expect(m.writeDutyInput(token, 'submit', '\r')).toBe(false)
    expect(m.getDutyInputState('panel')).toMatchObject({ mutationVersion: 0, frozen: false, valid: false })
    expect(m.write('panel', enc('task'), 'orchestrator', { raw: true })).toBe(true)
    m.killAll()
  })
  test('generic delivery ownership is foreign, and cancellation holds until replacement', () => {
    const m = new PtyManager(); expect(start(m)).toBe(true)
    let token = duty(m)
    expect(m.write('panel', enc('other'), 'orchestrator', { raw: true, deliveryOwned: true })).toBe(true)
    expect(m.writeDutyInput(token, 'payload', 'notice')).toBe(false)
    token = duty(m); expect(m.writeDutyInput(token, 'payload', 'notice')).toBe(true)
    expect(m.cancelDutyInput(token)).toBe(true)
    expect(m.write('panel', enc('\u001b[A'), 'orchestrator', { raw: true })).toBe(false)
    expect(m.write('panel', enc('human'), 'user')).toBe(true)
    m.kill('panel', true); expect(m.writeDutyInput(token, 'submit', '\r')).toBe(false)
    expect(start(m, replacement)).toBe(true); expect(m.write('panel', enc('next'), 'orchestrator', { raw: true })).toBe(true)
    m.killAll()
  })
  test('reentrant foreign write during payload is treated as a possible collision', () => {
    const m = new PtyManager(); expect(start(m)).toBe(true); const token = duty(m); const p = processes[0]!
    const original = p.write.bind(p); let entered = false
    p.write = value => { if (!entered) { entered = true; expect(m.write('panel', enc('human'), 'user')).toBe(true) }; original(value) }
    expect(m.writeDutyInput(token, 'payload', 'notice')).toBe(true)
    expect(m.getDutyInputState('panel')?.frozen).toBe(true); expect(m.writeDutyInput(token, 'submit', '\r')).toBe(false)
    m.killAll()
  })
  test('counts formatted UTF-8 and raw standalone submit at real manager write', () => {
    const m = new PtyManager(); expect(start(m)).toBe(true); const id = m.getPanelInstanceId('panel')!
    expect(m.getNativeInputEvidence()?.panels[0]).toMatchObject({ agentId: 'panel', panelInstanceId: id, spawnAttemptId: attempt, pid: processes[0]!.pid, attemptedCalls: 0, attemptedBytes: 0, successfulCalls: 0, successfulBytes: 0, failures: 0, available: true })
    expect(m.write('panel', enc('hi'), 'orchestrator')).toBe(true)
    expect(m.write('panel', enc('é🙂'), 'user')).toBe(true)
    expect(m.write('panel', enc('\r'), 'orchestrator', { raw: true })).toBe(true)
    expect(processes[0]!.writes).toEqual(['hi\r', 'é🙂', '\r'])
    expect(m.getNativeInputEvidence()?.panels[0]).toMatchObject({ attemptedCalls: 3, attemptedBytes: 10, successfulCalls: 3, successfulBytes: 10, failures: 0, available: true })
    m.killAll()
  })
  test('throwing write records the attempt and makes evidence unavailable', () => {
    const m = new PtyManager(); expect(start(m)).toBe(true); processes[0]!.fail = true
    expect(() => m.write('panel', enc('é'), 'user')).toThrow('simulated write failure')
    expect(m.getNativeInputEvidence()?.panels[0]).toMatchObject({ attemptedCalls: 1, attemptedBytes: 2, successfulCalls: 0, successfulBytes: 0, failures: 1, available: false })
    m.killAll()
  })
  test('no handle and retirement never fabricate a zero record; replacement starts a distinct tuple', () => {
    const m = new PtyManager(); expect(m.write('missing', enc('x'))).toBe(false); expect(m.getNativeInputEvidence()?.panels).toEqual([])
    expect(start(m)).toBe(true); const old = m.getPanelInstanceId('panel')!; m.write('panel', enc('x'), 'user'); m.kill('panel', true)
    expect(m.write('panel', enc('x'))).toBe(false); expect(m.getNativeInputEvidence()?.panels).toEqual([])
    expect(start(m, replacement)).toBe(true); expect(processes[1]!.pid).not.toBe(processes[0]!.pid); expect(m.getNativeInputEvidence()?.panels[0]).toMatchObject({ spawnAttemptId: replacement, panelInstanceId: old + 1, pid: processes[1]!.pid, attemptedCalls: 0 })
    m.killAll(); expect(m.getNativeInputEvidence()?.panels).toEqual([])
  })
  test('unowned, forged, normal and missing configuration are refused', () => {
    expect(nativeInputEvidenceEnabled()).toBe(true)
    const savedHome = process.env.HOME!; process.env.HOME = oldEnv.HOME; expect(nativeInputEvidenceEnabled()).toBe(false); process.env.HOME = savedHome
    for (const profile of ['dev', 'prod', '']) { process.env.BRIDGE_PROFILE = profile; expect(new PtyManager().getNativeInputEvidence()).toBeUndefined() }; process.env.BRIDGE_PROFILE = 'sdv1-123-456'
    process.env.JERICO_SDV1_DESCENDANT_PROOF = '0'; expect(nativeInputEvidenceEnabled()).toBe(false); process.env.JERICO_SDV1_DESCENDANT_PROOF = '1'
    expect(nativeInputEvidenceEnabled(process.env, oldCwd)).toBe(false)
    expect(nativeInputEvidenceEnabled(process.env, root, path.join(root, 'other.json'))).toBe(false)
    const cfg = path.join(savedHome, '.jerico', 'profiles', 'sdv1-123-456', 'settings.json'); chmodSync(cfg, 0o644); expect(nativeInputEvidenceEnabled()).toBe(false); chmodSync(cfg, 0o600)
    const m = new PtyManager(); expect(start(m)).toBe(true); process.env.SDV1_ACK_EVIDENCE_PATH = '/tmp/forged'; expect(m.getNativeInputEvidence()).toBeUndefined(); m.killAll()
    expect(m.getDutyInputEvidence()).toBeUndefined()
  })
  test('an unsafe instance identity cannot be used as evidence', () => {
    const m = new PtyManager(); (m as any).nextInstanceId = Number.MAX_SAFE_INTEGER + 1
    expect(start(m)).toBe(true); expect(m.getNativeInputEvidence()?.panels[0]?.available).toBe(false); m.killAll()
  })
  test('missing or unsafe live handle PID makes the exact row unavailable', () => {
    const m = new PtyManager(); expect(start(m)).toBe(true)
    const handle = (m as any).handles.get('panel')
    for (const pid of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN]) {
      handle.pid = pid
      const row = m.getNativeInputEvidence()!.panels[0]!
      expect(row.available).toBe(false); expect(row.pid).toBeUndefined()
    }
    handle.pid = processes[0]!.pid; expect(m.getNativeInputEvidence()!.panels[0]).toMatchObject({ pid: processes[0]!.pid, available: true }); m.killAll()
  })
  test('saturation is unavailable rather than a false zero', () => {
    const c = newNativeInputCounters(); c.attemptedBytes = Number.MAX_SAFE_INTEGER; addNativeInputCounter(c, 'attemptedBytes', 1)
    expect(c.available).toBe(false); expect(c.attemptedBytes).toBe(Number.MAX_SAFE_INTEGER)
  })
})

test('native core probe and confirmed hint leave the real manager counters unchanged', async () => {
  const { DutyChannelCore } = await import('../../../mcp-server/src/duty-channel-core.js')
  const m = new PtyManager(); expect(start(m)).toBe(true)
  let now = 0, serial = 0; const timers = new Map<number, { at: number; fn: () => void }>()
  const clock = { now: () => now, set: (delay: number, fn: () => void) => { const id = ++serial; timers.set(id, { at: now + delay, fn }); return id }, clear: (id: unknown) => { timers.delete(id as number) } }
  const advance = (ms: number) => { const target = now + ms; for (;;) { const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0]; if (!next || next[1].at > target) break; now = next[1].at; timers.delete(next[0]); next[1].fn() } now = target }
  const notices: Array<{ meta: { nonce: string } }> = []; const events: Array<{ type: string; status?: string }> = []
  const core = new DutyChannelCore({ ownerId: 'owner', workspaceId: 'workspace', projectId: 'project', agentId: 'panel', panelInstanceId: m.getPanelInstanceId('panel')!, spawnAttemptId: attempt, sessionId: 'session', adapterGeneration: 'adapter' }, async params => { notices.push(params) }, e => events.push(e), { clock, random: () => (++serial).toString(16).padStart(64, '0') })
  try {
    const before = m.getNativeInputEvidence(); core.toolsListed(); advance(5000); await Promise.resolve(); core.confirm(notices[0]!.meta.nonce)
    expect(events.some(e => e.type === 'qualified')).toBe(true); advance(60000)
    core.offer({ consumerEpoch: 'epoch', fingerprint: 'a'.repeat(64), offerId: 'offer', unreadCount: 1 }); await Promise.resolve(); core.confirm(notices[1]!.meta.nonce)
    expect(events.some(e => e.type === 'result' && e.status === 'accepted')).toBe(true); expect(m.getNativeInputEvidence()).toEqual(before)
    m.write('panel', enc('x'), 'user'); expect(m.getNativeInputEvidence()?.panels[0]?.attemptedBytes).toBe(1)
  } finally { core.close(); m.killAll() }
})

test('actual native router, lease and SDK hint leave PTY evidence unchanged', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
  const { connect } = await import('node:net')
  const { DutyNativeWsRouter } = await import('../events/duty-native-ws.js')
  const { getDutyNativeRuntime } = await import('../events/duty-native-runtime.js')
  const { __test_handleMessage, __test_setCachedAgents } = await import('../ws/client.js')
  const { SimulatorManager } = await import('../simulator/manager.js')
  const { createDutyChannelServer } = await import('../../../mcp-server/src/duty-channel-server.js')
  const manager = new PtyManager(); const frames: any[] = []; const ws = { readyState: 1, send: (s: string) => frames.push(JSON.parse(s)) } as never
  manager.setCurrentWs(ws); const router = new DutyNativeWsRouter(manager, 'daemon'); router.bind(ws, true)
  __test_setCachedAgents([{ key: 'claude', displayName: 'Claude', binaryPath: '/fake/claude', authStatus: 'authenticated' }])
  const credential = `jpc1.${Buffer.from(JSON.stringify(['owner','daemon','panel',attempt])).toString('base64url')}.${Buffer.alloc(32, 7).toString('base64url')}`
  const msg = { type: 'spawn' as const, agentId: 'panel', daemonId: 'daemon', agentKey: 'claude' as const, cols: 80, rows: 24, spawnAttemptId: attempt, workspaceId: 'workspace', projectId: 'project', cwd: root, role: 'orchestrator' as const, panelCredential: credential }
  const config = { server: 'ws://127.0.0.1:1/ws/daemon', token: 'machine', name: 'test', dutyNativeChannel: 'development' as const }
  const runtime = getDutyNativeRuntime(manager); const sim = new SimulatorManager('daemon')
  let socket: ReturnType<typeof connect> | undefined; let client: InstanceType<typeof Client> | undefined; let adapter: ReturnType<typeof createDutyChannelServer> | undefined
  let now = 0, serial = 0; const timers = new Map<number, { at: number; fn: () => void }>()
  const clock = { now: () => now, set: (delay: number, fn: () => void) => { const id = ++serial; timers.set(id, { at: now + delay, fn }); return id }, clear: (id: unknown) => { timers.delete(id as number) } }
  const advance = (ms: number) => { const target = now + ms; for (;;) { const next = [...timers].sort((a,b) => a[1].at-b[1].at)[0]; if (!next || next[1].at > target) break; now = next[1].at; timers.delete(next[0]); next[1].fn() } now = target }
  const wait = async (fn: () => boolean) => { const end = Date.now() + 4000; while (!fn()) { if (Date.now() > end) throw new Error('native_test_timeout'); await new Promise(r => setTimeout(r, 10)) } }
  try {
    // Capture the actual launch arguments without inspecting their contents in output.
    let args: string[] = []
    mock.module('node-pty', () => ({ ...realNodePty, spawn: (_binary: string, actual: string[]) => { args = actual; const p = new FakePty(); processes.push(p); return p } }))
    await __test_handleMessage(msg, ws, manager, config, sim, { nativeAdapterPath: repoPath('packages/daemon/dist/duty-channel.cjs'), nativeRouter: router })
    expect(processes).toHaveLength(1)
    const cfg = JSON.parse(require('node:fs').readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')); const env = cfg.mcpServers.jerico_duty.env
    const before = manager.getNativeInputEvidence(); expect(before?.panels).toHaveLength(1)
    socket = connect(env.JERICO_DUTY_SOCKET); socket.on('error', () => {}); await new Promise<void>(resolve => socket!.once('connect', resolve))
    let buffer = '', bound: any; socket.on('data', data => { buffer += data; for (;;) { const n = buffer.indexOf('\n'); if (n < 0) break; const frame = JSON.parse(buffer.slice(0, n)); buffer = buffer.slice(n + 1); if (frame.type === 'attached') bound = frame.binding; else if (frame.type === 'offer') adapter?.offer(frame.offer) } })
    const send = (frame: unknown) => socket!.write(JSON.stringify(frame) + '\n')
    send({ v: 1, type: 'attach', credential: env.JERICO_DUTY_CREDENTIAL, agentId: env.JERICO_DUTY_AGENT_ID, panelInstanceId: Number(env.JERICO_DUTY_INSTANCE_ID), spawnAttemptId: env.JERICO_DUTY_SPAWN_ATTEMPT_ID }); await wait(() => !!bound)
    adapter = createDutyChannelServer(bound, event => { if (event.type === 'qualified') send({ v: 1, type: 'qualified', startupCooldownMs: event.startupCooldownMs }); else if (event.type === 'result') send({ v: 1, type: 'result', offer: event.offer, status: event.status }); else send({ v: 1, type: 'state_confirmed', offer: event.offer, status: 'confirmed' }) }, { clock, random: () => (++serial).toString(16).padStart(64, '0') })
    client = new Client({ name: 'test-host', version: '1' }); const notices: any[] = []; client.fallbackNotificationHandler = async notice => { notices.push(notice) }
    const [ct, st] = InMemoryTransport.createLinkedPair(); await Promise.all([adapter.server.connect(st), client.connect(ct)]); await client.listTools(); advance(5000); await wait(() => notices.length === 1)
    await client.callTool({ name: 'confirm_hint', arguments: { nonce: notices[0].params.meta.nonce } }); await wait(() => runtime.replay().length === 1); router.replay(); const state = frames.find(f => f.type === 'duty_inbox_consumer_state')
    advance(60000); await __test_handleMessage({ type: 'duty_inbox_hint', version: 1, transport: 'native_channel_v1', evidence: 'channel_nonce_roundtrip_v1', daemonId: 'daemon', agentId: 'panel', workspaceId: 'workspace', projectId: 'project', panelInstanceId: bound.panelInstanceId, spawnAttemptId: attempt, consumerEpoch: state.consumerEpoch, offerId: 'offer-a', fingerprint: 'a'.repeat(64), unreadCount: 1 }, ws, manager, config, sim, { nativeRouter: router })
    await wait(() => notices.length === 2); await client.callTool({ name: 'confirm_hint', arguments: { nonce: notices[1].params.meta.nonce } }); await wait(() => frames.some(f => f.type === 'duty_inbox_hint_result' && f.status === 'accepted'))
    expect(manager.getNativeInputEvidence()).toEqual(before); manager.write('panel', enc('x'), 'user'); expect(manager.getNativeInputEvidence()?.panels[0]?.attemptedBytes).toBe(1)
  } finally { await client?.close(); await adapter?.server.close(); socket?.destroy(); manager.killAll(); runtime.close() }
}, 15000)
