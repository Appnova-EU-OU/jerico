import { repoPath,runnerNode } from './helpers/duty-rewake-test-runtime.js'
import { expect, test } from 'bun:test'
import { spawn, spawnSync } from 'node:child_process'
import { build } from 'esbuild'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'

test('real runner Node factory, installed helper and scoped receiver control',async()=>{
  if(process.platform!=='darwin')return
  const root=realpathSync(mkdtempSync(path.join(tmpdir(),'duty-h3-node-'))),entry=path.join(root,'index.js'),helper=path.join(root,'duty-rewake-waiter.cjs')
  try {
    // Exercise the shipping build into an empty owned installation; never rely
    // on an ignored dist helper from a previous local build.
    expect(existsSync(repoPath('packages/inspect-runtime/dist/jerico-inspect.js'))).toBe(true)
    const buildResult=spawnSync(runnerNode(),['scripts/build.mjs'],{cwd:repoPath('packages/daemon'),env:{...process.env,JERICO_DAEMON_BUILD_OUT:root,PATH:path.dirname(runnerNode())+':/usr/bin:/bin:/usr/sbin:/sbin'},encoding:'utf8',timeout:30000})
    expect({status:buildResult.status,error:buildResult.error?.message}).toEqual({status:0,error:undefined});expect(existsSync(helper)).toBe(true)
    expect(readFileSync(helper)).toEqual(readFileSync(repoPath('packages/daemon/dist/duty-rewake-waiter.cjs')))
    const fakePty={name:'owned-fake-pty',setup(b:any){b.onResolve({filter:/^node-pty$/},()=>({path:'fake',namespace:'owned-test'}));b.onLoad({filter:/.*/,namespace:'owned-test'},()=>({loader:'js',contents:`const {EventEmitter}=require('node:events');exports.spawn=(_binary,args,opts)=>{const p=new EventEmitter();p.pid=process.pid;p.write=v=>globalThis.__fakePtySpawn.writes.push(v);p.resize=()=>{};p.kill=()=>{};p.destroy=()=>{};p.onData=fn=>p.on('data',fn);p.onExit=fn=>p.on('exit',fn);globalThis.__fakePtySpawn={args,env:opts.env,writes:[]};return p}`}) )}}
    await build({entryPoints:[repoPath('packages/daemon/src/__fixtures__/duty-rewake-node-control.ts')],bundle:true,platform:'node',format:'cjs',target:'node20',outfile:entry,plugins:[fakePty],external:['better-sqlite3','bun:sqlite']})
    const child=spawn(runnerNode(),[entry],{env:{HOME:root,TMPDIR:root,BRIDGE_PROFILE:'h3-node',PATH:'/usr/bin:/bin'},stdio:['ignore','pipe','pipe']});let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b)
    const code=await new Promise<number|null>((resolve,reject)=>{const timer=setTimeout(()=>{child.kill('SIGTERM');reject(Error('owned_node_control_timeout'))},12000);child.once('close',c=>{clearTimeout(timer);resolve(c)})})
    expect({code,err}).toEqual({code:0,err:''});expect(out).toContain('NODE_FACTORY_RECEIVER_CONTROL_OK')
  } finally {rmSync(root,{recursive:true,force:true})}
},20000)
