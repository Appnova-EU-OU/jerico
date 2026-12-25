import { execFile } from 'node:child_process'
import type { Socket } from 'node:net'
import path from 'node:path'

export type HookProcessIdentity = Readonly<{ pid: number; uid: number; start: string }>
export type HookPeerExpectation = Readonly<{ claimedPid: number; host: HookProcessIdentity; runtimePath: string; helperPath: string; event: 'SessionStart' | 'Stop' }>
type ProcessRow = HookProcessIdentity & { ppid: number; command: string; args?: string }
const UID = process.getuid?.()
const validPid = (pid: number) => Number.isSafeInteger(pid) && pid > 1 && pid < 2_147_483_647
const run = (file:string, args:string[]):Promise<string> => new Promise((resolve,reject)=>{
  execFile(file,args,{timeout:1500,maxBuffer:64*1024,encoding:'utf8',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}},(error,stdout)=>error?reject(new Error('peer_unavailable')):resolve(stdout))
})
/** Only content-free, bounded POSIX process metadata is returned. */
export async function readHookProcess(pid:number, includeArgs=false): Promise<ProcessRow | undefined> {
  if (process.platform !== 'darwin' || !validPid(pid)) return undefined
  try {
    const fields=['-ww','-p',String(pid),'-o','uid=','-o','ppid=','-o','lstart=',...(includeArgs?['-o','args=']:[])]
    const [out,comm]=await Promise.all([run('/bin/ps',fields),run('/bin/ps',['-ww','-p',String(pid),'-o','comm='])])
    const m=out.trim().match(includeArgs?/^(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+([^\r\n]+)$/:/^(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})$/)
    if(!m)return undefined
    const command=comm.trim();if(!command||/[\r\n]/.test(command))return undefined
    const uid=Number(m[1]),ppid=Number(m[2]);if(!Number.isSafeInteger(uid)||!validPid(ppid))return undefined
    return {pid,uid,ppid,start:m[3]!.replace(/\s+/g,' '),command,...(includeArgs?{args:m[4]!}:{})}
  } catch{return undefined}
}
/** Resolve the outgoing endpoint only. Reversed/ambiguous tuples never qualify. */
export function parseHookPeerLsof(output:string, remotePort:number, localPort:number): Array<{pid:number;uid:number}> {
  if (!Number.isSafeInteger(remotePort)||remotePort<1||remotePort>65535||!Number.isSafeInteger(localPort)||localPort<1||localPort>65535||output.length>64*1024)return []
  const expected=`127.0.0.1:${remotePort}->127.0.0.1:${localPort}`;const matches:Array<{pid:number;uid:number}>=[]
  let pid=0,uid=-1
  for(const line of output.split('\n')) {
    if(line.startsWith('p')){pid=Number(line.slice(1));uid=-1}
    else if(line.startsWith('u'))uid=Number(line.slice(1))
    else if(line.startsWith('n')&&line.slice(1)===expected&&validPid(pid)&&Number.isSafeInteger(uid)&&uid>=0)matches.push({pid,uid})
  }
  return matches
}
/** A PID header is only a correlation hint. lsof + ps must independently match
 * the live socket, exact runtime/entrypoint/operation and host ancestry. */
export async function resolveHookPeer(socket: Socket, expected: HookPeerExpectation): Promise<HookProcessIdentity | undefined> {
  if(process.platform!=='darwin'||UID===undefined||!validPid(expected.claimedPid)||!validPid(expected.host.pid)||expected.host.uid!==UID||!path.isAbsolute(expected.runtimePath)||!path.isAbsolute(expected.helperPath)||/[\s\x00-\x1f]/.test(expected.runtimePath+expected.helperPath))return undefined
  const remote=socket.remotePort,local=socket.localPort
  if(socket.destroyed||socket.remoteAddress!=='127.0.0.1'||socket.localAddress!=='127.0.0.1'||!remote||!local)return undefined
  try {
    const output=await run('/usr/sbin/lsof',['-nP',`-iTCP:${remote}`,'-sTCP:ESTABLISHED','-Fpcun'])
    const peers=parseHookPeerLsof(output,remote,local)
    if(peers.length!==1||peers[0]!.pid!==expected.claimedPid||peers[0]!.uid!==UID)return undefined
    const peer=await readHookProcess(expected.claimedPid,true)
    if(!peer||peer.uid!==UID||peer.command!==expected.runtimePath||peer.args!==`${expected.runtimePath} ${expected.helperPath} ${expected.event}`)return undefined
    if(peer.ppid!==expected.host.pid)return undefined
    const host=await readHookProcess(expected.host.pid), peerAgain=await readHookProcess(peer.pid,true)
    if(!host||host.uid!==UID||host.start!==expected.host.start||!peerAgain||peerAgain.uid!==peer.uid||peerAgain.start!==peer.start||peerAgain.ppid!==peer.ppid||peerAgain.args!==peer.args||socket.destroyed||socket.remotePort!==remote||socket.localPort!==local||socket.remoteAddress!=='127.0.0.1'||socket.localAddress!=='127.0.0.1')return undefined
    const after=parseHookPeerLsof(await run('/usr/sbin/lsof',['-nP',`-iTCP:${remote}`,'-sTCP:ESTABLISHED','-Fpcun']),remote,local)
    if(socket.destroyed||after.length!==1||after[0]!.pid!==peer.pid||after[0]!.uid!==peer.uid)return undefined
    return {pid:peer.pid,uid:peer.uid,start:peer.start}
  } catch{return undefined}
}
