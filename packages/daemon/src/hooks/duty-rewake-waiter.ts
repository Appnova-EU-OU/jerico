import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { safeDutyHookEnvironment } from './duty-rewake-env.js'

const ROUTE = '/v1/agent-hooks/events'
const INPUT_LIMIT = 64 * 1024
const BODY_LIMIT = 4096
const INPUT_TIMEOUT_MS = 2_000
const HELPER_TIMEOUT_MS = 89_970_000
const ISSUE_TIMEOUT_MS = 5_000
const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(v)
const opaque = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v)
const session = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v)
const keys = (v: Record<string, unknown>, expected: readonly string[]) => Object.keys(v).sort().join(',') === [...expected].sort().join(',')
type Base = { type: 'duty_hook_rewake'; version: 1; agentId: string; panelInstanceId: number; spawnAttemptId: string; workspaceId: string; projectId: string; sessionId: string; event: 'SessionStart' | 'Stop'; waiterId: string }
type Offer = Base & { operation: 'offer'; consumerEpoch: string; offerId: string; fingerprint: string; unreadCount: number }
const baseKeys = ['type','version','agentId','panelInstanceId','spawnAttemptId','workspaceId','projectId','sessionId','event','waiterId'] as const
const offerKeys = [...baseKeys,'operation','consumerEpoch','offerId','fingerprint','unreadCount'] as const

/** Read only the canonical URL field; descriptor hookToken is never used. */
function endpoint(descriptorPath: string): string | undefined {
  try {
    if (!path.isAbsolute(descriptorPath) || typeof process.getuid !== 'function') return undefined
    const stat = lstatSync(descriptorPath), parent = lstatSync(path.dirname(descriptorPath))
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0 || stat.size > BODY_LIMIT || !parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== process.getuid() || (parent.mode & 0o022) !== 0 || realpathSync(descriptorPath) !== descriptorPath) return undefined
    const contents: unknown = JSON.parse(readFileSync(descriptorPath, 'utf8'))
    if (!contents || typeof contents !== 'object' || Array.isArray(contents)) return undefined
    const value = (contents as Record<string, unknown>).url
    if (typeof value !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/v1\/agent-hooks\/events$/.test(value)) return undefined
    const u = new URL(value)
    if (u.href !== value || Number(u.port) > 65535 || u.pathname !== ROUTE) return undefined
    return value
  } catch { return undefined }
}
function input(stream: Readable, timeout: number, signal: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let chunks: Buffer[] = [], size = 0, done = false
    const finish = (result?: unknown, error = false) => { if (done) return; done = true; clearTimeout(timer); signal.removeEventListener('abort', aborted); stream.removeListener('data', data); stream.removeListener('end', end); stream.removeListener('error', failed); stream.pause(); if (error) reject(new Error('input_invalid')); else resolve(result) }
    const aborted = () => finish(undefined,true)
    const failed = () => finish(undefined,true)
    const data = (chunk: Buffer | string) => { const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); size += b.length; if (size > INPUT_LIMIT) { finish(undefined,true); return }; chunks.push(b) }
    const end = () => { try { const text = new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)); chunks = []; finish(JSON.parse(text)) } catch { finish(undefined,true) } }
    const timer = setTimeout(failed,timeout)
    signal.addEventListener('abort',aborted,{once:true}); stream.on('data',data); stream.once('end',end); stream.once('error',failed)
    if (signal.aborted) aborted()
  })
}
function request(url: string, body: object, token: string, agentId: string, instance: number, signal: AbortSignal, timeout: number): Promise<Record<string, unknown>> {
  return new Promise((resolve,reject) => {
    let settled=false
    let req: http.ClientRequest | undefined, response: http.IncomingMessage | undefined, timer: ReturnType<typeof setTimeout> | undefined
    const fail=()=>{ if (!settled) { settled=true; clearTimeout(timer); response?.destroy(); req?.destroy(); reject(new Error('request_failed')) } }
    req=http.request(url,{ method:'POST', agent:false, headers:{ 'content-type':'application/json', 'x-jerico-hook-source':'process', 'x-jerico-hook-pid':String(process.pid), 'x-jerico-hook-protocol':'jerico-agent-hook', 'x-jerico-hook-protocol-version':'1', 'x-jerico-agent-id':agentId, 'x-jerico-panel-instance-id':String(instance), 'x-jerico-event-token':token }, signal },res=>{
      response=res
      let size=0; const chunks: Buffer[]=[]
      if (res.statusCode!==200 || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(String(res.headers['content-type'] ?? ''))) { fail(); return }
      res.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>BODY_LIMIT){fail();return};chunks.push(chunk)})
      res.on('aborted',fail);res.on('error',fail)
      res.on('end',()=>{if(settled)return; try {if(!res.complete)throw Error();const text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));const value: unknown=JSON.parse(text);if(!value||typeof value!=='object'||Array.isArray(value)||JSON.stringify(value)!==text)throw Error();settled=true;clearTimeout(timer);resolve(value as Record<string,unknown>)}catch{fail()}})
    })
    timer=setTimeout(fail,timeout)
    req.on('error',fail); req.end(JSON.stringify(body))
  })
}
function sameBase(value: Record<string,unknown>, base: Base): boolean { return baseKeys.every(k => value[k] === base[k]) }
function isOffer(value: Record<string,unknown>, base: Base): value is Offer {
  return keys(value,offerKeys) && value.operation==='offer' && sameBase(value,base) && id(value.consumerEpoch) && id(value.offerId) && typeof value.fingerprint==='string' && /^[a-f0-9]{64}$/.test(value.fingerprint) && Number.isSafeInteger(value.unreadCount) && (value.unreadCount as number)>0 && (value.unreadCount as number)<=1_000_000
}
function isGrant(value: Record<string,unknown>, offer: Offer): boolean {
  return keys(value,offerKeys) && value.operation==='emit' && offerKeys.filter(k=>k!=='operation').every(k=>value[k]===offer[k])
}
export function buildDutyRewakeNotice(projectId: string, count: number): string {
  return `[Duty inbox] Project ${projectId} has ${count} unread result(s). Use bridge_duty_inbox to list and get details; explicitly ACK reviewed results. This is a notification only; do not start work from it.\n`
}
export type WaiterDependencies = { input: Readable; env: NodeJS.ProcessEnv; write: (bytes: Buffer) => number; signal: AbortSignal; execArgv?:readonly string[]; inputTimeoutMs?: number; helperTimeoutMs?: number; issueTimeoutMs?: number }
/** Every rejected branch returns zero, without logging or writing provider data. */
export async function runDutyRewakeWaiter(operation: string | undefined, deps: WaiterDependencies): Promise<0 | 2> {
  if(!safeDutyHookEnvironment(deps.env)||(deps.execArgv??process.execArgv).length!==0)return 0
  if (operation !== 'SessionStart' && operation !== 'Stop') return 0
  const e=deps.env, agentId=e.BRIDGE_PANEL_ID, spawnAttemptId=e.BRIDGE_SPAWN_ATTEMPT_ID, workspaceId=e.BRIDGE_WORKSPACE_ID, projectId=e.BRIDGE_PROJECT_ID, token=e.BRIDGE_PANEL_EVENT_TOKEN, expectedSession=e.BRIDGE_DUTY_HOOK_SESSION_ID, descriptor=e.BRIDGE_HOOK_DESCRIPTOR, instanceText=e.BRIDGE_PANEL_INSTANCE_ID
  if (!id(agentId)||!id(spawnAttemptId)||!id(workspaceId)||!opaque(projectId)||projectId==='workspace'||!token||!/^[a-f0-9]{64}$/.test(token)||!session(expectedSession)||!descriptor||!instanceText||!/^(?:0|[1-9][0-9]{0,14})$/.test(instanceText)) return 0
  const panelInstanceId=Number(instanceText);if(!Number.isSafeInteger(panelInstanceId))return 0
  const url=endpoint(descriptor);if(!url)return 0
  const controller=new AbortController(), external=()=>controller.abort();deps.signal.addEventListener('abort',external,{once:true});if(deps.signal.aborted)controller.abort()
  const deadline=setTimeout(()=>controller.abort(),deps.helperTimeoutMs ?? HELPER_TIMEOUT_MS)
  try {
    const parsed=await input(deps.input,deps.inputTimeoutMs ?? INPUT_TIMEOUT_MS,controller.signal)
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return 0
    const hook=parsed as Record<string,unknown>
    if(hook.hook_event_name!==operation||hook.session_id!==expectedSession||controller.signal.aborted)return 0
    const base:Base={type:'duty_hook_rewake',version:1,agentId,panelInstanceId,spawnAttemptId,workspaceId,projectId,sessionId:expectedSession,event:operation,waiterId:randomUUID()}
    const offer=await request(url,{...base,operation:'wait'},token,agentId,panelInstanceId,controller.signal,deps.helperTimeoutMs ?? HELPER_TIMEOUT_MS)
    if(!isOffer(offer,base)||controller.signal.aborted||endpoint(descriptor)!==url)return 0
    const grant=await request(url,{...offer,operation:'issue'},token,agentId,panelInstanceId,controller.signal,deps.issueTimeoutMs ?? ISSUE_TIMEOUT_MS)
    if(!isGrant(grant,offer)||controller.signal.aborted||endpoint(descriptor)!==url)return 0
    const notice=Buffer.from(buildDutyRewakeNotice(projectId,offer.unreadCount),'utf8');if(notice.length>512)return 0
    try { return deps.write(notice)===notice.length ? 2 : 0 } catch { return 0 }
  } catch { return 0 } finally {controller.abort();clearTimeout(deadline);deps.signal.removeEventListener('abort',external)}
}

if (require.main === module) {
  const controller=new AbortController();const stop=()=>controller.abort()
  process.once('SIGTERM',stop);process.once('SIGINT',stop);process.once('SIGHUP',stop)
  void runDutyRewakeWaiter(process.argv.length===3?process.argv[2]:undefined,{ input:process.stdin,env:process.env,write:bytes=>require('node:fs').writeSync(2,bytes),signal:controller.signal }).then(code=>{process.exitCode=code},()=>{process.exitCode=0})
}
