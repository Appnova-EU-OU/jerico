import { repoPath,runnerNode } from './helpers/duty-rewake-test-runtime.js'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { buildSync } from 'esbuild'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { buildDutyRewakeNotice, runDutyRewakeWaiter } from '../hooks/duty-rewake-waiter.js'

const node=runnerNode()
const session='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const token='a'.repeat(64), fingerprint='b'.repeat(64)
let root='', script=''
beforeAll(()=>{root=realpathSync(mkdtempSync(path.join(tmpdir(),'duty-waiter-test-')));script=path.join(root,'waiter.cjs');buildSync({entryPoints:[repoPath('packages/daemon/src/hooks/duty-rewake-waiter.ts')],bundle:true,platform:'node',format:'cjs',target:'node20',outfile:script})})
afterAll(()=>{if(root)rmSync(root,{recursive:true,force:true})})
type Mode = 'success'|'no_grant'|'wrong_offer'|'wrong_grant'|'trailing'|'overflow'|'partial'|'redirect'|'type'|'hang'|'changed'|'duplicate_key'|'lost_issue'|'wait_stop'|'extra'|'invalid_utf8'|'status_open'|'type_open'
async function setup(mode:Mode) {
  const requests:any[]=[]; let descriptor=''
  const server=createServer((req:IncomingMessage,res:ServerResponse)=>{const chunks:Buffer[]=[];req.on('data',(v:Buffer)=>chunks.push(v));req.on('end',()=>{
    const b=JSON.parse(Buffer.concat(chunks).toString());requests.push({body:b,headers:req.headers,url:req.url})
    const {operation,...base}=b
    if(mode==='hang')return
    if(mode==='status_open'||mode==='type_open'){res.writeHead(mode==='status_open'?403:200,{'content-type':mode==='type_open'?'text/plain':'application/json'});res.flushHeaders();res.write('x');return}
    if(mode==='redirect'){res.writeHead(302,{location:'http://example.invalid/'});res.end();return}
    if(mode==='type'){res.writeHead(200,{'content-type':'text/plain'});res.end('{}');return}
    res.writeHead(200,{'content-type':'application/json'})
    if(mode==='invalid_utf8'){res.end(Buffer.from([0xff]));return}
    if(mode==='partial'){res.write('{"version":1');res.destroy();return}
    if(mode==='overflow'){res.end(' '.repeat(4097));return}
    if(operation==='wait') {
      if(mode==='wait_stop'){res.end(JSON.stringify({version:1,operation:'stop'}));return}
      if(mode==='changed')writeFileSync(descriptor,JSON.stringify({url:'http://127.0.0.1:1/v1/agent-hooks/events',hookToken:'never-use'}),{mode:0o600})
      const offer={...base,operation:'offer',consumerEpoch:'epoch',offerId:'offer',fingerprint,unreadCount:2,...(mode==='wrong_offer'?{sessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'}:{}),...(mode==='extra'?{unexpected:'foreign'}:{})}
      if(mode==='duplicate_key'){const s=JSON.stringify(offer);res.end(s.slice(0,-1)+',"offerId":"offer"}');return}
      res.end(JSON.stringify(offer)+(mode==='trailing'?'x':''));return
    }
    if(mode==='lost_issue'){res.destroy();return}
    if(mode==='no_grant'){res.end(JSON.stringify({version:1,operation:'stop'}));return}
    res.end(JSON.stringify({...base,operation:'emit',...(mode==='wrong_grant'?{offerId:'other'}:{})}))
  })})
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  const port=(server.address() as {port:number}).port;descriptor=path.join(root,`descriptor-${port}.json`)
  writeFileSync(descriptor,JSON.stringify({url:`http://127.0.0.1:${port}/v1/agent-hooks/events`,hookToken:'shared-secret-never-send'}),{mode:0o600})
  const env={BRIDGE_PANEL_ID:'agent',BRIDGE_PANEL_INSTANCE_ID:'9',BRIDGE_SPAWN_ATTEMPT_ID:'spawn-1',BRIDGE_WORKSPACE_ID:'workspace-1',BRIDGE_PROJECT_ID:'project-1',BRIDGE_PANEL_EVENT_TOKEN:token,BRIDGE_DUTY_HOOK_SESSION_ID:session,BRIDGE_HOOK_DESCRIPTOR:descriptor}
  const close=()=>new Promise<void>((resolve,reject)=>{server.closeAllConnections();server.close(e=>e && (e as NodeJS.ErrnoException).code!=='ERR_SERVER_NOT_RUNNING'?reject(e):resolve())})
  return {server,requests,env,close,descriptor}
}
function child(env:Record<string,string>, args=['SessionStart'], stdin=JSON.stringify({hook_event_name:'SessionStart',session_id:session,transcript_path:'SECRET_PATH',last_assistant_message:'SECRET_CONTENT'}), options?:{keepOpen?:boolean;nodeArgs?:string[]}) {
  const proc=spawn(node,[...(options?.nodeArgs??[]),script,...args],{env,stdio:['pipe','pipe','pipe']});let stdout='',stderr=''
  proc.stdout.on('data',b=>stdout+=b.toString());proc.stderr.on('data',b=>stderr+=b.toString())
  proc.stdin.on('error',()=>{});if(options?.keepOpen)proc.stdin.write(stdin);else proc.stdin.end(stdin)
  const result=new Promise<{code:number|null;signal:NodeJS.Signals|null;stdout:string;stderr:string}>(resolve=>proc.once('close',(code,signal)=>resolve({code,signal,stdout,stderr})))
  return {proc,result}
}

describe('real hook helper subprocess and scoped two-stage protocol',()=>{
  test('actual inherited unsafe environment and Node execution flags refuse before any HTTP',async()=>{const h=await setup('success');try{for(const [key,value] of [['BASH_ENV','/unused'],['SHELLOPTS','xtrace'],['PS4','marker'],['NODE_OPTIONS','--no-warnings'],['CLAUDE_CODE_SHELL','/bin/bash'],['CLAUDE_CODE_SHELL_PREFIX','marker']] as const)expect(await child({...h.env,[key]:value}).result).toEqual({code:0,signal:null,stdout:'',stderr:''});expect(await child(h.env,['SessionStart'],JSON.stringify({hook_event_name:'SessionStart',session_id:session}),{nodeArgs:['--no-warnings']}).result).toEqual({code:0,signal:null,stdout:'',stderr:''});expect(h.requests).toHaveLength(0)}finally{await h.close()}})
  test('historical shell startup prefix cannot consume a grant after helper refusal',async()=>{const h=await setup('success');try{const preload=path.join(root,'owned-preload.cjs'),init=path.join(root,'owned-init.sh');writeFileSync(preload,"process.stderr.write('OWNED_PREENTRY_PREFIX\\n')\n",{mode:0o600});writeFileSync(init,`export NODE_OPTIONS='--require ${preload}'\n`,{mode:0o600});const p=spawn('/bin/bash',['-c',`exec '${node}' '${script}' SessionStart`],{env:{...h.env,BASH_ENV:init,PATH:'/usr/bin:/bin'},stdio:['pipe','pipe','pipe']});let out='',err='';p.stdout.on('data',b=>out+=b);p.stderr.on('data',b=>err+=b);p.stdin.on('error',()=>{});p.stdin.end(JSON.stringify({hook_event_name:'SessionStart',session_id:session}));const code=await new Promise<number|null>(resolve=>p.once('close',resolve));expect({code,out,err}).toEqual({code:0,out:'',err:'OWNED_PREENTRY_PREFIX\n'});expect(h.requests).toHaveLength(0)}finally{await h.close()}})
  test('complete matching offer and issue emit only fixed stderr and exit 2',async()=>{const h=await setup('success');try{const out=await child(h.env).result;expect(out).toEqual({code:2,signal:null,stdout:'',stderr:buildDutyRewakeNotice('project-1',2)});expect(h.requests).toHaveLength(2);expect(h.requests.map(x=>x.body.operation)).toEqual(['wait','issue']);expect(h.requests.map(x=>x.body.type)).toEqual(['duty_hook_rewake','duty_hook_rewake']);expect(h.requests[0].headers['x-jerico-event-token']).toBe(token);expect(h.requests[0].headers['x-jerico-hook-token']).toBeUndefined();expect(h.requests[0].url).toBe('/v1/agent-hooks/events');expect(JSON.stringify(h.requests.map(x=>x.body))).not.toContain('SECRET_');expect(h.requests[0].body.waiterId).toBe(h.requests[1].body.waiterId)}finally{await h.close()}})
  test.each(['no_grant','wrong_offer','wrong_grant','trailing','overflow','partial','redirect','type','changed','duplicate_key','lost_issue','wait_stop','extra','invalid_utf8'] as Mode[])('%s never wakes or leaks content',async mode=>{const h=await setup(mode);try{const out=await child(h.env).result;expect(out).toEqual({code:0,signal:null,stdout:'',stderr:''});expect(h.requests.length).toBeLessThanOrEqual(2);if(mode==='lost_issue')expect(h.requests).toHaveLength(2);if(mode==='changed'||mode==='wait_stop')expect(h.requests).toHaveLength(1)}finally{await h.close()}})
  test('Stop hook uses the same two-stage protocol',async()=>{const h=await setup('success');try{const out=await child(h.env,['Stop'],JSON.stringify({hook_event_name:'Stop',session_id:session})).result;expect(out).toEqual({code:2,signal:null,stdout:'',stderr:buildDutyRewakeNotice('project-1',2)});expect(h.requests.map(x=>x.body.event)).toEqual(['Stop','Stop'])}finally{await h.close()}})
  test('bad invocation, event, session and descriptor fail without HTTP',async()=>{const h=await setup('success');try{for(const [args,payload,env] of [[['Other'],'{}',h.env],[['SessionStart'],JSON.stringify({hook_event_name:'Stop',session_id:session}),h.env],[['SessionStart'],JSON.stringify({hook_event_name:'SessionStart',session_id:'wrong'}),h.env],[['SessionStart'],'{}',{...h.env,BRIDGE_DUTY_HOOK_SESSION_ID:''}]] as Array<[string[],string,Record<string,string>]>)expect(await child(env,args,payload).result).toEqual({code:0,signal:null,stdout:'',stderr:''});expect(h.requests).toHaveLength(0)}finally{await h.close()}})
  test('empty or oversized hook input and nonloopback endpoint are silent',async()=>{const h=await setup('success');try{
    expect(await child(h.env,['SessionStart'],'').result).toEqual({code:0,signal:null,stdout:'',stderr:''})
    expect(await child(h.env,['SessionStart'],JSON.stringify({hook_event_name:'SessionStart',session_id:session,extra:'x'.repeat(65537)})).result).toEqual({code:0,signal:null,stdout:'',stderr:''})
    writeFileSync(h.descriptor,JSON.stringify({url:'http://localhost:1234/v1/agent-hooks/events',hookToken:'never-use'}),{mode:0o600})
    expect(await child(h.env).result).toEqual({code:0,signal:null,stdout:'',stderr:''});expect(h.requests).toHaveLength(0)
  }finally{await h.close()}})
  test('signal and stdin EOF timeout terminate silently',async()=>{const h=await setup('hang');try{const c=child(h.env);const end=Date.now()+2000;while(!h.requests.length&&Date.now()<end)await new Promise(r=>setTimeout(r,10));expect(h.requests).toHaveLength(1);c.proc.kill('SIGTERM');expect(await c.result).toEqual({code:0,signal:null,stdout:'',stderr:''});const pending=child(h.env,['SessionStart'],'{',{keepOpen:true});expect(await pending.result).toEqual({code:0,signal:null,stdout:'',stderr:''})}finally{await h.close()}},5000)
  test('partial stderr failure is not retried or reported as exit 2',async()=>{const h=await setup('success');try{const stream=new PassThrough();stream.end(JSON.stringify({hook_event_name:'SessionStart',session_id:session}));let writes=0;const code=await runDutyRewakeWaiter('SessionStart',{input:stream,env:h.env,signal:new AbortController().signal,write:b=>{writes++;return b.length-1},helperTimeoutMs:1000});expect(code).toBe(0);expect(writes).toBe(1);expect(h.requests).toHaveLength(2)}finally{await h.close()}})
  test('bounded wait timeout is silent and has no retry',async()=>{const h=await setup('hang');try{const stream=new PassThrough();stream.end(JSON.stringify({hook_event_name:'SessionStart',session_id:session}));let writes=0;const code=await runDutyRewakeWaiter('SessionStart',{input:stream,env:h.env,signal:new AbortController().signal,write:()=>{writes++;return 0},helperTimeoutMs:40});expect(code).toBe(0);expect(writes).toBe(0);expect(h.requests).toHaveLength(1)}finally{await h.close()}})
  test.each(['status_open','type_open'] as Mode[])('%s closes a rejected HTTP response without waiting for EOF',async mode=>{
    const h=await setup(mode); const c=child(h.env)
    let timer:ReturnType<typeof setTimeout>|undefined
    try {
      const result=await Promise.race([c.result,new Promise<'timeout'>(resolve=>{timer=setTimeout(()=>resolve('timeout'),1200)})])
      expect(result).toEqual({code:0,signal:null,stdout:'',stderr:''})
      expect(h.requests).toHaveLength(1)
    } finally { if(timer)clearTimeout(timer);if(c.proc.exitCode===null){c.proc.kill('SIGTERM');await h.close();await c.result}else await h.close() }
  },4000)
})
