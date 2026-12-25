import type { PtyManager } from '../pty/manager.js'
import { installDutyRewakeRuntime } from './duty-rewake-runtime.js'

type Socket={readyState:number;send(data:string):void}
type HookEvent={type:'availability'|'issued'|'retired';ownerId:string;daemonId:string;workspaceId:string;projectId:string;agentId:string;panelInstanceId:number;spawnAttemptId:string;sessionId:string;consumerEpoch:string;active?:boolean;offerId?:string;fingerprint?:string;unreadCount?:number}
type Frame={type:'duty_inbox_hint';version:1;transport:'hook_rewake_v1';evidence:'hook_waiter_admission_v1';daemonId:string;workspaceId:string;projectId:string;agentId:string;panelInstanceId:number;spawnAttemptId:string;sessionId:string;consumerEpoch:string;offerId:string;fingerprint:string;unreadCount:number}
const keys=['type','version','transport','evidence','daemonId','workspaceId','projectId','agentId','panelInstanceId','spawnAttemptId','sessionId','consumerEpoch','offerId','fingerprint','unreadCount'].sort().join(',')
const safe=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v)
const tag={transport:'hook_rewake_v1' as const,evidence:'hook_waiter_admission_v1' as const}
export function parseDutyRewakeHint(value:unknown):Frame|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return
  const m=value as Record<string,unknown>
  if(Object.keys(m).sort().join(',')!==keys||m.type!=='duty_inbox_hint'||m.version!==1||m.transport!==tag.transport||m.evidence!==tag.evidence||![m.daemonId,m.workspaceId,m.projectId,m.agentId,m.spawnAttemptId,m.sessionId,m.consumerEpoch,m.offerId].every(safe)||!Number.isSafeInteger(m.panelInstanceId)||(m.panelInstanceId as number)<0||typeof m.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(m.fingerprint)||!Number.isSafeInteger(m.unreadCount)||(m.unreadCount as number)<1||(m.unreadCount as number)>1_000_000)return
  return m as Frame
}
export class DutyRewakeWsRouter {
  private socket?:Socket
  private enabled=false
  readonly runtime
  constructor(private readonly manager:PtyManager,private readonly daemonId:string,capacity?:number){this.runtime=installDutyRewakeRuntime(manager,event=>this.forward(event),undefined,capacity)}
  private current(socket=this.socket):socket is Socket{return !!socket&&socket===this.socket&&this.enabled&&socket.readyState===1&&this.manager.getCurrentWs()===socket}
  private send(frame:unknown):void{if(this.current())try{this.socket!.send(JSON.stringify(frame))}catch{/* state remains retained */}}
  bind(socket:Socket,negotiated:boolean):void{this.socket=socket;this.enabled=negotiated;this.runtime.bind(socket,negotiated)}
  replay():void{if(this.current())this.runtime.bind(this.socket!,true)}
  disconnect(socket:Socket):void{if(this.socket!==socket)return;this.runtime.disconnect(socket);this.socket=undefined;this.enabled=false}
  private forward(e:HookEvent):void {
    if(e.daemonId!==this.daemonId)return
    const base={type:'duty_inbox_consumer_state',version:1,...tag,workspaceId:e.workspaceId,projectId:e.projectId,agentId:e.agentId,panelInstanceId:e.panelInstanceId,spawnAttemptId:e.spawnAttemptId,sessionId:e.sessionId,consumerEpoch:e.consumerEpoch}
    if(e.type==='availability')this.send({...base,state:'present',active:e.active===true})
    else if(e.type==='retired')this.send({...base,state:'removed'})
    else this.send({...base,type:'duty_inbox_hint_result',offerId:e.offerId,fingerprint:e.fingerprint,status:'issued',writeExtent:'possible'})
  }
  handle(socket:Socket,value:unknown):void {
    if(!this.current(socket))return
    const m=parseDutyRewakeHint(value);if(!m||m.daemonId!==this.daemonId)return
    const {type,version,transport,evidence,...offer}=m;void type;void version;void transport;void evidence
    const result=this.runtime.offerFromServer(m.agentId,socket,offer)
    this.send({type:'duty_inbox_hint_result',version:1,...tag,workspaceId:m.workspaceId,projectId:m.projectId,agentId:m.agentId,panelInstanceId:m.panelInstanceId,spawnAttemptId:m.spawnAttemptId,sessionId:m.sessionId,consumerEpoch:m.consumerEpoch,offerId:m.offerId,fingerprint:m.fingerprint,...result})
  }
}
