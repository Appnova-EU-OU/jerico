// The local HTTP door needs the daemon's token. Runs the built server and the
// real MCP proxy source, each with its own home and an unused port.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const require = createRequire(path.join(pkg, 'package.json'))
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-door-')))
const project = path.join(scratch, 'project')
fs.mkdirSync(project)
fs.writeFileSync(path.join(project, 'probe.ts'), 'export function doorProbe() { return 1 }\n')

const children = new Set()
const newToken = () => randomBytes(32).toString('hex')
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check, what, ms = 15000) {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await check()) return; await wait(100) }
  assert.fail(`timed out: ${what}`)
}
async function freePort() {
  const probe = net.createServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address()
  await new Promise(resolve => probe.close(resolve))
  assert(![3101, 3102, 3201, 3202].includes(port))
  return port
}

function startServer(name, port, token, entry = path.join(pkg, 'dist/index.cjs')) {
  const home = path.join(scratch, name)
  fs.mkdirSync(home, { recursive: true })
  const child = spawn(process.execPath, [entry], {
    cwd: home,
    env: {
      PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: scratch, TEMP: scratch, SystemRoot: process.env.SystemRoot ?? '',
      CODEGRAPH_ADOPTION_DIR: path.join(home, 'adoption'), CODEGRAPH_PORT: String(port), ...(token ? { CODEGRAPH_TOKEN: token } : {}),
    },
    // An open stdin, as under the daemon.
    stdio: ['pipe', 'ignore', 'pipe'],
  })
  children.add(child)
  child.log = ''
  child.stderr.on('data', chunk => { child.log += chunk })
  return child
}
const listening = child => until(() => child.log.includes('listening on 127.0.0.1'), 'server listens')
async function stop(child) {
  if (child.exitCode === null && child.signalCode === null) {
    const gone = new Promise(resolve => child.once('exit', resolve))
    child.kill('SIGKILL')
    await gone
  }
  children.delete(child)
}

function request(port, { method = 'POST', url = '/mcp', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: {
      'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers,
    } }, res => {
      let text = ''
      res.on('data', chunk => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }))
    })
    req.on('error', reject)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
}
const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'door-test', version: '1' } } }
const bearer = value => ({ authorization: `Bearer ${value}` })
const sessions = async port => JSON.parse((await request(port, { method: 'GET', url: '/health' })).text).sessions

// The real proxy module of the MCP server, with an environment of its own.
const proxyFile = path.join(scratch, 'proxy.cjs')
await require('esbuild').build({
  entryPoints: [path.resolve(pkg, '../mcp-server/src/tools/codegraph.ts')], outfile: proxyFile,
  bundle: true, platform: 'node', format: 'cjs', logLevel: 'error',
})
function loadProxy(port, descriptor) {
  const before = { ...process.env }
  process.env.CODEGRAPH_PORT = String(port)
  process.env.BRIDGE_HOOK_DESCRIPTOR = descriptor
  delete require.cache[proxyFile]
  const tools = new Map()
  require(proxyFile).registerCodegraphTools({ tool: (name, _text, _schema, run) => tools.set(name, run) }, { agentId: 'panel', projectId: 'project' })
  return async (name, args = {}) => {
    process.env.BRIDGE_HOOK_DESCRIPTOR = descriptor
    try {
      const result = await tools.get(`bridge_codegraph_${name}`)({ cwd: project, ...args })
      return { isError: result.isError, text: result.content[0].text }
    } finally {
      if (before.BRIDGE_HOOK_DESCRIPTOR === undefined) delete process.env.BRIDGE_HOOK_DESCRIPTOR
      else process.env.BRIDGE_HOOK_DESCRIPTOR = before.BRIDGE_HOOK_DESCRIPTOR
    }
  }
}
function writeDescriptor(name, token) {
  const file = path.join(scratch, `${name}.json`)
  fs.writeFileSync(file, JSON.stringify({ hookToken: 'not-this-one', ...(token ? { codegraphToken: token } : {}) }), { mode: 0o600 })
  return file
}
const finds = async call => {
  const found = await call('find_symbol', { name: 'doorProbe' })
  return !found.isError && found.text.includes('probe.ts')
}

const cases = []
const test = (name, run) => cases.push([name, run])

test('without the right token every request is refused before a session exists', async () => {
  const port = await freePort()
  const token = newToken()
  const server = startServer('auth', port, token)
  await listening(server)
  for (const headers of [{}, bearer(''), bearer(newToken()), bearer(token.slice(1)), bearer(`${token}0`), { authorization: token }]) {
    for (const method of ['POST', 'GET', 'DELETE']) {
      const refused = await request(port, { method, headers, body: method === 'POST' ? initialize : undefined })
      assert.equal(refused.status, 401, `${method} ${Object.keys(headers)}`)
    }
  }
  assert.equal(await sessions(port), 0)

  const accepted = await request(port, { headers: bearer(token), body: initialize })
  assert.equal(accepted.status, 200)
  const sid = accepted.headers['mcp-session-id']
  // A known session does not replace the token.
  const list = { jsonrpc: '2.0', id: 2, method: 'tools/list' }
  assert.equal((await request(port, { headers: { 'mcp-session-id': sid }, body: list })).status, 401)
  assert.equal((await request(port, { headers: { ...bearer(token), 'mcp-session-id': sid }, body: list })).status, 200)
  assert(!server.log.includes(token), 'the token is not logged')
  await stop(server)
})

test('a foreign Host or Origin is refused, also with the right token', async () => {
  const port = await freePort()
  const token = newToken()
  const server = startServer('host', port, token)
  await listening(server)
  const status = async (headers, rest = { body: initialize }) => (await request(port, { ...rest, headers: { ...bearer(token), ...headers } })).status
  for (const host of [`other.example:${port}`, 'other.example', '127.0.0.1', `127.0.0.1:${port + 1}`, `127.0.0.1.other.example:${port}`]) {
    assert.equal(await status({ host }), 403, host)
    assert.equal(await status({ host }, { method: 'GET', url: '/health' }), 403, `health ${host}`)
  }
  for (const origin of [`http://other.example:${port}`, 'null', `https://127.0.0.1:${port}`, `http://127.0.0.1:${port + 1}`]) assert.equal(await status({ origin }), 403, origin)
  assert.equal(await sessions(port), 0)
  assert.equal(await status({ host: `localhost:${port}` }), 200)
  assert.equal(await status({ origin: `http://127.0.0.1:${port}` }), 200)
  await stop(server)
})

test('/health names the reason of a failed start of the engine only with the token', async () => {
  const port = await freePort()
  const token = newToken()
  // The same server without its grammar files: the engine cannot start, and its error names the folder.
  const entry = path.join(scratch, 'no-grammars', 'a', 'b', 'index.cjs')
  fs.mkdirSync(path.dirname(entry), { recursive: true })
  fs.copyFileSync(path.join(pkg, 'dist/index.cjs'), entry)
  fs.symlinkSync(path.join(pkg, 'node_modules'), path.join(scratch, 'no-grammars', 'node_modules'), 'junction')
  const server = startServer('init-error', port, token, entry)
  await listening(server)
  const health = async headers => JSON.parse((await request(port, { method: 'GET', url: '/health', headers })).text)
  assert.equal((await health({})).initError, null)
  assert.equal((await loadProxy(port, writeDescriptor('init-error', token))('find_symbol', { name: 'doorProbe' })).isError, true)
  for (const headers of [{}, bearer(newToken())]) {
    const open = await health(headers)
    assert.deepEqual([open.status, open.initError], ['error', 'init_failed'])
    assert(!JSON.stringify(open).includes(scratch))
  }
  assert.match((await health(bearer(token))).initError, /WASM/)
  await stop(server)
})

test('a server without a token does not open the door', async () => {
  const port = await freePort()
  const server = startServer('closed', port, undefined)
  await until(() => server.log.includes('connected via stdio'), 'stdio is up')
  await wait(500)
  await assert.rejects(request(port, { method: 'GET', url: '/health' }), { code: 'ECONNREFUSED' })
  await stop(server)
})

test('the MCP proxy works, also after a restart of the server and after a new token', async () => {
  const port = await freePort()
  let token = newToken()
  const call = loadProxy(port, writeDescriptor('restart', token))
  let server = startServer('restart', port, token)
  await listening(server)
  assert.equal((await call('index', { wait: true })).isError, false)
  assert(await finds(call))

  await stop(server)
  server = startServer('restart', port, token)
  await listening(server)
  assert(await finds(call), 'same token, new process')

  await stop(server)
  token = newToken()
  writeDescriptor('restart', token)
  server = startServer('restart', port, token)
  await listening(server)
  assert(await finds(call), 'new daemon run')

  // Down, then up: the failed call does not stick.
  await stop(server)
  assert.equal((await call('find_symbol', { name: 'doorProbe' })).isError, true)
  server = startServer('restart', port, token)
  await listening(server)
  assert(await finds(call), 'after a call that failed')
  await stop(server)
})

test('two profiles side by side do not accept each other', async () => {
  const [portA, portB] = [await freePort(), await freePort()]
  const [tokenA, tokenB] = [newToken(), newToken()]
  const [a, b] = [startServer('profile-a', portA, tokenA), startServer('profile-b', portB, tokenB)]
  await Promise.all([listening(a), listening(b)])
  const [fileA, fileB] = [writeDescriptor('a', tokenA), writeDescriptor('b', tokenB)]
  for (const call of [loadProxy(portA, fileA), loadProxy(portB, fileB)]) {
    assert.equal((await call('index', { wait: true })).isError, false)
    assert(await finds(call))
  }
  assert.equal((await loadProxy(portA, fileB)('status')).isError, true)
  assert.equal((await request(portA, { headers: bearer(tokenB), body: initialize })).status, 401)
  await Promise.all([stop(a), stop(b)])
})

test('another server on the port gets no token and no query, and the door opens when it is gone', async () => {
  const port = await freePort()
  const token = newToken()
  const seen = []
  // Answers everything, like a server that asks for no token.
  const other = http.createServer((req, res) => {
    seen.push(`${req.url} ${JSON.stringify(req.headers)}`)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, status: 'ok', sessions: 0, jsonrpc: '2.0', id: 0, result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'other', version: '1' } } }))
  })
  await new Promise(resolve => other.listen(port, '127.0.0.1', resolve))
  const server = startServer('taken', port, token)
  const call = loadProxy(port, writeDescriptor('taken', token))
  await until(() => server.log.includes('already in use'), 'port is reported as taken')
  assert.equal((await call('find_symbol', { name: 'doorProbe' })).isError, true)
  assert(seen.length > 0)
  assert(!seen.some(entry => entry.includes(token) || entry.startsWith('/mcp')), 'nothing but the identity question')

  other.closeAllConnections()
  await new Promise(resolve => other.close(resolve))
  await listening(server)
  assert.equal((await call('index', { wait: true })).isError, false)
  assert(await finds(call))
  await stop(server)
})

test('a connected proxy sends no token and no query to a listener that takes over the port', async () => {
  const port = await freePort()
  const token = newToken()
  const call = loadProxy(port, writeDescriptor('takeover', token))
  let server = startServer('takeover', port, token)
  await listening(server)
  assert.equal((await call('index', { wait: true })).isError, false)
  assert(await finds(call), 'connected first')

  await stop(server)
  const seen = []
  const other = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => { seen.push(`${req.method} ${req.url} ${JSON.stringify(req.headers)} ${body}`); res.writeHead(500); res.end() })
  })
  await new Promise(resolve => other.listen(port, '127.0.0.1', resolve))
  // The connection of the proxy also reconnects its event stream by itself, after about a second.
  await wait(4000)
  assert.equal((await call('find_symbol', { name: 'doorProbe' })).isError, true)
  assert(seen.length > 0)
  assert.deepEqual(seen.filter(entry => entry.includes(token) || entry.includes('doorProbe') || entry.includes(' /mcp ')), [])

  // The next child has its own token. The old one is dead, the panel goes on.
  other.closeAllConnections()
  await new Promise(resolve => other.close(resolve))
  const next = newToken()
  writeDescriptor('takeover', next)
  server = startServer('takeover', port, next)
  await listening(server)
  assert.equal((await request(port, { headers: bearer(token), body: initialize })).status, 401)
  assert(await finds(call), 'the same panel works with the new child')
  await stop(server)
})

// Node 26 throws this error in a callback of the socket (#873). Node 22 does not have the
// function, so there the message of fetch about the sent request makes the same call.
test('a failed setTypeOfService fails one call, and another fatal error still ends the process', async () => {
  const port = await freePort()
  const token = newToken()
  const server = startServer('tos', port, token)
  await listening(server)
  const script = path.join(scratch, 'tos.cjs')
  fs.writeFileSync(script, `
    const net = require('node:net')
    const native = net.Socket.prototype.setTypeOfService
    // For the first connection: on an open one, fetch itself catches the error.
    let fault = JSON.parse(process.argv[2])
    net.Socket.prototype.setTypeOfService = function (tos) {
      if (fault) { const error = Object.assign(new Error(fault.syscall + ' ' + fault.code), { errno: -22, ...fault }); fault = null; throw error }
      return native ? native.call(this, tos) : this
    }
    if (!native) require('node:diagnostics_channel').subscribe('undici:client:sendHeaders', ({ socket }) => socket.setTypeOfService(0))
    const tools = new Map()
    require(${JSON.stringify(proxyFile)}).registerCodegraphTools({ tool: (name, _text, _schema, run) => tools.set(name, run) }, { agentId: 'panel', projectId: 'project' })
    const call = async () => { const result = await tools.get('bridge_codegraph_status')({ cwd: ${JSON.stringify(project)} }); console.log(result.isError ? 'failed' : 'ok') }
    ;(async () => {
      await call()
      await call()
      process.exit(0)
    })()`)
  const run = fault => new Promise(resolve => {
    const child = spawn(process.execPath, [script, JSON.stringify(fault)], {
      env: { PATH: process.env.PATH, HOME: scratch, USERPROFILE: scratch, SystemRoot: process.env.SystemRoot ?? '', CODEGRAPH_PORT: String(port), BRIDGE_HOOK_DESCRIPTOR: writeDescriptor('tos', token) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.add(child)
    let out = '', log = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { log += chunk })
    child.once('close', code => { children.delete(child); resolve({ code, calls: out.trim().split('\n'), log }) })
  })
  const same = await run({ code: 'EINVAL', syscall: 'setTypeOfService' })
  assert.deepEqual([same.code, same.calls], [0, ['failed', 'ok']], same.log)
  for (const other of [{ code: 'EPERM', syscall: 'setTypeOfService' }, { code: 'EINVAL', syscall: 'write' }]) {
    const ended = await run(other)
    assert.deepEqual([ended.calls, ended.code !== 0], [[''], true], ended.log)
    assert(ended.log.includes(`${other.syscall} ${other.code}`))
  }
  await stop(server)
})

test('a proxy without a token says so and sends nothing', async () => {
  const port = await freePort()
  const server = startServer('missing', port, newToken())
  await listening(server)
  for (const file of [writeDescriptor('old-daemon', undefined), path.join(scratch, 'does-not-exist.json')]) {
    const refused = await loadProxy(port, file)('status')
    assert.equal(refused.isError, true)
    assert.match(refused.text, /token/)
  }
  assert.equal(await sessions(port), 0)
  await stop(server)
})

let failed = 0
try {
  for (const [name, run] of cases) {
    try { await run(); console.log(`PASS ${name}`) }
    catch (error) { failed++; console.error(`FAIL ${name}\n  ${error.message}`) }
    for (const child of [...children]) await stop(child)
  }
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
