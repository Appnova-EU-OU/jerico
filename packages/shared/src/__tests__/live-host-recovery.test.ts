import { expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { HostProcessGroupBackend } from '../live-host-backend.js'

const waitFor = async (predicate: () => boolean) => { for (let i = 0; i < 200; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 25)) } throw new Error('fixture timed out') }
test('recovery fences a plain step left running by a killed controller', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'live-recovery-')), scratch = path.join(root, 'scratch'); mkdirSync(scratch)
  const listener = net.createServer(); await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve))
  const port = (listener.address() as net.AddressInfo).port; await new Promise<void>(resolve => listener.close(() => resolve()))
  const backendPath = process.env.JERICO_TEST_BACKEND || path.resolve(import.meta.dir, '../../dist/live-host-backend.js')
  const marker = path.join(root, 'step.pid'), handleFile = path.join(root, 'handle')
  writeFileSync(path.join(root, 'step.mjs'), "import {writeFileSync} from 'node:fs';writeFileSync('step.pid',String(process.pid));setInterval(()=>{},1000)\n")
  const program = `import {HostProcessGroupBackend} from ${JSON.stringify(pathToFileURL(backendPath).href)};import {writeFileSync} from 'node:fs';const backend=new HostProcessGroupBackend(${JSON.stringify(scratch)});const plan={recipe:{version:2,profile:'smoke',port:${port},steps:[{name:'long',run:'exec node step.mjs'}],live:{services:[{name:'web',argv:['node','service.mjs'],cwd:'.',port:${port},env:{}}],ready:{kind:'tcp',service:'web',timeoutMs:100},checks:[{name:'api',blob:'a'.repeat(40),sha256:'b'.repeat(64),timeoutMs:100}],timeouts:{startMs:1000,readyMs:1000,checksMs:1000,teardownMs:1000}}},recipeDigest:'a'.repeat(64),stageDigest:'b'.repeat(64),runnerDigest:'c'.repeat(64),baseSha:'d'.repeat(40),headSha:'e'.repeat(40)};const h=await backend.prepare(plan,${JSON.stringify(root)});writeFileSync(${JSON.stringify(handleFile)},h.id);await backend.runStep(h,plan.recipe.steps[0],60000);`
  const controller = spawn('node', ['--input-type=module', '-e', program], { stdio: 'ignore' })
  let stepPid = 0
  try {
    await waitFor(() => existsSync(marker) && existsSync(handleFile))
    stepPid = Number(readFileSync(marker, 'utf8'))
    const id = readFileSync(handleFile, 'utf8')
    controller.kill('SIGKILL'); await new Promise(resolve => controller.once('exit', resolve))
    const recovery = new HostProcessGroupBackend(scratch)
    const obs = await recovery.recover(id)
    expect(obs).toMatchObject([{ phase: 'gone', ok: true, detail: 'recovered after interruption' }])
    let alive = true; try { process.kill(-stepPid, 0) } catch { alive = false }
    expect(alive).toBe(false)
    for (const suffix of ['home', 'tmp', 'check-home', 'check-tmp']) expect(existsSync(path.join(scratch, `${id}-${suffix}`))).toBe(false)
  } finally {
    if (controller.exitCode === null && controller.signalCode === null) controller.kill('SIGKILL')
    if (stepPid) { try { process.kill(-stepPid, 'SIGKILL') } catch {} }
    rmSync(root, { recursive: true, force: true })
  }
}, 20_000)
test('step output is bounded and scrubbed while its digest covers all bytes', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'live-output-')), scratch = path.join(root, 'scratch'); mkdirSync(scratch)
  const socket = net.createServer(); await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve)); const port = (socket.address() as net.AddressInfo).port; await new Promise<void>(resolve => socket.close(() => resolve()))
  const backend = new HostProcessGroupBackend(scratch)
  const step = { name: 'output', run: `node -e 'process.stdout.write("a".repeat(5000)+"\\n"+process.cwd())'` }
  const plan = { recipe: { profile: 'smoke', port, steps: [step], live: { services: [{ name: 'web', argv: ['node', 'service.mjs'], cwd: '.', port, env: {} }], ready: { kind: 'tcp', service: 'web', timeoutMs: 100 }, checks: [{ name: 'api', blob: 'a'.repeat(40), sha256: 'b'.repeat(64), timeoutMs: 100 }], timeouts: { startMs: 1000, readyMs: 1000, checksMs: 1000, teardownMs: 1000 } } }, headSha: 'e'.repeat(40) }
  const handle = await backend.prepare(plan as never, root)
  try {
    const result = await backend.runStep(handle, step, 5000)
    const { createHash } = await import('node:crypto')
    expect(result.status).toBe('pass')
    expect(result.output.truncated).toBe(true)
    expect(Buffer.byteLength(result.output.excerpt)).toBeLessThanOrEqual(4096)
    expect(result.output.excerpt).not.toContain(root)
    expect(result.output.excerpt).toContain('<worktree>')
    expect(result.output.sha256).toBe(createHash('sha256').update('a'.repeat(5000) + '\n' + realpathSync(root)).digest('hex'))
    expect(await backend.check(handle, { name: 'api', blob: 'a'.repeat(40), sha256: '0'.repeat(64), timeoutMs: 1000 }, Buffer.from('console.log(1)'))).toMatchObject({ phase: 'check', ok: false, detail: 'pinned check digest mismatch' })
  } finally { await backend.cancel(handle); rmSync(root, { recursive: true, force: true }) }
}, 20_000)
test('a detached child holding step pipes cannot defeat the step timeout', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'live-timeout-')), scratch = path.join(root, 'scratch'); mkdirSync(scratch)
  const socket = net.createServer(); await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve)); const port = (socket.address() as net.AddressInfo).port; await new Promise<void>(resolve => socket.close(() => resolve()))
  const backend = new HostProcessGroupBackend(scratch), marker = path.join(root, 'escaped.pid')
  writeFileSync(path.join(root, 'escape.mjs'), "import {spawn} from 'node:child_process';import {writeFileSync} from 'node:fs';const child=spawn('node',['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'inherit'});writeFileSync('escaped.pid',String(child.pid));child.unref()\n")
  const step = { name: 'escape', run: 'exec node escape.mjs' }
  const plan = { recipe: { profile: 'smoke', port, steps: [step], live: { services: [{ name: 'web', argv: ['node', 'service.mjs'], cwd: '.', port, env: {} }], ready: { kind: 'tcp', service: 'web', timeoutMs: 100 }, checks: [{ name: 'api', blob: 'a'.repeat(40), sha256: 'b'.repeat(64), timeoutMs: 100 }], timeouts: { startMs: 1000, readyMs: 1000, checksMs: 1000, teardownMs: 1000 } } }, headSha: 'e'.repeat(40) }
  const handle = await backend.prepare(plan as never, root)
  try {
    const run = backend.runStep(handle, step, 300)
    const result = await Promise.race([run, new Promise<null>(resolve => setTimeout(() => resolve(null), 2000))])
    expect(result?.status).toBe('timeout')
  } finally {
    if (existsSync(marker)) { try { process.kill(-Number(readFileSync(marker, 'utf8')), 'SIGKILL') } catch {} }
    await backend.cancel(handle); rmSync(root, { recursive: true, force: true })
  }
}, 10_000)
test('termination refuses a group whose recorded identity no longer matches', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'live-identity-')), scratch = path.join(root, 'scratch'); mkdirSync(scratch)
  const socket = net.createServer(); await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve)); const port = (socket.address() as net.AddressInfo).port; await new Promise<void>(resolve => socket.close(() => resolve()))
  const backend = new HostProcessGroupBackend(scratch)
  const plan = { recipe: { profile: 'smoke', port, live: { services: [{ name: 'web', argv: ['node', 'service.mjs'], cwd: '.', port, env: {} }], timeouts: { teardownMs: 300 } } }, headSha: 'e'.repeat(40) }
  const handle = await backend.prepare(plan as never, root)
  const unrelated = spawn('node', ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' })
  await new Promise<void>((resolve, reject) => { unrelated.once('spawn', resolve); unrelated.once('error', reject) })
  const internal = handle as unknown as { entries: Array<Record<string, unknown>>; ledger: string }
  internal.entries.push({ kind: 'service', name: 'old', state: 'running', pid: unrelated.pid, identity: 'not-the-recorded-process' })
  try {
    const result = await backend.terminateOwned(handle)
    expect(result.ok).toBe(false)
    expect(() => process.kill(unrelated.pid!, 0)).not.toThrow()
  } finally {
    if (unrelated.pid) { try { process.kill(-unrelated.pid, 'SIGKILL') } catch {} }
    internal.entries.length = 0
    await backend.cancel(handle); rmSync(root, { recursive: true, force: true })
  }
}, 10_000)
