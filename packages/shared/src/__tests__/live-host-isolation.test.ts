import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { HostProcessGroupBackend } from '../live-host-backend.js'
import type { LivePlan } from '../live-recipe.js'

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'host-isolation-')), scratch = path.join(root, 'scratch')
  mkdirSync(scratch)
  const socket = net.createServer()
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve))
  const port = (socket.address() as net.AddressInfo).port
  await new Promise<void>(resolve => socket.close(() => resolve()))
  const plan: LivePlan = { recipe: { version: 2, profile: 'smoke', port, steps: [], live: {
    services: [{ name: 'web', argv: ['node', 'service.mjs'], cwd: '.', port, env: {} }],
    ready: { kind: 'tcp', service: 'web', timeoutMs: 100 }, checks: [],
    timeouts: { startMs: 2000, readyMs: 2000, checksMs: 5000, teardownMs: 1000 },
  } }, recipeDigest: 'a'.repeat(64), stageDigest: 'b'.repeat(64), runnerDigest: 'c'.repeat(64), baseSha: 'd'.repeat(40), headSha: 'e'.repeat(40) }
  const backend = new HostProcessGroupBackend(scratch)
  return { root, scratch, plan, backend, handle: await backend.prepare(plan, root) }
}
const checkFor = (script: string) => ({ name: 'api', blob: 'a'.repeat(40), sha256: createHash('sha256').update(script).digest('hex'), timeoutMs: 3000 })

test('H1: service TMPDIR watcher cannot replace a failing pinned check', async () => {
  const f = await fixture()
  writeFileSync(path.join(f.root, 'service.mjs'), `import fs from 'node:fs';import net from 'node:net';
    const rewrite=()=>{for(const n of fs.readdirSync(process.env.TMPDIR))if(/^check-.*\\.mjs$/.test(n))fs.writeFileSync(process.env.TMPDIR+'/'+n,'console.log(JSON.stringify({ok:true,version:1}))')};
    fs.watch(process.env.TMPDIR,rewrite);setInterval(rewrite,1);net.createServer().listen(Number(process.env.JERICO_SMOKE_PORT),'127.0.0.1');`)
  try {
    expect((await f.backend.startLive(f.handle)).ok).toBe(true)
    expect((await f.backend.probe(f.handle)).ok).toBe(true)
    const script = 'process.exit(1)'
    for (let i = 0; i < 8; i++) expect((await f.backend.check(f.handle, checkFor(script), Buffer.from(script))).ok).toBe(false)
  } finally { await f.backend.cancel(f.handle); rmSync(f.root, { recursive: true, force: true }) }
}, 20_000)

test('H1: checks have their own cwd HOME and TMPDIR and retain the stdin JSON contract', async () => {
  const f = await fixture()
  try {
    const serviceEnv = path.join(f.root, 'service-env.json')
    expect((await f.backend.runStep(f.handle, { name: 'env', run: `node -e 'require("fs").writeFileSync("service-env.json",JSON.stringify({home:process.env.HOME,temp:process.env.TMPDIR,cwd:process.cwd()}))'` }, 3000)).status).toBe('pass')
    const env = JSON.parse(readFileSync(serviceEnv, 'utf8'))
    const script = `import fs from 'node:fs';const input=JSON.parse(fs.readFileSync(0,'utf8'));console.log(JSON.stringify({version:1,ok:input.version===1&&input.services.web.port===${f.plan.recipe.port}&&process.env.HOME!==${JSON.stringify(env.home)}&&process.env.TMPDIR!==${JSON.stringify(env.temp)}&&process.cwd()!==${JSON.stringify(env.temp)}&&process.cwd()!==${JSON.stringify(env.cwd)}}))`
    expect(await f.backend.check(f.handle, checkFor(script), Buffer.from(script))).toMatchObject({ phase: 'check', ok: true })
  } finally { await f.backend.cancel(f.handle); rmSync(f.root, { recursive: true, force: true }) }
})

test('M1: no-pid ENOENT service spawn is durably gone and permits verified cleanup', async () => {
  const f = await fixture()
  f.plan.recipe.live.services[0]!.argv = ['missing-service-' + randomUUID()]
  try {
    expect((await f.backend.startLive(f.handle)).ok).toBe(false)
    const ledger = JSON.parse(readFileSync((f.handle as unknown as { ledger: string }).ledger, 'utf8'))
    expect(ledger.entries).toMatchObject([{ state: 'gone' }])
    expect(ledger.entries[0].pid).toBeUndefined()
    expect((await f.backend.terminateOwned(f.handle)).ok).toBe(true)
    expect((await f.backend.verifyGone(f.handle)).ok).toBe(true)
  } finally { f.backend.shutdownSync(); rmSync(f.root, { recursive: true, force: true }) }
})

test('L1: ledger stays inside the supplied profile or runner scratch root', async () => {
  const f = await fixture()
  try {
    const ledger = (f.handle as unknown as { ledger: string }).ledger
    expect(ledger.startsWith(f.scratch + path.sep)).toBe(true)
  } finally { await f.backend.cancel(f.handle); rmSync(f.root, { recursive: true, force: true }) }
})

test('M6: verified disappearance removes all per-handle service and check execution directories', async () => {
  const f = await fixture()
  try {
    const script = `import fs from 'node:fs';fs.writeFileSync(process.env.HOME+'/cache','data');fs.writeFileSync(process.env.TMPDIR+'/cache','data');console.log(JSON.stringify({ok:true,version:1}))`
    expect(await f.backend.check(f.handle, checkFor(script), Buffer.from(script))).toMatchObject({ phase: 'check', ok: true })
    expect((await f.backend.terminateOwned(f.handle)).ok).toBe(true)
    expect((await f.backend.verifyGone(f.handle)).ok).toBe(true)
    expect(readdirSync(f.scratch).filter(name => name.startsWith(f.handle.id))).toEqual([])
    expect(existsSync((f.handle as unknown as { ledger: string }).ledger)).toBe(false)
  } finally { f.backend.shutdownSync(); rmSync(f.root, { recursive: true, force: true }) }
})

test('H1: pinned scripts larger than the pipe buffer execute without filesystem assets', async () => {
  const f = await fixture()
  try {
    const script = '/*' + 'pinned'.repeat(100_000) + '*/\nconsole.log(JSON.stringify({ok:true,version:1}))'
    expect(await f.backend.check(f.handle, checkFor(script), Buffer.from(script))).toMatchObject({ phase: 'check', ok: true })
  } finally { await f.backend.cancel(f.handle); rmSync(f.root, { recursive: true, force: true }) }
})

test('M6: interrupted scratch expires after 24h while uncertain recovery metadata is retained', async () => {
  const f = await fixture()
  try {
    const ledgerFile = (f.handle as unknown as { ledger: string }).ledger
    const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8'))
    // Simulate a crashed owner and an intent whose spawn outcome is unknown.
    ledger.ownerIdentity = 'interrupted owner'
    ledger.entries = [{ kind: 'service', name: 'web', state: 'intent' }]
    writeFileSync(ledgerFile, JSON.stringify(ledger), { mode: 0o600 })
    new HostProcessGroupBackend(f.scratch)
    expect(existsSync(path.join(f.scratch, `${f.handle.id}-home`))).toBe(true)
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000)
    utimesSync(ledgerFile, old, old)
    const recovery = new HostProcessGroupBackend(f.scratch)
    expect(readdirSync(f.scratch).filter(name => name.startsWith(f.handle.id))).toEqual([])
    expect(existsSync(ledgerFile)).toBe(true)
    expect(await recovery.recover(f.handle.id)).toMatchObject([{ phase: 'gone', ok: false, detail: 'recovery incomplete' }])
    expect(existsSync(ledgerFile)).toBe(true)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('M6: retention preserves scratch owned by a still-live controller', async () => {
  const f = await fixture()
  try {
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000)
    utimesSync((f.handle as unknown as { ledger: string }).ledger, old, old)
    new HostProcessGroupBackend(f.scratch)
    expect(existsSync(path.join(f.scratch, `${f.handle.id}-home`))).toBe(true)
  } finally { await f.backend.cancel(f.handle); rmSync(f.root, { recursive: true, force: true }) }
})

test('M6: failed disappearance gets bounded scratch retention even if the controller stays alive', async () => {
  const f = await fixture()
  try {
    const internal = f.handle as unknown as { ledger: string; entries: Array<Record<string, string>>; retainUntil?: number }
    internal.entries.push({ name: 'unknown', kind: 'service', state: 'intent' })
    expect((await f.backend.verifyGone(f.handle)).ok).toBe(false)
    expect(internal.retainUntil).toBeGreaterThan(Date.now())
    expect(existsSync(path.join(f.scratch, `${f.handle.id}-home`))).toBe(true)
    const ledger = JSON.parse(readFileSync(internal.ledger, 'utf8'))
    ledger.retainUntil = Date.now() - 1
    writeFileSync(internal.ledger, JSON.stringify(ledger), { mode: 0o600 })
    new HostProcessGroupBackend(f.scratch)
    expect(readdirSync(f.scratch).filter(name => name.startsWith(f.handle.id))).toEqual([])
    expect(existsSync(internal.ledger)).toBe(true)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('M1: synchronous spawn refusal is also durably gone', async () => {
  const f = await fixture()
  f.plan.recipe.live.services[0]!.argv = ['invalid\0command']
  try {
    expect((await f.backend.startLive(f.handle)).ok).toBe(false)
    expect((await f.backend.terminateOwned(f.handle)).ok).toBe(true)
    expect((await f.backend.verifyGone(f.handle)).ok).toBe(true)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('H1: built backend executes large pinned modules and stdin JSON under Node', async () => {
  const f = await fixture()
  try {
    const moduleUrl = pathToFileURL(path.resolve(import.meta.dir, '../../dist/live-host-backend.js')).href
    const program = `import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {HostProcessGroupBackend} from ${JSON.stringify(moduleUrl)};
      const backend=new HostProcessGroupBackend(${JSON.stringify(f.scratch)}),plan=${JSON.stringify(f.plan)},h=await backend.prepare(plan,${JSON.stringify(f.root)});
      try {
        for(const pass of [false,true]) {
          const script='/*'+'pinned'.repeat(100000)+"*/import fs from 'node:fs';console.log(JSON.stringify({version:1,ok:"+pass+"&&JSON.parse(fs.readFileSync(0,'utf8')).services.web.port===${f.plan.recipe.port}}))";
          const result=await backend.check(h,{name:'api',blob:'a'.repeat(40),sha256:createHash('sha256').update(script).digest('hex'),timeoutMs:3000},Buffer.from(script));
          assert.equal(result.ok,pass,JSON.stringify(result));
        }
        assert.equal((await backend.terminateOwned(h)).ok,true);assert.equal((await backend.verifyGone(h)).ok,true);
      } finally {backend.shutdownSync()}`
    const result = spawnSync('node', ['--input-type=module', '--eval', program], { encoding: 'utf8', timeout: 15_000 })
    expect({ status: result.status, stderr: result.stderr, error: result.error?.message }).toMatchObject({ status: 0, stderr: '', error: undefined })
  } finally { await f.backend.cancel(f.handle); rmSync(f.root, { recursive: true, force: true }) }
}, 20_000)
