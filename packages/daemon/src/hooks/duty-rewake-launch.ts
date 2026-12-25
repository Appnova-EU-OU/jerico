import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import type { BridgeConfig } from '../config.js'
import type { PtyManager, PtyGenerationReservation } from '../pty/manager.js'
import type { SpawnAttemptId } from '../shared/types.js'
import { CLAUDE_FLAG_SETTINGS } from '../pty/agents.js'
import type { DutyRewakeRuntime } from './duty-rewake-runtime.js'
import { safeDutyHookEnvironment, unsafeDutyHookKey } from './duty-rewake-env.js'

const safeId=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(value)
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const unsafeArg=/^(?:-p$|--print(?:$|=)|--input-format(?:$|=)|--output-format(?:$|=)|--sdk-url(?:$|=)|--debug(?:$|=|-)|-d$|--verbose(?:$|=)|--dangerously-load-development-channels(?:$|=))/i
/** Inspect only documented local settings, without logging contents or paths. */
export function safeDutyHookSettings(env:NodeJS.ProcessEnv,cwd:string,managedRoot='/Library/Application Support/ClaudeCode'):boolean {
  try {
    const home=env.HOME,config=env.CLAUDE_CONFIG_DIR|| (home?path.join(home,'.claude'):undefined)
    if(!home||!config||!path.isAbsolute(home)||!path.isAbsolute(config)||!path.isAbsolute(cwd)||!statSync(cwd).isDirectory())return false
    const dropin=path.join(managedRoot,'managed-settings.d')
    try { lstatSync(dropin);return false } catch(e) { if((e as NodeJS.ErrnoException).code!=='ENOENT')return false }
    for(const file of [path.join(config,'settings.json'),path.join(cwd,'.claude','settings.json'),path.join(cwd,'.claude','settings.local.json'),path.join(managedRoot,'managed-settings.json')]) {
      let fd:number|undefined
      try {
        fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
        const before=fstatSync(fd);if(!before.isFile()||(before.mode&0o444)===0||before.size>65536)return false
        const buffer=Buffer.alloc(65537),length=readSync(fd,buffer,0,buffer.length,0),after=fstatSync(fd),named=lstatSync(file)
        if(length>65536||named.isSymbolicLink()||named.dev!==before.dev||named.ino!==before.ino||after.size!==before.size||after.mtimeMs!==before.mtimeMs||length!==before.size)return false
        const parsed:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,length)))
        if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return false
        const entries=(parsed as Record<string,unknown>).env
        if(entries!==undefined){if(!entries||typeof entries!=='object'||Array.isArray(entries)||!Object.values(entries).every(v=>typeof v==='string')||Object.keys(entries).some(unsafeDutyHookKey))return false}
      } catch(e) {if((e as NodeJS.ErrnoException).code!=='ENOENT')return false} finally {if(fd!==undefined)closeSync(fd)}
    }
    return true
  }catch{return false}
}
function ownedRegular(file:string):string|undefined {
  try { const stat=lstatSync(file);const uid=process.getuid?.();if(!path.isAbsolute(file)||!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o022)!==0||uid===undefined||(stat.uid!==uid&&stat.uid!==0)||realpathSync(file)!==file||/[\s\x00-\x1f]/.test(file))return;return file } catch{return}
}
export type DutyRewakeSkipReason = 'ineligible' | 'settings_ineligible' | 'credential_invalid' | 'runtime_unsupported' | 'entry_missing' | 'entry_unsafe' | 'files_unsafe' | 'files_resolution_failed' | 'arguments_invalid' | 'reservation_unavailable' | 'preparation_failed' | 'retirement_pending'
type OnSkip = (reason:DutyRewakeSkipReason)=>void
export function resolveDutyRewakeFiles(onSkip?:OnSkip):{runtimePath:string;helperPath:string}|undefined {
  const skip=(reason:DutyRewakeSkipReason):undefined=>{try{onSkip?.(reason)}catch{};return undefined}
  if(process.platform!=='darwin'||process.release.name!=='node'||process.versions.bun||(process as any).pkg)return skip('runtime_unsupported')
  try {
    if(!process.argv[1]||!path.isAbsolute(process.argv[1]))return skip('entry_missing')
    const entry=ownedRegular(realpathSync(process.argv[1]));const runtime=ownedRegular(realpathSync(process.execPath));if(!entry)return skip('entry_unsafe')
    const helper=ownedRegular(path.join(path.dirname(entry),'duty-rewake-waiter.cjs'))
    return runtime&&helper?{runtimePath:runtime,helperPath:helper}:skip('files_unsafe')
  }catch{return skip('files_resolution_failed')}
}
/** The credential arrives over the authenticated daemon connection; its payload
 * is routing metadata, not a local signature verification or authorization. */
function credentialOwner(token:string,daemonId:string,agentId:string,attempt:string):string|undefined {
  if(token.length>4096)return
  const m=/^jpc1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(token);if(!m)return
  try {const body=Buffer.from(m[1]!, 'base64url'),mac=Buffer.from(m[2]!,'base64url');if(body.toString('base64url')!==m[1]||mac.length!==32||mac.toString('base64url')!==m[2])return;const c:unknown=JSON.parse(body.toString('utf8'));if(!Array.isArray(c)||c.length!==4||!c.every(safeId)||c[1]!==daemonId||c[2]!==agentId||c[3]!==attempt)return;return c[0]}catch{return}
}
export type HookLaunch = Readonly<{ reservation:PtyGenerationReservation;sessionId:string;runtimePath:string;helperPath:string;cwd:string;verifyExecution(args:readonly string[],env:Record<string,string>):boolean;abort():void }>
export function prepareDutyRewakeLaunch(input:{config:BridgeConfig;manager:PtyManager;runtime:DutyRewakeRuntime;agentKey:string;version?:string;role?:string;workspaceId?:string;projectId?:string;agentId:string;daemonId:string;spawnAttemptId:SpawnAttemptId;sessionId?:string;resume:boolean;panelCredential?:string;args:readonly string[];cwd:string;projectEnv?:Record<string,string>;agentEnv?:Record<string,string>;onSkip?:OnSkip}):HookLaunch|undefined {
  const {config,manager,runtime}=input
  const skip=(reason:DutyRewakeSkipReason):undefined=>{try{input.onSkip?.(reason)}catch{};return undefined}
  if(config.dutyHookRewake!=='hook_rewake_v1'||config.dutyNativeChannel==='development'||config.dutyProtectedInput==='protected_input_v1'||input.agentKey!=='claude'||input.role!=='orchestrator'||!/^2\.1\.316(?:\s|$)/.test(input.version??'')||input.resume||!safeId(input.workspaceId)||!safeId(input.projectId)||!safeId(input.agentId)||!safeId(input.daemonId)||!input.sessionId||!uuid.test(input.sessionId)||!input.panelCredential||!safeDutyHookEnvironment(process.env,input.projectEnv,input.agentEnv))return skip('ineligible')
  const effective={...process.env,...input.projectEnv,...input.agentEnv}
  if(!safeDutyHookSettings(effective,input.cwd)){console.warn('[duty-hook] settings_ineligible');return skip('settings_ineligible')}
  let fileReason:DutyRewakeSkipReason|undefined
  const ownerId=credentialOwner(input.panelCredential,input.daemonId,input.agentId,input.spawnAttemptId),files=resolveDutyRewakeFiles(reason=>{fileReason=reason});if(!ownerId)return skip('credential_invalid');if(!files)return skip(fileReason!)
  const args=[...input.args],indices=args.flatMap((a,i)=>a==='--settings'?[i]:[]),sessions=args.flatMap((a,i)=>a==='--session-id'?[i]:[])
  if(indices.length!==1||args[indices[0]!+1]!==CLAUDE_FLAG_SETTINGS||sessions.length!==1||args[sessions[0]!+1]!==input.sessionId||args.some(a=>unsafeArg.test(a)||a==='-r'||a==='--resume'||a.startsWith('--resume=')||a.startsWith('--resume-session-at')||a==='--continue'||a.startsWith('--continue=')||a==='-c'||a.startsWith('--session-id=')||a.startsWith('--settings=')))return skip('arguments_invalid')
  const reservation=manager.reserveGeneration(input.agentId,input.spawnAttemptId);if(!reservation)return skip('reservation_unavailable')
  if(!runtime.prepare({reservation,ownerId,daemonId:input.daemonId,workspaceId:input.workspaceId,projectId:input.projectId,sessionId:input.sessionId,waitForInitialSession:true,...files})){manager.releaseGeneration(reservation);return skip('preparation_failed')}
  const verifyExecution=(finalArgs:readonly string[],env:Record<string,string>)=>(manager.isGenerationPending(reservation)||manager.isGenerationExecuting(reservation))&&finalArgs.length===args.length&&args.every((v,i)=>finalArgs[i]===v)&&safeDutyHookEnvironment(env)&&safeDutyHookSettings(env,input.cwd)&&ownedRegular(files.runtimePath)===files.runtimePath&&ownedRegular(files.helperPath)===files.helperPath
  return Object.freeze({reservation,sessionId:input.sessionId,cwd:input.cwd,...files,verifyExecution,abort:()=>{runtime.cancelPreparation(reservation);manager.releaseGeneration(reservation)}})
}

/** Check a retired emitter only on a real new launch; do not signal it. */
export async function prepareDutyRewakeLaunchAfterRetirement(input:Parameters<typeof prepareDutyRewakeLaunch>[0]):Promise<HookLaunch|undefined> {
  if(!await input.runtime.reapForLaunch(input.agentId)){try{input.onSkip?.('retirement_pending')}catch{};return}
  return prepareDutyRewakeLaunch(input)
}
