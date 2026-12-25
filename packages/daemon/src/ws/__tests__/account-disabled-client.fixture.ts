import { mock } from 'bun:test'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { existsSync } from 'node:fs'

const scenario = process.argv[2]!
const sockets: FakeWebSocket[] = []
const retryDelays: number[] = []
const nativeTimeout = globalThis.setTimeout
globalThis.setTimeout = ((fn: (...args: any[]) => void, ms?: number, ...args: any[]) => {
  if (ms && ms >= 300_000) retryDelays.push(ms)
  return nativeTimeout(fn, ms, ...args)
}) as typeof setTimeout
class FakeWebSocket extends EventEmitter {
  static OPEN = 1
  static CLOSED = 3
  readyState = 0
  bufferedAmount = 0
  constructor(_url: string, _options: unknown) { super(); sockets.push(this) }
  send() {}
  ping() {}
  terminate() { if (this.readyState === 3) return; this.readyState = 3; this.emit('close', 1006, Buffer.alloc(0)) }
}
const config = { ...require('../../config.js') }
mock.module('../../config.js', () => ({ ...config, loadConfig: () => ({ server: 'ws://127.0.0.1:12345/ws/daemon', token: 'fixture-token' }), endpointDialRefusal: () => null }))
const quota = { ...require('../../pty/claude-quota.js') }
mock.module('../../pty/claude-quota.js', () => ({ ...quota, startClaudeQuotaWatcher: () => () => {} }))
mock.module('../../events/duty-native-ws.js', () => ({ DutyNativeWsRouter: class { disconnect() {} } }))
mock.module('../../events/duty-input-ws.js', () => ({ DutyInputWsRouter: class { disconnect() {} } }))
mock.module('../../hooks/duty-rewake-ws.js', () => ({ DutyRewakeWsRouter: class { disconnect() {} } }))
mock.module('../../git/duty-smoke-executor-digest.js', () => ({ shippedSmokeExecutorDigest: () => null }))
mock.module('../../codegraph/adoption-forwarder.js', () => ({ startCodegraphAdoptionForwarder: () => () => {} }))
mock.module('../../codegraph/status-watcher.js', () => ({ startCodegraphStatusWatcher: () => () => {} }))
process.env['BRIDGE_CONTROL_CHANNEL'] = scenario.startsWith('control') ? '1' : ''
let kills = 0
let resumes = 0
const manager = new Proxy({}, { get(_target, key) {
  if (key === 'killAll') return () => { kills++ }
  if (key === 'resume') return () => { resumes++ }
  if (key === 'getLivePanels') return () => []
  return () => undefined
} })
const { startDaemonConnection, forceReconnect } = await import('../client.js')
startDaemonConnection(manager as never, FakeWebSocket as never)
const main = sockets[0]!
let target = main
if (scenario.startsWith('control')) {
  main.readyState = 1
  main.emit('open')
  target = sockets[1]!
}
if (scenario.endsWith('403')) {
  const reply = Object.assign(Readable.from(['{"error":"account_disabled"}']), { statusCode: 403 })
  target.emit('unexpected-response', {}, reply)
} else {
  target.readyState = 3
  target.emit('close', 4003, Buffer.from('account_disabled'))
}
await new Promise(resolve => nativeTimeout(resolve, 40))
const authFlag = `${process.env.HOME}/.bridge/auth-failed`
console.log(`TEST_RESULT ${JSON.stringify({ kills, resumes, retryDelays, forced: forceReconnect(), sockets: sockets.length, authFlag: existsSync(authFlag) })}`)
process.exit(0)
