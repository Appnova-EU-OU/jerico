import { runnerNode } from './helpers/duty-rewake-test-runtime.js'
import { expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseHookPeerLsof, readHookProcess, resolveHookPeer } from '../hooks/duty-rewake-peer.js'

test('only an exact outgoing lsof tuple is selected',()=>{
  const input='p123\ncnode\nu501\nn127.0.0.1:44000->127.0.0.1:3101\np456\nu501\nn127.0.0.1:3101->127.0.0.1:44000\n'
  expect(parseHookPeerLsof(input,44000,3101)).toEqual([{pid:123,uid:501}])
  expect(parseHookPeerLsof(input,44001,3101)).toEqual([])
})
type PeerChange = 'good' | 'pid' | 'start' | 'helper' | 'event' | 'host'
for (const change of ['good', 'pid', 'start', 'helper', 'event', 'host'] as const) {
 test(`real own Node child socket: ${change}`, async () => {
  if (process.platform !== 'darwin') return
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'duty-peer-test-')))
  const file = path.join(dir, 'child.cjs'), node = runnerNode()
  writeFileSync(file, "require('node:http').get(process.env.TEST_URL,r=>r.resume()).on('error',()=>process.exitCode=1);", { mode: 0o600 })
  const host = await readHookProcess(process.pid); expect(host).toBeDefined()
  let child: ReturnType<typeof spawn> | undefined
  let good: unknown, bad: unknown, failure: unknown, output = ''
  const server = createServer((req, res) => { void (async () => {
    const expectation = { claimedPid: child!.pid!, host: { pid: host!.pid, uid: host!.uid, start: host!.start }, runtimePath: node, helperPath: file, event: 'SessionStart' as const }
    good = await resolveHookPeer(req.socket, expectation)
    if (change !== 'good') {
      const changed = change === 'pid' ? { ...expectation, claimedPid: expectation.claimedPid + 1 }
        : change === 'start' ? { ...expectation, host: { ...expectation.host, start: 'not-the-start' } }
        : change === 'helper' ? { ...expectation, helperPath: file + '-foreign' }
        : change === 'event' ? { ...expectation, event: 'Stop' as const }
        : { ...expectation, host: { ...expectation.host, pid: child!.pid! } }
      bad = await resolveHookPeer(req.socket, changed)
    }
  })().catch(error => { failure = error }).finally(() => res.end()) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const port = (server.address() as { port: number }).port
    child = spawn(node, [file, 'SessionStart'], { env: { TEST_URL: `http://127.0.0.1:${port}/` }, stdio: ['ignore', 'pipe', 'ignore'] })
    child.stdout!.on('data', chunk => { output += chunk.toString() })
    const exit = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => { child!.kill('SIGTERM'); reject(new Error('owned_child_timeout')) }, 10000)
      child!.once('error', error => { clearTimeout(timer); reject(error) })
      child!.once('close', code => { clearTimeout(timer); resolve(code) })
    })
    if (failure) throw failure
    expect(exit).toBe(0)
    if (change === 'good') expect(output).toBe('')
    expect(good).toMatchObject({ pid: child.pid, uid: process.getuid!() })
    if (change !== 'good') expect(bad).toBeUndefined()
    expect(await readHookProcess(child.pid!)).toBeUndefined()
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = new Promise<void>(resolve => child!.once('close', () => resolve()))
      child.kill('SIGKILL'); await closed
    }
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  }
 }, 15000)
}

test('intermediate shell parent is refused even when helper argv and socket match',async()=>{
  if(process.platform!=='darwin')return
  const dir=realpathSync(mkdtempSync(path.join(tmpdir(),'duty-peer-shell-'))),file=path.join(dir,'child.cjs'),node=runnerNode()
  writeFileSync(file,"require('node:http').get(process.env.TEST_URL,{headers:{'x-owned-pid':String(process.pid)}},r=>r.resume()).on('error',()=>{});",{mode:0o600})
  const host=await readHookProcess(process.pid);expect(host).toBeDefined();let peer:unknown='not-called',claimed=0
  const server=createServer((req,res)=>{void(async()=>{claimed=Number(req.headers['x-owned-pid']);peer=await resolveHookPeer(req.socket,{claimedPid:claimed,host:{pid:host!.pid,uid:host!.uid,start:host!.start},runtimePath:node,helperPath:file,event:'SessionStart'});res.end('{}')})()})
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const port=(server.address() as {port:number}).port
  try{const child=spawn('/bin/bash',['-c',`'${node}' '${file}' SessionStart; :`],{env:{TEST_URL:`http://127.0.0.1:${port}/`,PATH:'/usr/bin:/bin'},stdio:['ignore','pipe','pipe']});const code=await new Promise<number|null>((resolve,reject)=>{const timer=setTimeout(()=>{child.kill('SIGTERM');reject(Error('owned_shell_timeout'))},5000);child.once('close',c=>{clearTimeout(timer);resolve(c)})});expect(code).toBe(0);expect(claimed).toBeGreaterThan(1);expect(peer).toBeUndefined()}
  finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(dir,{recursive:true,force:true})}
},10000)
