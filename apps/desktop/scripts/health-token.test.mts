import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

// health.ts imports its siblings with .js names, so it is compiled to a scratch
// folder together with them. profile.ts is replaced: the lock path is the input here.
const ts = createRequire(import.meta.url)('typescript') as typeof import('typescript')
const utils = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/main/utils')
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'health-token-'))
const lock = path.join(scratch, 'daemon.lock')
for (const name of ['health', 'health-classify']) {
  fs.writeFileSync(path.join(scratch, `${name}.js`), ts.transpileModule(fs.readFileSync(path.join(utils, `${name}.ts`), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText)
}
fs.writeFileSync(path.join(scratch, 'package.json'), '{"type":"module"}')
fs.writeFileSync(path.join(scratch, 'profile.js'), `export const getProfileName = () => null\nexport const getLockPath = () => ${JSON.stringify(lock)}\n`)

test('the poll sends the token of the daemon lock and still works without one', async (t) => {
  const urls: string[] = []
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    urls.push(req.url ?? '')
    const folder = url.searchParams.get('token') === 'lock+secret' ? { cwd: '/work/project' } : {}
    res.end(JSON.stringify({ connected: true, profile: null, activePanels: 1, agentIds: ['a'], panels: [{ agentId: 'a', agentKey: 'claude', ...folder }] }))
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  t.after(() => { server.close(); fs.rmSync(scratch, { recursive: true, force: true }) })
  const { port } = server.address() as { port: number }
  const { pollOnce } = await import(pathToFileURL(path.join(scratch, 'health.js')).href) as typeof import('../src/main/utils/health.ts')

  const without = await pollOnce(port)
  assert.equal(without.state, 'green')
  assert.deepEqual(without.panels.map((p) => [p.agentId, p.cwd]), [['a', null]])

  fs.writeFileSync(lock, JSON.stringify({ pid: 1, shutdownToken: 'lock+secret' }))
  const result = await pollOnce(port, { freshProbe: true })
  assert.deepEqual(result.panels.map((p) => [p.agentId, p.cwd]), [['a', '/work/project']])
  assert.match(urls.at(-1) ?? '', /probe=fresh/)
})
