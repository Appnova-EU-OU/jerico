import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { connect } from 'node:net'
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SpawnAttemptId } from '../shared/types.js'
import type { PtyGenerationReservation } from '../pty/manager.js'
import { DutyChannelLeases } from '../events/duty-channel.js'
import { prepareDutyNativeLaunch } from '../events/duty-native-launch.js'
const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' as SpawnAttemptId
const session = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
class FakePty extends EventEmitter { pid = 2140000000; write() {} resize() {} destroy() {} kill() {} onData(fn: (s: string) => void) { this.on('data', fn) } onExit(fn: (e: unknown) => void) { this.on('exit', fn) } }
const realPty = { ...require('node-pty') }; mock.module('node-pty', () => ({ ...realPty, spawn: mock(() => new FakePty()) }))
const { PtyManager } = await import('../pty/manager.js')
const oldHome = process.env.HOME; const oldKill = process.kill; let home = ''; let adapter = ''
beforeEach(() => { home = mkdtempSync(path.join(os.tmpdir(), 'duty-launch-')); process.env.HOME = home; process.kill = mock(() => true) as typeof process.kill; adapter = path.join(home, 'duty-channel.cjs'); writeFileSync(adapter, '', { mode: 0o600 }) })
afterEach(() => { process.kill = oldKill; if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome; rmSync(home, { recursive: true, force: true }) })
afterAll(() => { mock.module('node-pty', () => ({ ...realPty })) })
function credential(owner = 'owner', daemon = 'daemon', agent = 'agent', attempt = a) { return `jpc1.${Buffer.from(JSON.stringify([owner, daemon, agent, attempt])).toString('base64url')}.${Buffer.alloc(32, 7).toString('base64url')}` }
const launch = () => ({ agentKey: 'claude', role: 'orchestrator', workspaceId: 'workspace', projectId: 'project', agentId: 'agent', daemonId: 'daemon', spawnAttemptId: a, sessionId: session, panelCredential: credential() })
const config = { server: 'ws://127.0.0.1', token: 'machine-fixture', name: 'fixture', dutyNativeChannel: 'development' as const }
const normal = () => ({ mcpServers: { bridge: { type: 'http', url: 'http://bridge.test', headers: { Authorization: 'fixture' } }, extra: { command: 'extra' }, jerico_duty: { command: 'shadow' } } })
function setup() {
  const manager = new PtyManager(); let reservation: PtyGenerationReservation | null = null; const reserve = manager.reserveGeneration.bind(manager)
  manager.reserveGeneration = (...args) => { reservation = reserve(...args); return reservation }
  const matches = (binding: { agentId: string; panelInstanceId: number; spawnAttemptId: string }) => !!reservation && reservation.agentId === binding.agentId && reservation.instanceId === binding.panelInstanceId && reservation.spawnAttemptId === binding.spawnAttemptId
  const leases = new DutyChannelLeases(binding => matches(binding) && !!reservation && manager.isGenerationLive(reservation), () => {}, { capacity: 1, canPrepare: binding => matches(binding) && !!reservation && manager.isGenerationPending(reservation) })
  const input = { config, launch: launch(), manager, leases, args: ['--model', 'fixture'], mcpConfig: normal(), adapterPath: adapter }
  return { manager, leases, input }
}
describe('native launch preparation', () => {
  test('requires owner opt-in, exact Claude project orchestrator and server-origin credential metadata', async () => {
    const f = setup(); try {
      const cases = [
        { ...f.input, config: { ...config, dutyNativeChannel: undefined } },
        { ...f.input, launch: { ...launch(), agentKey: 'codex' } }, { ...f.input, launch: { ...launch(), role: 'worker' } },
        { ...f.input, launch: { ...launch(), projectId: undefined } }, { ...f.input, launch: { ...launch(), sessionId: undefined } },
        { ...f.input, launch: { ...launch(), panelCredential: undefined } }, { ...f.input, launch: { ...launch(), panelCredential: 'machine-token' } },
        { ...f.input, launch: { ...launch(), panelCredential: credential('owner', 'other') } }, { ...f.input, launch: { ...launch(), panelCredential: 'jpc1.bad.bad' } },
      ]
      for (const input of cases) expect(await prepareDutyNativeLaunch(input)).toBeNull()
    } finally { f.leases.close() }
  })
  test('denies final debug/headless argv and project env, not permission posture', async () => {
    const f = setup(); try {
      for (const args of [['-p'], ['--print=json'], ['--debug'], ['-dfoo'], ['--debug-file=x'], ['--sdk-url', 'x'], ['--mcp-config', 'evil']]) expect(await prepareDutyNativeLaunch({ ...f.input, args })).toBeNull()
      expect(await prepareDutyNativeLaunch({ ...f.input, projectEnv: { DEBUG_SDK: '1' } })).toBeNull()
      const prepared = await prepareDutyNativeLaunch({ ...f.input, args: ['--dangerously-skip-permissions'] }); expect(prepared).not.toBeNull(); expect(prepared!.args[0]).toBe('--dangerously-skip-permissions'); expect(prepared!.abort()).toBe(true)
    } finally { f.leases.close() }
  })
  test('uses actual reservation, private full config, reserved server name and safe retirement', async () => {
    const f = setup(); try {
      const prepared = await prepareDutyNativeLaunch(f.input); expect(prepared).not.toBeNull(); const p = prepared!
      expect(f.manager.isGenerationPending(p.reservation)).toBe(true); expect(f.manager.isGenerationLive(p.reservation)).toBe(false); expect(p.binding.panelInstanceId).toBe(p.reservation.instanceId); expect(p.binding.ownerId).toBe('owner'); expect(p.binding.sessionId).toBe(session)
      const content = readFileSync(p.configPath, 'utf8'); const parsed = JSON.parse(content); expect(lstatSync(p.configPath).mode & 0o777).toBe(0o600); expect(lstatSync(path.dirname(p.configPath)).mode & 0o777).toBe(0o700)
      expect(parsed.mcpServers.bridge).toEqual(normal().mcpServers.bridge); expect(parsed.mcpServers.extra).toEqual(normal().mcpServers.extra); expect(parsed.mcpServers.jerico_duty.command).toBe(process.execPath); expect(parsed.mcpServers.jerico_duty.args).toEqual([adapter]); expect(content).not.toContain('nonce'); expect(p.args).not.toContain(parsed.mcpServers.jerico_duty.env.JERICO_DUTY_CREDENTIAL)
      const env = parsed.mcpServers.jerico_duty.env
      const attach = () => ({ v: 1, type: 'attach', credential: env.JERICO_DUTY_CREDENTIAL, agentId: 'agent', panelInstanceId: p.reservation.instanceId, spawnAttemptId: a })
      const early = connect(env.JERICO_DUTY_SOCKET); early.on('error', () => {}); await new Promise<void>(r => early.once('connect', r)); early.write(JSON.stringify(attach()) + '\n'); await new Promise<void>(r => early.once('close', r)); expect(f.manager.isGenerationLive(p.reservation)).toBe(false)
      expect(p.verifyExecution(p.args, {})).toBe(true); expect(p.verifyExecution([...p.args, '--debug'], {})).toBe(false); expect(p.verifyExecution(p.args, { DEBUG_SDK: '1' })).toBe(false); expect(p.verifyExecution(p.args.slice(0, -1), {})).toBe(false); expect(p.commit()).toBe(false); expect(f.manager.spawn('agent', 'claude', '/fake/claude', [], 80, 24, () => {}, () => {}, undefined, a, p.reservation)).toBe(true); expect(p.commit()).toBe(true)
      const active = connect(env.JERICO_DUTY_SOCKET); active.on('error', () => {}); await new Promise<void>(r => active.once('connect', r)); const response = new Promise<string>(r => active.once('data', c => r(c.toString()))); active.write(JSON.stringify(attach()) + '\n'); expect(JSON.parse(await response).type).toBe('attached')
      const replay = connect(env.JERICO_DUTY_SOCKET); replay.on('error', () => {}); await new Promise<void>(r => replay.once('connect', r)); replay.write(JSON.stringify(attach()) + '\n'); await new Promise<void>(r => replay.once('close', r)); expect(active.destroyed).toBe(false)
      expect(p.abort()).toBe(false); expect(p.retire()).toBe(false); expect(existsSync(p.configPath)).toBe(true)
      f.manager.kill('agent', true); expect(p.retire()).toBe(true); expect(existsSync(p.configPath)).toBe(false)
    } finally { f.leases.close() }
  })
  test('preserves stdio bridge and refuses a non-owned adapter or a debug override', async () => {
    const f = setup(); try { const bridge = { command: '/fixture/bridge', args: [], env: { BRIDGE_SERVER_URL: 'http://fixture' } }
      expect(await prepareDutyNativeLaunch({ ...f.input, projectEnv: { JERICO_DUTY_AGENT_ID: 'foreign' } })).toBeNull()
      const p = await prepareDutyNativeLaunch({ ...f.input, mcpConfig: { mcpServers: { bridge } } }); expect(p).not.toBeNull()
      const parsed = JSON.parse(readFileSync(p!.configPath, 'utf8')); expect(parsed.mcpServers.bridge).toEqual(bridge); expect(parsed.mcpServers.jerico_duty.env.JERICO_DUTY_AGENT_ID).toBe('agent'); expect(p!.abort()).toBe(true)
      const link = path.join(home, 'link'); writeFileSync(link, ''); const fake = path.join(home, 'other.cjs'); writeFileSync(fake, '')
      expect(await prepareDutyNativeLaunch({ ...f.input, adapterPath: fake })).toBeNull(); expect(await prepareDutyNativeLaunch({ ...f.input, agentEnv: { NODE_OPTIONS: '--inspect' } })).toBeNull()
    } finally { f.leases.close() }
  })
  test('a competing live generation wins while socket preparation is suspended', async () => {
    const f = setup(); let ready!: () => void; let release!: () => void; const entered = new Promise<void>(r => { ready = r }); const gate = new Promise<void>(r => { release = r }); const create = f.leases.create.bind(f.leases)
    f.leases.create = async binding => { const lease = await create(binding); ready(); await gate; return lease }
    try { const task = prepareDutyNativeLaunch(f.input); await entered; const replacement = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' as SpawnAttemptId
      expect(f.manager.spawn('agent', 'claude', '/fake/claude', [], 80, 24, () => {}, () => {}, undefined, replacement)).toBe(true); const current = f.manager.getPanelInstanceId('agent'); release(); expect(await task).toBeNull(); expect(f.manager.getPanelInstanceId('agent')).toBe(current); expect(f.manager.getSpawnAttemptId('agent')).toBe(replacement)
    } finally { f.manager.kill('agent', true); f.leases.close() }
  })
  test('snapshots args and fails closed if project diagnostics change during async preparation', async () => {
    const f = setup(); let ready!: () => void; let release!: () => void; const entered = new Promise<void>(r => { ready = r }); const gate = new Promise<void>(r => { release = r }); const create = f.leases.create.bind(f.leases)
    f.leases.create = async binding => { const lease = await create(binding); ready(); await gate; return lease }
    const args = ['--model', 'fixture']; const projectEnv: Record<string, string> = {}
    try { const task = prepareDutyNativeLaunch({ ...f.input, args, projectEnv }); await entered; args.push('--debug'); projectEnv['DEBUG_SDK'] = '1'; release(); expect(await task).toBeNull(); expect(f.manager.getScheduledCleanupRoster()).toEqual([]) } finally { f.leases.close() }
  })
  test('cancellation before the listening callback invalidates create and reclaims capacity', async () => {
    const f = setup(); try { const task = prepareDutyNativeLaunch(f.input); expect(f.manager.cancelSpawnAttempt('agent', a)).toBe('prevented'); expect(await task).toBeNull(); expect(f.manager.getScheduledCleanupRoster()).toEqual([])
      const nextAttempt = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' as SpawnAttemptId; const next = f.manager.reserveGeneration('next', nextAttempt)!
      const binding = { ownerId: 'owner', workspaceId: 'workspace', projectId: 'project', agentId: 'next', panelInstanceId: next.instanceId, spawnAttemptId: nextAttempt, sessionId: session, adapterGeneration: 'next' }
      expect(await f.leases.create(binding)).toBeTruthy(); f.manager.releaseGeneration(next); f.leases.retire(binding)
    } finally { f.leases.close() }
  })
  test('cancellation during actual lease creation releases the reservation and config', async () => {
    const f = setup(); let ready!: () => void; let release!: () => void; let oldPath = ''; const entered = new Promise<void>(r => { ready = r }); const gate = new Promise<void>(r => { release = r }); const create = f.leases.create.bind(f.leases)
    f.leases.create = async binding => { const lease = await create(binding); oldPath = lease.socketPath; ready(); await gate; return lease }
    try { const task = prepareDutyNativeLaunch(f.input); await entered; f.manager.cancelSpawnAttempt('agent', a); release(); expect(await task).toBeNull(); expect(f.manager.getScheduledCleanupRoster()).toEqual([])
      const newAttempt = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' as SpawnAttemptId; const next = f.manager.reserveGeneration('next', newAttempt)!
      const newBinding = { ownerId: 'owner', workspaceId: 'workspace', projectId: 'project', agentId: 'next', panelInstanceId: next.instanceId, spawnAttemptId: newAttempt, sessionId: 'session', adapterGeneration: 'next' }
      expect(await create(newBinding)).toBeTruthy(); f.manager.releaseGeneration(next); f.leases.retire(newBinding)
      for (let i = 0; i < 100 && existsSync(oldPath); i++) await new Promise(r => setTimeout(r, 5)); expect(existsSync(oldPath)).toBe(false)
    } finally { f.leases.close() }
  })
})
