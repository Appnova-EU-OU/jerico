import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { ApprovalStore, validateTokenHttp, authArgs } from '../src/main/utils/auth-target.ts'

test('approval binds immutable tuple, sender, flow, expiry and one use', () => {
  let now = 0
  const store = new ApprovalStore(() => now)
  const config = { authServerUrl: 'http://127.0.0.1:1234', connectPageUrl: 'http://127.0.0.1:1234/connect', wsUrl: 'ws://127.0.0.1:1234/ws/daemon' }
  const a = store.issue(1, 'manual', config, 'warning')
  config.authServerUrl = 'http://127.0.0.1:4321'
  assert.equal(store.consume(a.id, 2, 'manual'), null)
  assert.equal(store.consume(a.id, 1, 'legacy'), null)
  const approved = store.consume(a.id, 1, 'manual')!
  assert.equal(approved.authServerUrl, 'http://127.0.0.1:1234')
  assert.equal(store.consume(a.id, 1, 'manual'), null)
  assert.equal(authArgs(approved)[2], 'http://127.0.0.1:1234')
  const stale = store.issue(1, 'legacy', config, null)
  now += 10 * 60_000 + 1
  assert.equal(store.consume(stale.id, 1, 'legacy'), null)
})

test('validation targets approved origin and does not follow redirects', async () => {
  const hits: string[] = []
  const b = createServer((_req, res) => { hits.push('B'); res.end() }).listen(0, '127.0.0.1')
  await once(b, 'listening')
  const bPort = (b.address() as {port: number}).port
  const a = createServer((_req, res) => { hits.push('A'); res.writeHead(302, { location: `http://127.0.0.1:${bPort}/` }); res.end() }).listen(0, '127.0.0.1')
  await once(a, 'listening')
  try {
    const origin = `http://127.0.0.1:${(a.address() as {port: number}).port}`
    const result = await validateTokenHttp('synthetic', origin)
    assert.equal(result.ok, false)
    assert.deepEqual(hits, ['A'])
  } finally { a.close(); b.close() }
})

test('manual and legacy requests retain approved origin despite later configuration drift', async () => {
  const hits: string[] = []
  const make = async (label: string) => {
    const server = createServer((_req, res) => { hits.push(label); res.writeHead(200); res.end() }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    return { server, origin: `http://127.0.0.1:${(server.address() as {port: number}).port}` }
  }
  const [a, b] = await Promise.all([make('A'), make('B')])
  try {
    const store = new ApprovalStore()
    const config = { authServerUrl: a.origin, connectPageUrl: `${a.origin}/connect`, wsUrl: `ws://127.0.0.1:${new URL(a.origin).port}/ws/daemon` }
    const manual = store.issue(1, 'manual', config, null)
    assert.deepEqual(hits, [])
    assert.equal(store.consume('', 1, 'manual'), null)
    assert.equal(store.consume(manual.id, 9, 'manual'), null)
    assert.deepEqual(hits, [])
    const target = store.consume(manual.id, 1, 'manual')!
    config.authServerUrl = b.origin
    assert.equal((await validateTokenHttp('synthetic', target.authServerUrl)).ok, true)
    assert.equal((await validateTokenHttp('synthetic', authArgs(target)[2]!)).ok, true)
    assert.deepEqual(hits, ['A', 'A'])
    assert.equal(store.consume(manual.id, 1, 'manual'), null)
    hits.length = 0
    config.authServerUrl = a.origin
    const legacy = store.issue(1, 'legacy', config, null)
    const approved = store.consume(legacy.id, 1, 'legacy')!
    config.authServerUrl = b.origin
    assert.equal((await validateTokenHttp('synthetic', authArgs(approved)[2]!)).ok, true)
    assert.deepEqual(hits, ['A'])
  } finally { a.server.close(); b.server.close() }
})

test('built-in profiles warn on ignored or malformed settings; named profiles do not', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { spawnSync } = await import('node:child_process')
  const home = mkdtempSync(join(tmpdir(), 's4-warning-'))
  const source = new URL('../src/main/utils/profile.ts', import.meta.url).href
  const run = (profile: string) => {
    const result = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `import {getEndpointWarning} from ${JSON.stringify(source)}; console.log(JSON.stringify(getEndpointWarning()))`], { env: { HOME: home, PATH: process.env.PATH!, ...(profile ? { BRIDGE_PROFILE: profile } : {}) }, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  for (const profile of ['', 'dev']) {
    const dir = profile ? join(home, '.jerico', 'profiles', profile) : join(home, '.jerico')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({server:'ws://127.0.0.1:4567/ws/daemon'}))
    assert.match(run(profile), /built-in server.*Sign-in will be refused until the conflicting server setting is removed/)
    writeFileSync(join(dir, 'settings.json'), '{')
    assert.match(run(profile), /could not be read/)
  }
  assert.equal(run('custom'), null)
})
