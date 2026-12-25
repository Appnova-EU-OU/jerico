// The real message handler and PTY manager of the daemon. The terminal is a
// fake, the supervisor is played over the real control socket, and the server
// sockets are fakes that can close. No process is started.
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import * as nodePty from 'node-pty'
import { dirname, join } from 'node:path'
import { PiControlDecoder, PiControlEncoder, type PiControlBody, type PiProfile } from '@jerico/shared'
import { INVALID_PI_SPAWNS, PI_FIXTURE, PI_INPUT_FRAMES, PI_VERDICT_FRAMES, piRosterEntry, piSpawnFrame } from '../../../shared/src/__tests__/pi-governed-contract.js'
import type { PiGovernedInstall } from '../pty/pi-governed-launch.js'

class FakePty extends EventEmitter {
  readonly writes: string[] = []
  constructor(readonly pid: number, readonly env: Record<string, string>) { super() }
  write(data: string) { this.writes.push(data) }
  resize() {} destroy() {} kill() {} pause() {} resume() {}
  onData(handler: (data: string) => void) { this.on('data', handler) }
  onExit(handler: (event: { exitCode: number; signal?: number }) => void) { this.on('exit', handler) }
}
const terminals: FakePty[] = []
const fakeSpawn = spyOn(nodePty, 'spawn').mockImplementation(((_binary: string, _args: string[], options: { env: Record<string, string> }) => {
  const terminal = new FakePty(2_000_000_000 + terminals.length, options.env)
  terminals.push(terminal)
  return terminal
}) as never)
afterAll(() => { fakeSpawn.mockRestore() })

const { PtyManager } = await import('../pty/manager.js')
const { SimulatorManager } = await import('../simulator/manager.js')
const { __test_applySpawnCancel, __test_handleMessage, __test_setCachedAgents, buildReadyCapabilities } = await import('../ws/client.js')
const { terminalOutbox } = await import('../ws/terminal-outbox.js')
const { piGovernedTools } = await import('../pty/pi-governed-paths.js')
const { getConfigPath } = await import('../profile.js')
const { __test_clearPendingRulesContextEvents } = await import('../hooks/session-start-rules.js')

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const until = async (what: string, check: () => unknown) => {
  for (let i = 0; !check(); i++) { if (i > 1000) throw new Error(`timeout: ${what}`); await Bun.sleep(5) }
}
const assets = ['pi-governed-supervisor.cjs', 'pi-governed-session.cjs', 'pi-governed-files.cjs', 'bridge-mcp.cjs']

class ServerSocket {
  readyState = 1
  readonly frames: Array<Record<string, any>> = []
  send(wire: string) { this.frames.push(JSON.parse(wire)) }
  of(type: string) { return this.frames.filter(frame => frame.type === type) }
}

class Supervisor {
  readonly frames: Array<Record<string, any>> = []
  private readonly encoder = new PiControlEncoder('supervisorToDaemon')
  readonly socket: Socket
  constructor(env: Record<string, string>) {
    const decoder = new PiControlDecoder('daemonToSupervisor')
    this.socket = connect(env.JERICO_PI_CONTROL!)
    this.socket.on('data', chunk => { this.frames.push(...decoder.push(chunk).frames) })
    this.socket.on('error', () => {})
    this.send({ t: 'hello', secret: env.JERICO_PI_CONTROL_SECRET!, pid: 1 })
  }
  send(body: PiControlBody<'supervisorToDaemon'>) { this.socket.write(this.encoder.encode(body)) }
  of(t: string) { return this.frames.filter(frame => frame.t === t) }
  async ready() {
    await until('start', () => this.of('start').length)
    const start = this.of('start')[0]!
    this.send({ t: 'ready', provider: start.provider, modelId: start.modelId, effort: start.effort ?? null, promptSha256: sha256(start.systemPrompt),
      rulesTextDigest: sha256(start.rulesText), tools: piGovernedTools(start.profile) })
  }
}

let root: string
let install: PiGovernedInstall
let manager: InstanceType<typeof PtyManager>
let ws: ServerSocket
const supervisors: Supervisor[] = []
const saved = { home: process.env.HOME, kill: process.kill }
const config = { server: 'ws://127.0.0.1:1/ws/daemon', token: 'fixture-daemon-token', name: 'fixture', piGoverned: true }
let simulator: InstanceType<typeof SimulatorManager>

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'jerico-pi-client-')))
  process.env.HOME = join(root, 'home')
  process.kill = (() => true) as typeof process.kill
  mkdirSync(dirname(getConfigPath()), { recursive: true, mode: 0o700 })
  mkdirSync(join(root, 'project'))
  mkdirSync(join(root, 'pi/dist/bundle/chunks'), { recursive: true })
  writeFileSync(join(root, 'pi/package.json'), 'x')
  for (const name of assets) writeFileSync(join(root, name), name)
  const release = createHash('sha256').update('package.json\0').update(createHash('sha256').update('x').digest()).digest('hex')
  install = {
    entry: join(root, 'bridge-mcp.cjs'), packaged: false, hashes: Object.fromEntries(assets.map(name => [name, sha256(name)])) as never, releases: { '1.7.0': release },
    detect: async () => ({ version: '1.7.0', entry: join(root, 'pi/dist/bundle/cli.js'), node: '/fixture/node', env: { PATH: '/usr/bin' } }),
    pin: async () => undefined,
  }
  __test_setCachedAgents([{ key: 'pi', binaryPath: '/fixture/pi', displayName: 'Pi', authStatus: 'unknown', version: '1.7.0' }])
  terminals.length = 0
  terminalOutbox.clear()
  __test_clearPendingRulesContextEvents()
  manager = new PtyManager()
  simulator = new SimulatorManager(PI_FIXTURE.daemonId)
  ws = new ServerSocket()
  manager.setCurrentWs(ws as never)
})
afterEach(() => {
  for (const agentId of manager.getLiveAgentIds()) manager.kill(agentId, true)
  for (const supervisor of supervisors.splice(0)) supervisor.socket.destroy()
  __test_setCachedAgents([])
  terminalOutbox.clear()
  process.kill = saved.kill
  if (saved.home === undefined) delete process.env.HOME
  else process.env.HOME = saved.home
  rmSync(root, { recursive: true, force: true })
})

const handle = (message: object, hooks: object = {}, socket = ws) =>
  __test_handleMessage(message as never, socket as never, manager, config, simulator, { peerPiGoverned: true, peerPiGovernedInput: true, piGovernedInstall: install, ...hooks })
const frame = (profile: PiProfile, change: object = {}) => ({ ...piSpawnFrame(profile), daemonLocalPath: join(root, 'project'), ...change })
async function spawn(profile: PiProfile = 'developer') {
  await handle(frame(profile))
  if (terminals.length !== 1) throw new Error(`no process: ${JSON.stringify(ws.frames)}`)
  const supervisor = new Supervisor(terminals[0]!.env)
  supervisors.push(supervisor)
  await supervisor.ready()
  await until('ready', () => manager.getPiControl(PI_FIXTURE.agentId)?.ready)
  return { supervisor, instance: manager.getPanelInstanceId(PI_FIXTURE.agentId)! }
}
const input = (kind: keyof typeof PI_INPUT_FRAMES, instance: number, change: object = {}) => ({ ...PI_INPUT_FRAMES[kind], ...('panelInstanceId' in PI_INPUT_FRAMES[kind] ? { panelInstanceId: instance } : {}), ...change })
const verdicts = (socket = ws) => socket.of('orch_submit_state')
const roster = () => manager.getLivePanels().find(panel => panel.agentId === PI_FIXTURE.agentId)!

test('announces each capability only for its own reason', () => {
  const duties = { version: 1, providers: {} } as const
  const governed = buildReadyCapabilities(duties, { platform: 'darwin', piGoverned: true, piEffort: true })
  expect(governed).toMatchObject({ piWorkerV1: true, piProjectOrchestratorV1: true, piLaunchModelsV1: true, piLaunchEffortV1: true })
  expect(governed.piManualV1).toBeUndefined()
  const manual = buildReadyCapabilities(duties, { platform: 'darwin', piManual: true, piEffort: true })
  expect(manual).toMatchObject({ piManualV1: true, piLaunchModelsV1: true })
  expect(manual.piWorkerV1).toBeUndefined()
  expect(buildReadyCapabilities(duties, {}).piLaunchModelsV1).toBeUndefined()
})

test('launch: the panel is governed, configured and checking, then ready with a rules event', async () => {
  const { supervisor } = await spawn('reviewer')
  expect(manager.getPiMode(PI_FIXTURE.agentId)).toBe('governed')
  expect(ws.of('agent_spawned')[0]).toMatchObject({ spawnAttemptId: PI_FIXTURE.spawnAttemptId, role: 'reviewer', model: PI_FIXTURE.model })
  expect(ws.of('mcp_status')[0]).toMatchObject({ mcpConfigured: true })
  expect(ws.of('panel_startup_gate_state').map(item => [item.state.phase, item.state.gate]).filter((item, index, all) => item[0] !== all[index - 1]?.[0]))
    .toEqual([['checking', 'unknown_startup'], ['ready', 'unknown_startup']])
  expect(ws.of('panel_state').map(item => item.state)).toEqual(['working', 'idle'])
  expect(ws.of('rules_context_event')).toEqual([{
    type: 'rules_context_event', agentId: PI_FIXTURE.agentId, panelInstanceId: 1, source: 'startup', delivered: true, evidence: 'control', hookObserved: false,
    digest: 'a'.repeat(64), textDigest: sha256(PI_FIXTURE.rulesText), eventId: expect.any(String),
  }])
  expect(supervisor.of('start')[0]).toMatchObject({ profile: 'reviewer', provider: 'openai', modelId: 'gpt-fixture', effort: 'high' })
  // The credential stays in the environment of the supervisor. The daemon keeps no copy for later readers.
  expect(manager.getPanelSpawnEnvironment(PI_FIXTURE.agentId)).toEqual({})
  expect(JSON.stringify(ws.frames)).not.toContain(frame('reviewer').panelCredential)
})

test('terminal output names the attempt of its panel, also when it is sent in one piece or at the exit', async () => {
  const before = process.env.BRIDGE_OUTPUT_COALESCE_MS
  try {
    for (const coalesce of ['0', '20']) {
      process.env.BRIDGE_OUTPUT_COALESCE_MS = coalesce
      ws.frames.length = 0
      terminals.length = 0
      await spawn('reviewer')
      terminals[0]!.emit('data', 'first ')
      terminals[0]!.emit('data', 'second')
      if (coalesce !== '0') terminals[0]!.emit('exit', { exitCode: 0 })
      const output = ws.of('output')
      expect(Buffer.concat(output.map(item => Buffer.from(item.data, 'base64'))).toString()).toBe('first second')
      expect(output.map(item => item.spawnAttemptId)).toEqual(output.map(() => PI_FIXTURE.spawnAttemptId))
      if (coalesce === '0') manager.kill(PI_FIXTURE.agentId, true)
    }
  } finally {
    if (before === undefined) delete process.env.BRIDGE_OUTPUT_COALESCE_MS
    else process.env.BRIDGE_OUTPUT_COALESCE_MS = before
  }
})

test('every invalid frame of the contract is refused before anything starts', async () => {
  for (const { name, change, refusal } of INVALID_PI_SPAWNS) {
    if ('type' in change || 'spawnAttemptId' in change || ('piGovernedV1' in change && change.piGovernedV1 === undefined)) continue
    ws.frames.length = 0
    await handle(frame('reviewer', change))
    expect([name, ws.frames.map(item => [item.type, item.code, item.message])]).toEqual([name, [['error', 'SPAWN_FAILED', refusal]]])
  }
  await handle(frame('reviewer'), { peerPiGoverned: false })
  expect(ws.frames.at(-1)).toMatchObject({ code: 'SPAWN_FAILED', message: 'pi_governed_unavailable' })
  expect(terminals).toEqual([])
})

test('a closed socket or a cancelled attempt starts no process', async () => {
  const closing = { ...install, pin: async () => { ws.readyState = 3; return undefined } }
  await handle(frame('reviewer'), { piGovernedInstall: closing })
  ws.readyState = 1
  // Also in the last wait before the process.
  await handle(frame('reviewer'), { beforeManagerSpawn: async () => { ws.readyState = 3 } })
  ws.readyState = 1
  expect(terminals).toEqual([])
  expect(manager.getLivePanels()).toEqual([])
  await handle(frame('reviewer'), { piGovernedInstall: { ...install, pin: async () => {
    __test_applySpawnCancel({ type: 'spawn_cancel', agentId: PI_FIXTURE.agentId, daemonId: PI_FIXTURE.daemonId, spawnAttemptId: PI_FIXTURE.spawnAttemptId } as never, ws as never, manager, simulator)
    return undefined
  } } })
  expect(terminals).toEqual([])
})

test('the id is stored before the handler can wait, and a brief is submitted once', async () => {
  const { supervisor, instance } = await spawn()
  const brief = input('brief', instance)
  // Not awaited: the entry has to exist in the same step.
  const first = handle(brief)
  expect(roster().piGovernedV1!.deliveries).toEqual([{ dispatchId: PI_FIXTURE.dispatchId, state: 'pending' }])
  const second = handle(brief)
  await Promise.all([first, second])
  await until('submit', () => supervisor.of('submit').length)
  expect(supervisor.of('submit')[0]).toMatchObject({ kind: 'brief', text: 'First line\nSecond line: é', dispatchId: PI_FIXTURE.dispatchId })
  expect(verdicts()).toEqual([])
  supervisor.send({ t: 'accepted', dispatchId: PI_FIXTURE.dispatchId })
  await until('verdict', () => verdicts().length)
  expect(verdicts()).toEqual([PI_VERDICT_FRAMES.accepted])
  await handle(brief)
  await handle({ ...brief, data: Buffer.from('other text').toString('base64') })
  expect(verdicts()).toEqual([PI_VERDICT_FRAMES.accepted, PI_VERDICT_FRAMES.accepted, PI_VERDICT_FRAMES.accepted])
  expect(supervisor.of('submit')).toHaveLength(1)
  // Nothing of it was typed into the terminal.
  expect(terminals[0]!.writes).toEqual([])
})

test('a refusal is repeated, and unusable frames get their reason', async () => {
  const { supervisor, instance } = await spawn()
  await handle(input('message', instance))
  supervisor.send({ t: 'refused', dispatchId: PI_FIXTURE.dispatchId, reason: 'pi_queue_full' })
  await until('verdict', () => verdicts().length)
  await handle(input('message', instance))
  expect(verdicts()).toEqual([PI_VERDICT_FRAMES.refused, PI_VERDICT_FRAMES.refused])
  const reasons: string[] = []
  const other = (n: number) => `99999999-9999-4999-8999-99999999999${n}`
  for (const change of [
    { dispatchId: other(1), panelInstanceId: instance + 1 }, { dispatchId: other(2), panelInstanceId: undefined }, { dispatchId: other(3), kind: 'steer' },
    { dispatchId: 'not-a-uuid' }, { dispatchId: other(4), data: '' }, { dispatchId: other(5), data: Buffer.alloc(262_145, 'x').toString('base64') },
  ]) { await handle(input('brief', instance, change)); reasons.push(verdicts().at(-1)!.delivery.reason) }
  expect(reasons).toEqual(['pi_stale_instance', 'pi_dispatch_invalid', 'pi_dispatch_invalid', 'pi_dispatch_invalid', 'pi_dispatch_invalid', 'pi_text_too_large'])
  // A repeated stale frame is answered too.
  const before = verdicts().length
  await handle(input('brief', instance, { dispatchId: other(1), panelInstanceId: instance + 1 }))
  expect(verdicts()).toHaveLength(before + 1)
})

test('composer text goes through the channel, typed keys through the terminal', async () => {
  const { supervisor, instance } = await spawn()
  await handle(input('composer', instance))
  await handle(input('typed', instance))
  await until('submit', () => supervisor.of('submit').length)
  expect(supervisor.of('submit')).toHaveLength(1)
  expect(supervisor.of('submit')[0]).toMatchObject({ kind: 'user', text: 'One\nTwo' })
  expect(terminals[0]!.writes).toEqual(['k'])
})

test('the process survives a closed socket, and outbox and roster report the same state', async () => {
  const { supervisor, instance } = await spawn()
  await handle(input('brief', instance))
  await until('submit', () => supervisor.of('submit').length)
  ws.readyState = 3
  supervisor.send({ t: 'accepted', dispatchId: PI_FIXTURE.dispatchId })
  supervisor.send({ t: 'turn', state: 'started', dispatchId: PI_FIXTURE.dispatchId })
  await until('accepted', () => roster().piGovernedV1!.deliveries[0]!.state === 'accepted')
  expect(verdicts()).toEqual([])
  expect(manager.getPiControl(PI_FIXTURE.agentId)!.ready).toBe(true)
  expect(supervisor.of('stop')).toEqual([])

  const next = new ServerSocket()
  manager.setCurrentWs(next as never)
  const { startupGate: _gate, startupGatePanelInstanceId: _instance, ...expected } = piRosterEntry('developer')
  expect(roster()).toMatchObject({ ...expected, panelInstanceId: instance, piGovernedV1: { v: 1, profile: 'developer', truncated: false, deliveries: [{ dispatchId: PI_FIXTURE.dispatchId, state: 'accepted' }] } })
  expect(roster().spawnAttemptId).toBe(PI_FIXTURE.spawnAttemptId)
  terminalOutbox.replay(next as never)
  expect(verdicts(next)).toEqual([PI_VERDICT_FRAMES.accepted])
  // The server repeats its frame on the new connection: an answer, no second submit.
  await handle(input('brief', instance), {}, next)
  expect(verdicts(next)).toEqual([PI_VERDICT_FRAMES.accepted, PI_VERDICT_FRAMES.accepted])
  expect(supervisor.of('submit')).toHaveLength(1)
})

test('a connection without governed Pi passes no automation, and the user can still type', async () => {
  const { supervisor, instance } = await spawn()
  const old = { peerPiGoverned: false, peerPiGovernedInput: false }
  for (const kind of ['brief', 'message', 'notice', 'composer'] as const) await handle(input(kind, instance), old)
  await handle(input('typed', instance), old)
  await Bun.sleep(30)
  expect(supervisor.of('submit')).toEqual([])
  expect(roster().piGovernedV1!.deliveries).toEqual([])
  expect(terminals[0]!.writes).toEqual(['k'])
})

test('a running panel takes briefs and notices although the launch check of this connection failed', async () => {
  const { supervisor, instance } = await spawn()
  const failedCheck = { peerPiGoverned: false, peerPiGovernedInput: true }
  await handle(input('brief', instance), failedCheck)
  await until('brief', () => supervisor.of('submit').some(item => item.kind === 'brief'))
  const brief = supervisor.of('submit')[0]!
  supervisor.send({ t: 'accepted', dispatchId: brief.dispatchId })
  supervisor.send({ t: 'turn', state: 'started', dispatchId: brief.dispatchId })
  supervisor.send({ t: 'turn', state: 'ended', dispatchId: brief.dispatchId })
  await until('idle', () => !manager.getPiControl(PI_FIXTURE.agentId)!.busy)
  await handle(input('notice', instance, { watchId: 'late', kind: 'completion' }), failedCheck)
  await until('notice', () => supervisor.of('submit').some(item => item.kind === 'notice'))
  // A launch still needs the complete check.
  await handle(frame('reviewer', { agentId: 'another-panel' }), failedCheck)
  expect(terminals).toHaveLength(1)
  expect(JSON.stringify(ws.frames)).toContain('pi_governed_unavailable')
})

test('idle and working follow the turns, also through silence, output and the seal reminder', async () => {
  const { supervisor, instance } = await spawn()
  const states = () => ws.of('panel_state').map(item => item.state)
  terminals[0]!.emit('data', 'output without a turn')
  expect(states()).toEqual(['working', 'idle'])
  await handle(input('brief', instance))
  supervisor.send({ t: 'accepted', dispatchId: PI_FIXTURE.dispatchId })
  supervisor.send({ t: 'turn', state: 'started', dispatchId: PI_FIXTURE.dispatchId })
  await until('working', () => states().length === 3)
  // A silent tool call of more than the usual three seconds is not idle.
  await Bun.sleep(3300)
  expect(states()).toEqual(['working', 'idle', 'working'])
  supervisor.send({ t: 'turn', state: 'ended', dispatchId: PI_FIXTURE.dispatchId })
  supervisor.send({ t: 'turn', state: 'started', dispatchId: PI_FIXTURE.dispatchId })
  await Bun.sleep(400)
  expect(states()).toEqual(['working', 'idle', 'working'])
  supervisor.send({ t: 'turn', state: 'ended', dispatchId: PI_FIXTURE.dispatchId })
  await until('idle', () => states().length === 4)
  expect(states().at(-1)).toBe('idle')
  expect(verdicts()).toHaveLength(1)
}, 15_000)

test('a notice waits for the end of the turn, and one that was read is dropped', async () => {
  const { supervisor, instance } = await spawn('orchestrator')
  await handle(input('message', instance))
  supervisor.send({ t: 'accepted', dispatchId: PI_FIXTURE.dispatchId })
  supervisor.send({ t: 'turn', state: 'started', dispatchId: PI_FIXTURE.dispatchId })
  await until('working', () => manager.getPiControl(PI_FIXTURE.agentId)!.busy && ws.of('panel_state').length === 3)
  await handle(input('notice', instance, { watchId: 'read', kind: 'completion' }))
  await handle(input('notice', instance, { watchId: 'unread', kind: 'completion', data: Buffer.from('Unread notice').toString('base64') }))
  await handle({ type: 'notice_observed', agentId: PI_FIXTURE.agentId, panelInstanceId: instance, completionId: 'read', ageMs: 0 })
  await Bun.sleep(3500)
  expect(supervisor.of('submit').filter(item => item.kind === 'notice')).toEqual([])
  supervisor.send({ t: 'turn', state: 'ended', dispatchId: PI_FIXTURE.dispatchId })
  await until('notice', () => supervisor.of('submit').some(item => item.kind === 'notice'))
  const notices = supervisor.of('submit').filter(item => item.kind === 'notice')
  expect(notices.map(item => item.text)).toEqual(['Unread notice'])
  supervisor.send({ t: 'accepted', dispatchId: notices[0]!.dispatchId })
  await Bun.sleep(50)
  expect(verdicts()).toHaveLength(1)
  expect(roster().piGovernedV1!.deliveries).toHaveLength(1)
  expect(terminals[0]!.writes).toEqual([])
}, 20_000)

test('rules go to the adapter for every set, and its answer is the proof', async () => {
  const { supervisor } = await spawn()
  const rules = frame('developer').rules
  await handle({ type: 'rules_injection_set', agentId: PI_FIXTURE.agentId, rules })
  await handle({ type: 'rules_injection_set', agentId: PI_FIXTURE.agentId, rules: null })
  await until('rules', () => supervisor.of('rules').length)
  expect(ws.of('rules_context_event')).toHaveLength(1)
  supervisor.send({ t: 'rules_applied', digest: rules.digest, textDigest: sha256(rules.text) })
  await until('event', () => ws.of('rules_context_event').length === 2)
  expect(ws.of('rules_context_event')[1]).toMatchObject({ source: 'resume', evidence: 'control', delivered: true, digest: rules.digest })
  expect(supervisor.of('rules')).toHaveLength(1)
})

test('completion evidence is prepared for a governed panel of this instance only', async () => {
  const { instance } = await spawn()
  const prepare = { type: 'prepare_completion_evidence', requestId: 'r', completionId: '77777777-7777-4777-8777-777777777777', agentId: PI_FIXTURE.agentId }
  await handle({ ...prepare, panelInstanceId: instance + 1 })
  await handle({ ...prepare, panelInstanceId: instance })
  const [other, own] = ws.of('prepare_completion_evidence_result')
  expect(other!.error).toBe('panel_instance_mismatch')
  expect(own!.error).not.toBe('panel_instance_mismatch')
})

test('role, persona, keys and permission nudges never reach a governed panel', async () => {
  const { supervisor } = await spawn()
  const agentId = PI_FIXTURE.agentId
  await handle({ type: 'role_apply', agentId, role: 'orchestrator' })
  await handle({ type: 'persona_apply', agentId, personaId: 'p', systemPrompt: 'x' })
  await handle({ type: 'permissions_changed', agentId, capabilitiesVersion: 2 })
  await handle({ type: 'send_keys', agentId, requestId: 'k', keys: ['enter'] })
  expect(ws.of('send_keys_result')[0]).toMatchObject({ ok: false, error: 'not_interactive_agent' })
  await Bun.sleep(30)
  expect(terminals[0]!.writes).toEqual([])
  expect(supervisor.of('submit')).toEqual([])
  expect(roster().role).toBe('developer')
})

test('the end of the process settles an open delivery before the exit, and a kill stops the supervisor', async () => {
  const { supervisor, instance } = await spawn()
  await handle(input('brief', instance))
  await handle({ type: 'kill', agentId: PI_FIXTURE.agentId, force: true })
  const order = ws.frames.filter(item => item.type === 'exit' || item.type === 'orch_submit_state')
  expect(order.map(item => item.type)).toEqual(['orch_submit_state', 'exit'])
  expect(order[0]).toEqual(PI_VERDICT_FRAMES.ended)
  await until('stop', () => supervisor.of('stop').length)
})

test('a lost channel ends the panel', async () => {
  const { supervisor } = await spawn()
  supervisor.socket.destroy()
  await until('exit', () => ws.of('exit').length)
  expect(manager.getLiveAgentIds()).toEqual([])
})
