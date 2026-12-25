import { afterEach, beforeEach, expect, test } from 'bun:test'
import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { createServer, request, type Server } from 'node:http'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { isLocalHttpRequest } from '@jerico/shared'
import { dispatchDaemonHttpRequest, healthCodegraph, healthPanels } from '../commands/http-dispatch.js'
import { getCurrentShutdownToken, writeDaemonLock } from '../commands/start.js'
import { HOOK_ROUTE_PATH } from '../hooks/protocol.js'
import { EVENTS_ROUTE_PATH } from '../events/route.js'

const TOKEN = 'a'.repeat(64)
const PANEL = { agentId: 'panel-1', agentKey: 'claude', cwd: '/work/project', usagePct: 4 }
let server: Server
let port: number

// The production router in front of the production panel filter.
beforeEach(async () => {
  server = createServer((req, res) => {
    const route = dispatchDaemonHttpRequest(req, res, (_req, hookRes) => { hookRes.end('hook') }, undefined, (_req, eventsRes) => { eventsRes.end('events') })
    if (!route.handled) res.end(JSON.stringify({ version: '1', panels: healthPanels([PANEL], route.url, TOKEN) }))
  })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  port = address.port
})
afterEach(async () => { await new Promise(resolve => server.close(resolve)) })

function send(method: string, url: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path: url, headers }, res => {
      let text = ''
      res.on('data', chunk => { text += String(chunk) })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
    })
    req.on('error', reject)
    req.end()
  })
}

const ROUTES: Array<[string, string]> = [['GET', '/health'], ['GET', `/health?token=${TOKEN}`], ['POST', `/shutdown?token=${TOKEN}`], ['POST', '/usage/refresh'], ['POST', HOOK_ROUTE_PATH], ['POST', EVENTS_ROUTE_PATH]]

test('every endpoint refuses a foreign Host or Origin', async () => {
  for (const [method, url] of ROUTES) {
    for (const headers of [{ host: `other.example:${port}` }, { host: '127.0.0.1' }, { host: `127.0.0.1:${port + 1}` }, { origin: `http://other.example:${port}` }, { origin: 'null' }]) {
      expect((await send(method, url, headers as Record<string, string>)).status).toBe(403)
    }
    expect((await send(method, url)).status).toBe(200)
    expect((await send(method, url, { host: `localhost:${port}` })).status).toBe(200)
  }
})

test('/health names panel folders only with the local control token, and keeps every other field', async () => {
  const panels = async (query: string) => JSON.parse((await send('GET', `/health${query}`)).text)
  const { cwd: _cwd, ...rest } = PANEL
  for (const query of ['', '?token=', '?token=wrong', `?token=${TOKEN.slice(1)}b`]) expect(await panels(query)).toEqual({ version: '1', panels: [rest] })
  expect(await panels(`?token=${TOKEN}`)).toEqual({ version: '1', panels: [PANEL] })
  expect(healthPanels([PANEL], new URL('http://127.0.0.1/health?token='), null)).toEqual([rest])
})

test('/health gives the text of a codegraph error only with the local control token', () => {
  const failed = { status: 'error', error: 'Child stderr:\nCannot find module /Users/someone/x.node' }
  const url = (query: string) => new URL(`http://127.0.0.1/health${query}`)
  for (const query of ['', '?token=', '?token=wrong']) expect(healthCodegraph(failed, url(query), TOKEN)).toEqual({ status: 'error', error: 'codegraph_failed' })
  expect(healthCodegraph(failed, url('?token='), null).error).toBe('codegraph_failed')
  expect(healthCodegraph(failed, url(`?token=${TOKEN}`), TOKEN)).toEqual(failed)
  for (const other of [{ status: 'ok', error: null }, { status: 'down', error: null }, { status: 'down', error: 'descriptor_write_failed' }]) expect(healthCodegraph(other, url(''), TOKEN)).toEqual(other)
})

// Under node, as in production: the proxy needs its upgrade events.
test('the preview proxy serves the app and its websocket, and refuses a foreign Host for both', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'preview-host-'))
  try {
    const bundle = path.join(dir, 'proxy.cjs')
    await build({ absWorkingDir: path.resolve(import.meta.dir, '../..'), entryPoints: ['src/preview/proxy.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'error', define: { 'globalThis.__JERICO_INSPECT_RUNTIME__': '"inspect-runtime"' } })
    const script = path.join(dir, 'run.cjs')
    writeFileSync(script, `
      const http = require('node:http'), net = require('node:net')
      const { startPreviewProxy } = require('./proxy.cjs')
      const seen = []
      const dev = http.createServer((req, res) => { seen.push(req.url); res.setHeader('content-type', 'text/html'); res.end('<head></head>dev-page') })
      dev.on('upgrade', (req, socket) => { seen.push(req.url); socket.end('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\n\\r\\n') })
      const raw = (port, host, url, extra = 'Connection: close\\r\\n') => new Promise(resolve => {
        let text = ''
        const socket = net.connect(port, '127.0.0.1', () => socket.write('GET ' + url + ' HTTP/1.1\\r\\nHost: ' + host + '\\r\\n' + extra + '\\r\\n'))
        socket.setTimeout(3000, () => socket.destroy())
        socket.on('data', chunk => { text += chunk }).on('error', () => {}).on('close', () => resolve(text))
      })
      const ws = 'Connection: Upgrade\\r\\nUpgrade: websocket\\r\\nSec-WebSocket-Version: 13\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\n'
      dev.listen(0, '127.0.0.1', async () => {
        const started = await startPreviewProxy('pane', 'http://localhost:' + dev.address().port + '/page')
        const { port, host } = new URL(started.proxyUrl)
        const status = text => text.slice(9, 12)
        const out = { foreign: [], own: [] }
        // Before and after the first page: from then on the middleware has its own upgrade listener.
        for (const round of [1, 2]) {
          for (const name of ['other.example:' + port, 'other.example', '127.0.0.1:1']) {
            out.foreign.push(status(await raw(port, name, '/foreign')), status(await raw(port, name, '/__jerico/inspect.js')), status(await raw(port, name, '/foreign-ws', ws)))
          }
          for (const name of [host, 'localhost:' + port]) {
            const page = await raw(port, name, '/page', 'Connection: close\\r\\nOrigin: null\\r\\n')
            out.own.push(page.includes('dev-page') && page.includes('/__jerico/inspect.js'), (await raw(port, name, '/__jerico/inspect.js')).includes('inspect-runtime'), status(await raw(port, name, '/hmr', ws + 'Origin: http://' + name + '\\r\\n')))
          }
        }
        out.leaked = seen.filter(url => url.startsWith('/foreign'))
        process.stdout.write('RESULT' + JSON.stringify(out), () => process.exit(0))
      })`)
    const run = spawnSync('node', [script], { encoding: 'utf8', timeout: 50_000 })
    const result = JSON.parse(run.stdout.split('RESULT')[1] ?? JSON.stringify(run.stdout + run.stderr)) as unknown
    expect(result).toEqual({ foreign: Array(6).fill(['403', '403', '']).flat(), own: Array(4).fill([true, true, '101']).flat(), leaked: [] })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)

test('a listener without a port accepts nothing', () => {
  expect(isLocalHttpRequest({ host: '127.0.0.1:undefined' }, undefined)).toBe(false)
  expect(isLocalHttpRequest({}, 4000)).toBe(false)
  expect(isLocalHttpRequest({ host: 'LOCALHOST:4000' }, 4000)).toBe(true)
})

test('the lock with the token is private, also when the launcher created the file', () => {
  if (process.platform === 'win32') return
  const home = mkdtempSync(path.join(tmpdir(), 'local-http-auth-'))
  const before = process.env.HOME
  const profile = process.env.BRIDGE_PROFILE
  try {
    process.env.HOME = home
    delete process.env.BRIDGE_PROFILE
    const lock = path.join(home, '.bridge', 'daemon.lock')
    mkdirSync(path.dirname(lock))
    writeFileSync(lock, '{"pid":1}')
    chmodSync(lock, 0o644)
    writeDaemonLock('1', '/bin/daemon')
    expect(statSync(lock).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(lock, 'utf8')).shutdownToken).toBe(getCurrentShutdownToken()!)
  } finally {
    process.env.HOME = before
    if (profile !== undefined) process.env.BRIDGE_PROFILE = profile
    rmSync(home, { recursive: true, force: true })
  }
})
