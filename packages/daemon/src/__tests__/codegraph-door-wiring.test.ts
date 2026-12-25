// The running daemon, not its parts: start.ts must filter /health and must give the
// same token to the codegraph child and to the descriptor. Bundles the daemon source and
// runs it in the foreground under node, as in production (node-pty loses panels under
// bun), with its own home, unused ports, a fake token in a
// file and no Keychain. Its server is a closed port of this machine.
import { build } from 'esbuild'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const daemonDir = path.resolve(import.meta.dir, '../..')
const codegraphDir = path.resolve(daemonDir, '../codegraph')
const PROFILE = `sdv1-${process.pid}-${Date.now()}`
const PANEL = `sched-${randomUUID()}`
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-door-wiring-')))
const descriptorFile = path.join(home, '.bridge', `agent-hook-endpoint-${PROFILE}.json`)
const lockFile = path.join(home, '.bridge', `${PROFILE}.daemon.lock`)

let daemon: ChildProcess
let output = ''
let healthPort = 0
let doorPort = 0

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function until<T>(what: string, check: () => T | Promise<T>, ms = 30_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await Promise.resolve().then(check).catch(() => null)
    if (value) return value
    await sleep(100)
  }
  throw new Error(`timed out: ${what}\n${output.slice(-2000)}`)
}
async function freePort(): Promise<number> {
  const probe = net.createServer()
  await new Promise<void>(resolve => { probe.listen(0, '127.0.0.1', resolve) })
  const { port } = probe.address() as net.AddressInfo
  await new Promise(resolve => probe.close(resolve))
  return port
}
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
const descriptorToken = () => readJson(descriptorFile)['codegraphToken'] as string
async function door(token: string): Promise<number> {
  const response = await fetch(`http://127.0.0.1:${doorPort}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'wiring', version: '1' } } }),
  })
  await response.body?.cancel()
  return response.status
}
async function panel(query: string): Promise<Record<string, unknown> | undefined> {
  const body = await (await fetch(`http://127.0.0.1:${healthPort}/health${query}`)).json() as { panels: Record<string, unknown>[] }
  return body.panels.find(entry => entry['agentId'] === PANEL)
}

beforeAll(async () => {
  // dist of codegraph is not in git, and this test must not use an old one.
  const { bundleIsCurrent } = await import(path.join(codegraphDir, 'scripts/bundle.mjs')) as { bundleIsCurrent: () => Promise<boolean> }
  if (!await bundleIsCurrent()) execFileSync('node', ['scripts/build.mjs'], { cwd: codegraphDir, stdio: 'ignore' })
  const profileDir = path.join(home, '.jerico', 'profiles', PROFILE)
  fs.mkdirSync(profileDir, { recursive: true })
  fs.writeFileSync(path.join(profileDir, 'settings.json'), JSON.stringify({ server: `ws://127.0.0.1:${await freePort()}/ws/daemon`, name: 'wiring', token: 'fake-token-for-the-wiring-test' }), { mode: 0o600 })
  // Beside a link to codegraph, where the daemon of a checkout looks for it.
  const entry = path.join(home, 'packages/daemon/dist/index.js')
  fs.mkdirSync(path.join(home, 'packages'))
  fs.symlinkSync(codegraphDir, path.join(home, 'packages/codegraph'), 'junction')
  await build({
    absWorkingDir: daemonDir, entryPoints: ['src/index.ts'], outfile: entry, bundle: true, platform: 'node', format: 'cjs', target: 'node20', logLevel: 'error',
    external: ['node-pty', './bridge-mcp.cjs', './codegraph.cjs', './store-lock.cjs', 'bun:sqlite', 'better-sqlite3'],
  })
  healthPort = await freePort()
  doorPort = await freePort()
  daemon = spawn('node', [entry, 'start'], {
    cwd: home,
    env: {
      NODE_PATH: path.join(daemonDir, 'node_modules'), PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR ?? os.tmpdir(), SHELL: '/bin/sh',
      BRIDGE_DAEMON: '1', BRIDGE_PROFILE: PROFILE, JERICO_FORBID_REAL_KEYCHAIN: '1', JERICO_HARNESS_FILE_TOKEN_STORE: '1',
      // The usage reader asks macOS for no keychain state in a test.
      NODE_ENV: 'test',
      HEALTH_PORT: String(healthPort), CODEGRAPH_PORT: String(doorPort),
      // The daemon's own harness panel: a shell whose folder is the home folder.
      JERICO_ISOLATED_HARNESS: '1', JERICO_SDV1_DESCENDANT_PROOF: '1',
      JERICO_SDV1_FAKE_SCHED_PANEL: PANEL, JERICO_SDV1_FAKE_SCHED_ATTEMPT: randomUUID(),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  daemon.stdout?.on('data', chunk => { output += String(chunk) })
  daemon.stderr?.on('data', chunk => { output += String(chunk) })
  await until('descriptor', descriptorToken)
}, 60_000)

afterAll(async () => {
  const gone = new Promise(resolve => daemon.once('exit', resolve))
  if (daemon.exitCode === null && daemon.signalCode === null) {
    // The harness panel ignores TERM, so its process group goes first.
    const groups = await fetch(`http://127.0.0.1:${healthPort}/health`).then(r => r.json()).catch(() => null) as { scheduledProcessGroups?: unknown } | null
    for (const match of JSON.stringify(groups?.scheduledProcessGroups ?? '').matchAll(/"pgid":(\d+)/g)) {
      if (Number(match[1]) > 1) { try { process.kill(-Number(match[1]), 'SIGKILL') } catch { /* already gone */ } }
    }
    daemon.kill('SIGTERM')
    const hard = setTimeout(() => daemon.kill('SIGKILL'), 10_000)
    await gone
    clearTimeout(hard)
  }
  fs.rmSync(home, { recursive: true, force: true })
}, 30_000)

test('/health of the daemon names the panel folder only with its control token', async () => {
  if (process.platform === 'win32') return
  const open = await until('harness panel', () => panel(''))
  expect(open).not.toHaveProperty('cwd')
  const full = await panel(`?token=${String(readJson(lockFile)['shutdownToken'])}`)
  expect(full?.['cwd']).toBe(home)
}, 60_000)

test('the codegraph child accepts the token in the descriptor, and a new child gets a new one', async () => {
  const first = descriptorToken()
  expect(first).toMatch(/^[0-9a-f]{64}$/)
  expect(await until('door', () => door(first))).toBe(200)
  expect(await door('0'.repeat(64))).toBe(401)

  const pid = Number(/codegraph connected \(pid=(\d+)\)/.exec(output)?.[1])
  expect(pid).toBeGreaterThan(1)
  process.kill(pid, 'SIGKILL')
  const second = await until('new token', () => descriptorToken() !== first && descriptorToken())
  expect(await until('new door', () => door(second))).toBe(200)
  expect(await door(first)).toBe(401)
  expect(fs.statSync(descriptorFile).mode & 0o077).toBe(0)
}, 60_000)

// A child that answers no ping is replaced. The exit of the old one must not start
// another child: then two run, and the one with the port may have a dead token.
test('a replaced codegraph child gives exactly one new child, and the descriptor has its token', async () => {
  const dir = path.join(home, 'supervisor')
  const starts = path.join(dir, 'starts')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'codegraph.cjs'), `
    const fs = require('node:fs')
    fs.appendFileSync(${JSON.stringify(starts)}, process.env.CODEGRAPH_TOKEN + '\\n')
    const first = fs.readFileSync(${JSON.stringify(starts)}, 'utf8').trim().split('\\n').length === 1
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line)
      const send = result => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
      if (method === 'initialize') send({ protocolVersion: params.protocolVersion, capabilities: {}, serverInfo: { name: 'stub', version: '1' } })
      if (method === 'ping' && !first) send({})
    }).on('close', () => process.exit(0))`)
  fs.writeFileSync(path.join(dir, 'run.ts'), `
    // Only the ping interval and the ping timeout of the supervisor are shorter.
    const real = globalThis.setTimeout
    globalThis.setTimeout = ((fn: () => void, ms?: number) => real(fn, ms === 30_000 ? 20 : ms === 10_000 ? 100 : ms)) as typeof setTimeout
    const { startSupervisor, shutdownSupervisor } = await import(${JSON.stringify(path.join(daemonDir, 'src/codegraph/supervisor.ts'))})
    const { codegraphToken } = await import(${JSON.stringify(path.join(daemonDir, 'src/codegraph/client.ts'))})
    const { writeHookEndpointDescriptor } = await import(${JSON.stringify(path.join(daemonDir, 'src/hooks/endpoint.ts'))})
    await startSupervisor()
    writeHookEndpointDescriptor({ protocol: 'test', protocolVersion: 2, url: 'http://127.0.0.1:1/', profile: null, daemonPid: process.pid, hookToken: 'hook', codegraphToken: codegraphToken(), writtenAt: 1 } as never)
    const { readFileSync } = await import('node:fs')
    const { getCodegraphPid } = await import(${JSON.stringify(path.join(daemonDir, 'src/codegraph/supervisor.ts'))})
    const pid = getCodegraphPid()
    const end = Date.now() + 40_000
    while (Date.now() < end && (readFileSync(${JSON.stringify(starts)}, 'utf8').trim().split('\\n').length < 2 || !getCodegraphPid() || getCodegraphPid() === pid)) await new Promise(resolve => real(resolve, 50))
    // Time for a child that must not come.
    await new Promise(resolve => real(resolve, 2000))
    await shutdownSupervisor()
    process.exit(0)`)
  const profile = `${PROFILE}-9`
  const run = spawn(process.execPath, [path.join(dir, 'run.ts')], { cwd: dir, env: { PATH: process.env.PATH, HOME: home, BRIDGE_PROFILE: profile, CODEGRAPH_PORT: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  run.stdout.on('data', chunk => { log += String(chunk) })
  run.stderr.on('data', chunk => { log += String(chunk) })
  const code = await new Promise(resolve => run.once('exit', resolve))
  expect({ code, log: code === 0 ? '' : log }).toEqual({ code: 0, log: '' })
  const tokens = fs.readFileSync(starts, 'utf8').trim().split('\n')
  expect(log).toContain('health_ping_failure')
  expect(tokens).toHaveLength(2)
  expect(tokens[1]).not.toBe(tokens[0])
  expect(readJson(path.join(home, '.bridge', `agent-hook-endpoint-${profile}.json`))['codegraphToken']).toBe(tokens[1])
}, 60_000)

// Runs the real supervisor with a stub codegraph. Every timer of a second or more is
// 100 times shorter. `body` runs after the first child is up and the descriptor is there.
async function superviseStub(name: string, stub: string, body: string): Promise<{ log: string; starts: string[]; result: Record<string, unknown> }> {
  const dir = path.join(home, name)
  const starts = path.join(dir, 'starts')
  const resultFile = path.join(dir, 'result.json')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'codegraph.cjs'), `
    require('node:fs').appendFileSync(${JSON.stringify(starts)}, process.env.CODEGRAPH_TOKEN + '\\n')
    ${stub}
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line)
      const send = result => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
      if (method === 'initialize') send({ protocolVersion: params.protocolVersion, capabilities: {}, serverInfo: { name: 'stub', version: '1' } })
      if (method === 'ping') send({})
    }).on('close', () => process.exit(0))`)
  fs.writeFileSync(path.join(dir, 'run.ts'), `
    import fs from 'node:fs'
    const real = globalThis.setTimeout
    globalThis.setTimeout = ((fn: () => void, ms = 0) => real(fn, ms >= 1000 ? ms / 100 : ms)) as typeof setTimeout
    const wait = (ms: number) => new Promise(resolve => real(resolve, ms))
    const { startSupervisor, shutdownSupervisor, getCodegraphHealth, getCodegraphPid } = await import(${JSON.stringify(path.join(daemonDir, 'src/codegraph/supervisor.ts'))})
    const { codegraphToken } = await import(${JSON.stringify(path.join(daemonDir, 'src/codegraph/client.ts'))})
    const { writeHookEndpointDescriptor } = await import(${JSON.stringify(path.join(daemonDir, 'src/hooks/endpoint.ts'))})
    const starts = () => fs.readFileSync(${JSON.stringify(starts)}, 'utf8').trim().split('\\n')
    const until = async (check: () => unknown) => { const end = Date.now() + 10_000; while (Date.now() < end && !check()) await wait(20) }
    const bridge = process.env.HOME + '/.bridge'
    // A file in place of the folder: no write works, also not for root.
    const block = () => { fs.renameSync(bridge, bridge + '.away'); fs.writeFileSync(bridge, '') }
    const unblock = () => { fs.unlinkSync(bridge); fs.renameSync(bridge + '.away', bridge) }
    await startSupervisor()
    const result: Record<string, unknown> = {}
    ${body}
    await shutdownSupervisor()
    fs.writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify(result))
    process.exit(0)`)
  const ownHome = path.join(dir, 'home')
  fs.mkdirSync(ownHome)
  const run = spawn(process.execPath, [path.join(dir, 'run.ts')], { cwd: dir, env: { PATH: process.env.PATH, HOME: ownHome, USERPROFILE: ownHome, BRIDGE_PROFILE: `${PROFILE}-8`, CODEGRAPH_PORT: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  run.stdout.on('data', chunk => { log += String(chunk) })
  run.stderr.on('data', chunk => { log += String(chunk) })
  const code = await new Promise(resolve => run.once('exit', resolve))
  expect({ code, log: code === 0 ? '' : log }).toEqual({ code: 0, log: '' })
  return { log, starts: fs.readFileSync(starts, 'utf8').trim().split('\n'), result: readJson(resultFile) }
}
const PUBLISH = `writeHookEndpointDescriptor({ protocol: 'test', protocolVersion: 2, url: 'http://127.0.0.1:1/', profile: null, daemonPid: process.pid, hookToken: 'hook', codegraphToken: codegraphToken(), writtenAt: 1 } as never)`

test('codegraph comes back after the descriptor could not be written for longer than the restart limit', async () => {
  const { log, starts, result } = await superviseStub('unwritable', '', `
    ${PUBLISH}
    block()
    process.kill(getCodegraphPid()!, 'SIGKILL')
    // The limit is reached after 72 s, here 0.72 s.
    await wait(3000)
    result.during = getCodegraphHealth()
    result.startsDuring = starts().length
    unblock()
    await until(() => getCodegraphPid())
    result.after = getCodegraphHealth()`)
  expect(result).toEqual({ during: { status: 'down', error: 'descriptor_write_failed' }, startsDuring: 1, after: { status: 'ok', error: null } })
  expect(starts).toHaveLength(2)
  expect(starts[1]).not.toBe(starts[0])
  expect(log.match(/cannot write the hook descriptor/g)).toHaveLength(1)
  // The first child, the try that failed, and nothing for the tries after it.
  expect(log.match(/spawning codegraph/g)).toHaveLength(2)
}, 30_000)

test('a shutdown ends the wait for the descriptor', async () => {
  const { starts, result } = await superviseStub('shutdown', '', `
    ${PUBLISH}
    block()
    process.kill(getCodegraphPid()!, 'SIGKILL')
    await until(() => getCodegraphHealth().error)
    result.error = getCodegraphHealth().error
    await shutdownSupervisor()
    unblock()
    await wait(1500)`)
  expect(result).toEqual({ error: 'descriptor_write_failed' })
  expect(starts).toHaveLength(1)
}, 30_000)

test('a codegraph that crashes at every start is still given up after the limit', async () => {
  const { log, starts, result } = await superviseStub('crash-loop', 'process.exit(1)', `
    await wait(3000)
    result.health = getCodegraphHealth()`)
  expect(log).toContain('giving up after 7 restarts')
  expect(starts).toHaveLength(7)
  expect(result).toEqual({ health: { status: 'down', error: null } })
}, 30_000)

test('a descriptor write that fails leaves no temporary file', async () => {
  const dir = path.join(home, 'temp-file')
  const ownHome = path.join(dir, 'home')
  fs.mkdirSync(ownHome, { recursive: true })
  const bundle = path.join(dir, 'endpoint.cjs')
  await build({ absWorkingDir: daemonDir, entryPoints: ['src/hooks/endpoint.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'error' })
  const left = execFileSync('node', ['-e', `
    const fs = require('node:fs')
    const { writeHookEndpointDescriptor } = require(${JSON.stringify(bundle)})
    const real = fs.writeFileSync
    // A full disk: the file is there, the content is not.
    fs.writeFileSync = (file, _text, options) => { real(file, '{', options); throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }) }
    let code
    try { writeHookEndpointDescriptor({ hookToken: 'hook' }) } catch (err) { code = err.code }
    console.log(JSON.stringify({ code, left: fs.readdirSync(process.env.HOME + '/.bridge') }))`], { env: { PATH: process.env.PATH, HOME: ownHome, USERPROFILE: ownHome }, encoding: 'utf8' })
  expect(JSON.parse(left)).toEqual({ code: 'ENOSPC', left: [] })
})
