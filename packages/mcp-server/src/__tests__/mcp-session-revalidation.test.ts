import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('missing test port')
  return address.port
}

for (const bundle of ['dist/index.cjs', '../daemon/dist/bridge-mcp.cjs']) test(`existing HTTP MCP session recovers and revokes: ${bundle}`, async () => {
  let membershipStatus = 200
  const bridge = createServer((req, res) => {
    if (req.url?.startsWith('/api/workspaces/') && membershipStatus === 0) { req.socket.destroy(); return }
    if (req.url?.startsWith('/api/workspaces/')) { res.writeHead(membershipStatus, { 'content-type': 'application/json' }); res.end('{}'); return }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}')
  })
  const bridgePort = await listen(bridge)
  const portProbe = createServer()
  const port = await listen(portProbe)
  await new Promise<void>(resolve => portProbe.close(() => resolve()))
  const child = spawn(process.execPath, [bundle], { env: { ...process.env, PORT: String(port), BRIDGE_SERVER_URL: `http://127.0.0.1:${bridgePort}`, HTTP_MODE: 'true' }, stdio: 'ignore' })
  const base = `http://127.0.0.1:${port}`
  try {
    let ready = false
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(`${base}/health`)).ok) { ready = true; break } } catch {}
      await delay(30)
    }
    assert.equal(ready, true, 'MCP process must start')
    const headers = { authorization: 'Bearer owner-token', 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
    const init = await fetch(`${base}/mcp/w/p`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }) })
    assert.equal(init.status, 200)
    const session = init.headers.get('mcp-session-id')
    assert.ok(session)
    await init.text()
    const scoped = { ...headers, 'mcp-session-id': session }
    const stream = await fetch(`${base}/mcp/w/p`, { headers: { authorization: headers.authorization, accept: 'text/event-stream', 'mcp-session-id': session } })
    assert.equal(stream.status, 200)
    const reader = stream.body!.getReader()
    membershipStatus = 0
    const reset = await fetch(`${base}/mcp/w/p`, { method: 'POST', headers: scoped, body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'ping' }) })
    assert.equal(reset.status, 503)
    membershipStatus = 200
    const recovered = await fetch(`${base}/mcp/w/p`, { method: 'POST', headers: scoped, body: JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'ping' }) })
    assert.equal(recovered.status, 200)
    await recovered.text()
    membershipStatus = 503
    const transient = await fetch(`${base}/mcp/w/p`, { method: 'POST', headers: scoped, body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }) })
    assert.equal(transient.status, 503)
    membershipStatus = 200
    const stillActive = await fetch(`${base}/mcp/w/p`, { method: 'POST', headers: scoped, body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping' }) })
    assert.equal(stillActive.status, 200)
    await stillActive.text()
    membershipStatus = 403
    const rejected = await fetch(`${base}/mcp/w/p`, { method: 'POST', headers: scoped, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }) })
    assert.equal(rejected.status, 403)
    const closed = await Promise.race([reader.read().then(result => result.done), delay(3000).then(() => false)])
    assert.equal(closed, true, 'revocation closes existing SSE stream')
    const gone = await fetch(`${base}/mcp/w/p`, { method: 'POST', headers: scoped, body: '{}' })
    assert.equal(gone.status, 404)
  } finally {
    child.kill('SIGTERM')
    await new Promise<void>(resolve => bridge.close(() => resolve()))
  }
})
