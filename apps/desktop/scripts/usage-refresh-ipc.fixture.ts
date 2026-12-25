import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import vm from 'node:vm'
const code=fs.readFileSync('apps/desktop/src/main/ipc-handlers.ts','utf8')
const from=code.indexOf("  ipcMain.handle('usage:refresh'")
const to=code.indexOf("  ipcMain.handle('usage:detail'",from)
const relevant=code.slice(from,to)
assert(relevant.includes('refreshProtocol'))
let status=200, body:unknown={ok:true,refreshProtocol:1}, published:{state:string,usage:any,foreign?:boolean}={state:'green',usage:[{agent:'codex'}]}
let requests=0,tokenPresent=true,delay=0
const timeouts:number[]=[]
const fixture=http.createServer((req,res)=>{
 requests++
 assert.equal(req.method,'POST')
 assert.match(req.url??'',/\/usage\/(refresh|background-auth\/enable)\?token=fixture-local-control/)
 if(status===0)return
 setTimeout(()=>{ res.writeHead(status,{'content-type':'application/json'}); res.end(JSON.stringify(body)) },delay)
})
await new Promise<void>(resolve=>fixture.listen(0,'127.0.0.1',resolve))
const getHealthPort=()=>(fixture.address() as import('node:net').AddressInfo).port
const handlers:Record<string,(...args:any[])=>Promise<any>>={}
try {
 const scaledHttp={request:(options:any,cb:any)=>{timeouts.push(options.timeout); return http.request({...options,timeout:options.timeout/1000},cb)}}
 const context={http:scaledHttp,ipcMain:{handle:(channel:string,fn:(...args:any[])=>Promise<any>)=>{handlers[channel]=fn}},fs:{readFileSync:()=>JSON.stringify({shutdownToken:tokenPresent?'fixture-local-control':''})},getLockPath:()=>'/unused',getHealthPort,pollOnce:async()=>published}
 const constants=code.match(/const USAGE_REFRESH_TIMEOUT_MS = [\d_]+/ )![0]+'\n'+code.match(/const USAGE_BACKGROUND_AUTH_TIMEOUT_MS = [\d_]+/ )![0]+'\n'
 vm.runInNewContext(new Bun.Transpiler({loader:'ts'}).transformSync(constants+relevant),context)
 const value=async()=>JSON.parse(JSON.stringify(await handlers['usage:refresh']!()))
 assert.deepEqual(await value(),{usage:[{agent:'codex'}],daemonReachable:true,refreshStatus:'completed'})
 assert.equal(timeouts.at(-1),150_000)
 delay=60 // scaled time: 60s exceeds the old 30s bound, below 150s
 assert.equal((await value()).refreshStatus,'completed')
 delay=0
 assert.equal(await handlers['usage:background-auth']!(null,'enable'),true)
 assert.equal(timeouts.at(-1),30_000)
 body={ok:true}
 assert.equal((await value()).refreshStatus,'unverified')
 body={ok:false,refreshProtocol:1}
 assert.equal((await value()).refreshStatus,'failed')
 status=403
 assert.equal((await value()).refreshStatus,'rejected')
 status=500
 assert.equal((await value()).refreshStatus,'failed')
 status=0
 assert.equal((await value()).refreshStatus,'timed_out')
 assert.equal(requests,8)
 tokenPresent=false
 published={state:'green',usage:[{agent:'different-profile'}],foreign:true}
 const foreign=await value()
 assert.equal(foreign.refreshStatus,'rejected')
 assert.equal(foreign.usage,null)
 assert.equal(requests,8)
 console.log(JSON.stringify({actualDesktopIpcHandler:true,accepted:true,legacyUnverified:true,daemonRejected:true,serverError:true,timeout:true,foreignCacheHidden:true,noRequestWithoutToken:true}))
}finally{fixture.closeAllConnections();await new Promise(r=>fixture.close(r))}
