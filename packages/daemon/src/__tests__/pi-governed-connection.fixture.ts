// The real connection code of the daemon with a fake socket, in a process of its
// own. It is no daemon: every way to start a process throws, and the settings,
// the token and the agents are fixtures. The result is one line of JSON.
import { mock } from 'bun:test'
import { EventEmitter } from 'node:events'

const processCalls: string[] = []
const blocked = Object.fromEntries(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'].map(name =>
  [name, () => { processCalls.push(name); throw new Error(`blocked: ${name}`) }]))
mock.module('node:child_process', () => ({ ...blocked, default: blocked }))
mock.module('child_process', () => ({ ...blocked, default: blocked }))
process.kill = (() => { processCalls.push('kill'); throw new Error('blocked: kill') }) as never

const config = { ...require('../config.js') }
mock.module('../config.js', () => ({ ...config, endpointDialRefusal: () => null,
  loadConfig: () => ({ server: 'ws://127.0.0.1:12345/ws/daemon', token: 'fixture-token', name: 'fixture', piGoverned: true }) }))
const quota = { ...require('../pty/claude-quota.js') }
mock.module('../pty/claude-quota.js', () => ({ ...quota, startClaudeQuotaWatcher: () => () => {} }))
class Router { bind() {} replay() {} disconnect() {} register() {} handle() {} }
mock.module('../events/duty-native-ws.js', () => ({ DutyNativeWsRouter: Router }))
mock.module('../events/duty-input-ws.js', () => ({ DutyInputWsRouter: Router }))
mock.module('../hooks/duty-rewake-ws.js', () => ({ DutyRewakeWsRouter: Router }))
mock.module('../git/duty-smoke-executor-digest.js', () => ({ shippedSmokeExecutorDigest: () => null }))
mock.module('../codegraph/adoption-forwarder.js', () => ({ startCodegraphAdoptionForwarder: () => () => {} }))
mock.module('../codegraph/status-watcher.js', () => ({ startCodegraphStatusWatcher: () => () => {} }))
const metrics = { ...require('../metrics.js') }
mock.module('../metrics.js', () => ({ ...metrics, startMetricsRelay: () => () => {} }))
const agents = { ...require('../pty/agents.js') }
const detected: boolean[] = []
mock.module('../pty/agents.js', () => ({ ...agents, detectAgents: async (_paths: unknown, pi: boolean) => {
  detected.push(pi)
  return pi ? [{ key: 'pi', displayName: 'Pi', binaryPath: '/fixture/pi', authStatus: 'unknown', version: '1.7.0' }] : []
} }))
// The conditions have their own test. Here only the peer part is real, and the answer is slow.
let release: () => void = () => {}
const launch = { ...require('../pty/pi-governed-launch.js') }
mock.module('../pty/pi-governed-launch.js', () => ({ ...launch, detectPiGoverned: async (settings: { piGoverned?: boolean }, peer?: Record<string, unknown>) => {
  await new Promise<void>(resolve => { release = resolve })
  return settings.piGoverned === true && peer?.piGovernedV1 === true
} }))

const sockets: FakeWebSocket[] = []
class FakeWebSocket extends EventEmitter {
  static OPEN = 1
  static CLOSED = 3
  readyState = 0
  bufferedAmount = 0
  readonly sent: Array<Record<string, any>> = []
  constructor() { super(); sockets.push(this) }
  send(wire: string) { try { this.sent.push(JSON.parse(wire)) } catch { /* binary frame */ } }
  ping() {} terminate() {} close() {}
}

const { PtyManager } = await import('../pty/manager.js')
const { PI_FIXTURE, PI_INPUT_FRAMES } = await import('../../../shared/src/__tests__/pi-governed-contract.js')
const { startDaemonConnection, __test_setGovernedPiState } = await import('../ws/client.js')

const delivered: string[] = []
const control = { ready: true, busy: false, report: () => ({ v: 1, profile: 'developer', truncated: false, deliveries: [] }), end() {},
  deliver: ({ dispatchId }: { dispatchId: string }) => { delivered.push(dispatchId); return undefined } }
const manager = new PtyManager()
const internals = manager as unknown as { handles: Map<string, object>; panelMetaMap: Map<string, object> }
internals.handles.set(PI_FIXTURE.agentId, { agentId: PI_FIXTURE.agentId, agentKey: 'pi', spawnAttemptId: PI_FIXTURE.spawnAttemptId, instanceId: PI_FIXTURE.panelInstanceId,
  killed: false, process: new EventEmitter(), pi: { mode: 'governed', control } })
internals.panelMetaMap.set(PI_FIXTURE.agentId, { agentId: PI_FIXTURE.agentId, agentKey: 'pi', spawnAttemptId: PI_FIXTURE.spawnAttemptId, role: 'developer' })

const pause = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms))
const sendBrief = (socket: FakeWebSocket) => socket.emit('message', Buffer.from(JSON.stringify(PI_INPUT_FRAMES.brief)))
async function register(socket: FakeWebSocket, capabilities: object) {
  socket.readyState = 1
  socket.emit('open')
  socket.emit('message', Buffer.from(JSON.stringify({ type: 'daemon_registered', capabilities })))
  await pause()
  sendBrief(socket)
  const early = delivered.length
  release()
  await pause()
  const ready = socket.sent.find(frame => frame.type === 'ready')
  const order = socket.sent.map(frame => frame.type).filter(type => ['ready', 'daemon_resync', 'panel_state'].includes(type))
  sendBrief(socket)
  await pause()
  return {
    capabilities: Object.keys(ready?.capabilities ?? {}).filter(key => key.startsWith('pi')).sort(), order,
    roster: socket.sent.find(frame => frame.type === 'daemon_resync')?.panels.map((panel: Record<string, unknown>) => [panel.spawnAttemptId, panel.piGovernedV1]),
    state: socket.sent.find(frame => frame.type === 'panel_state')?.state, early, deliveredNow: delivered.splice(0).length,
  }
}

startDaemonConnection(manager, FakeWebSocket as never)
__test_setGovernedPiState(PI_FIXTURE.agentId, 'idle', manager)
const governed = await register(sockets[0]!, { piGovernedV1: true, piLaunchEffortV1: true, rulesContextAckV1: true })
const detectedGoverned = detected.splice(0)
// A second registration on the same code path with a server that does not know governed Pi.
sockets[0]!.sent.length = 0
const old = await register(sockets[0]!, { piLaunchEffortV1: true })
console.log(`TEST_RESULT ${JSON.stringify({ governed, old, detectedGoverned, detectedOld: detected, processCalls, live: manager.getLiveAgentIds().length })}`)
process.exit(0)
