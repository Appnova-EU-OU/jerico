import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { PtyManager, PtyGenerationReservation } from '../pty/manager.js'
import { getClaudeHookSession } from './claude-delivery.js'
import { readHookProcess, resolveHookPeer, type HookProcessIdentity } from './duty-rewake-peer.js'

type EventName = 'SessionStart' | 'Stop'
type PreparedLaunch = { reservation:PtyGenerationReservation; ownerId:string; daemonId:string; workspaceId:string; projectId:string; sessionId:string; runtimePath:string; helperPath:string; waitForInitialSession?:boolean }
type ActiveLaunch = Readonly<PreparedLaunch & { host:HookProcessIdentity }>
type Incoming = { type:'duty_hook_rewake'; version:1; operation:'wait'|'issue'; agentId:string; panelInstanceId:number; spawnAttemptId:string; workspaceId:string; projectId:string; sessionId:string; event:EventName; waiterId:string; consumerEpoch?:string; offerId?:string; fingerprint?:string; unreadCount?:number }
type Slot = { waiterId:string; event:EventName; res:ServerResponse; peer?:HookProcessIdentity; phase:'verifying'|'waiting'|'finalizing'|'issued'; issueVerifying:boolean; offer?:Offer; deadline?:number }
type Offer = { ownerId:string; daemonId:string; workspaceId:string; projectId:string; agentId:string; panelInstanceId:number; spawnAttemptId:string; consumerEpoch:string; offerId:string; fingerprint:string; unreadCount:number }
type OfferResult = { status:'reserved' } | { status:'no_waiter'|'unavailable'; writeExtent:'none' } | { status:'duplicate'; originalStatus:'issued'; writeExtent:'possible' }
type RecordState = { launch:ActiveLaunch; epoch:string; slot?:Slot; fingerprint?:string; issued:boolean; disabled:boolean }
type Sink = (event:{ type:'availability'|'issued'|'retired'; ownerId:string;daemonId:string;workspaceId:string;projectId:string;agentId:string;panelInstanceId:number;spawnAttemptId:string;sessionId:string;consumerEpoch:string;active?:boolean;offerId?:string;fingerprint?:string;unreadCount?:number })=>void
const id=(s:unknown):s is string=>typeof s==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(s)
const baseKeys=['type','version','operation','agentId','panelInstanceId','spawnAttemptId','workspaceId','projectId','sessionId','event','waiterId']
const offerKeys=['consumerEpoch','offerId','fingerprint','unreadCount']
const exact=(m:Record<string,unknown>,names:string[])=>Object.keys(m).sort().join(',')===[...names].sort().join(',')
const sessionPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
function parse(value:unknown):Incoming|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return
  const m=value as Record<string,unknown>;if(m.type!=='duty_hook_rewake'||m.version!==1||(m.operation!=='wait'&&m.operation!=='issue')||!exact(m,m.operation==='issue'?[...baseKeys,...offerKeys]:baseKeys)||![m.agentId,m.spawnAttemptId,m.workspaceId,m.projectId,m.waiterId].every(id)||typeof m.sessionId!=='string'||!sessionPattern.test(m.sessionId)||!Number.isSafeInteger(m.panelInstanceId)||(m.panelInstanceId as number)<0||(m.event!=='SessionStart'&&m.event!=='Stop'))return
  if(m.operation==='issue'&&(!id(m.consumerEpoch)||!id(m.offerId)||typeof m.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(m.fingerprint)||!Number.isSafeInteger(m.unreadCount)||(m.unreadCount as number)<1||(m.unreadCount as number)>1_000_000))return
  return m as Incoming
}
function quiet(res:ServerResponse):void { try{if(!res.destroyed&&!res.writableEnded){res.writeHead(409,{'content-type':'application/json'});res.end('{}')}}catch{} }
const table=new WeakMap<PtyManager,DutyRewakeRuntime>()
export function lookupDutyRewakeRuntime(manager:PtyManager):DutyRewakeRuntime|undefined{return table.get(manager)}
/** Composition-root only; H3 must retain and own this instance. */
export function installDutyRewakeRuntime(manager:PtyManager,sink?:Sink,now:()=>number=()=>performance.now(),capacity=10_000):DutyRewakeRuntime { const old=table.get(manager);if(old)return old;const runtime=new DutyRewakeRuntime(manager,sink,now,capacity);const prior=manager.onGenerationRetired;manager.onGenerationRetired=(agentId,instanceId,reason)=>{try{prior?.(agentId,instanceId,reason)}catch{}finally{runtime.retire(agentId,instanceId)}};const priorMeta=manager.onPanelMetaChanged;manager.onPanelMetaChanged=agentId=>{try{priorMeta?.(agentId)}catch{}finally{runtime.recheckMeta(agentId)}};table.set(manager,runtime);return runtime }
export class DutyRewakeRuntime {
  private readonly pending=new Map<string,Readonly<PreparedLaunch>>()
  private readonly records=new Map<string,RecordState>()
  private readonly retiredEmitters=new Map<string,HookProcessIdentity>()
  private reapCursor=0
  private socket?:object
  private negotiated=false
  private verifying=0
  private readonly admissionWaiters=new Map<string,()=>void>()
  private wakeAdmission(agentId:string):void { this.admissionWaiters.get(agentId)?.() }
  constructor(private readonly manager:PtyManager,private readonly sink:Sink=()=>{},private readonly now:()=>number=()=>performance.now(),private readonly capacity=10_000){if(!Number.isSafeInteger(capacity)||capacity<1||capacity>10_000)throw Error('invalid_capacity')}
  private emit(type:'availability'|'issued'|'retired',r:RecordState,extra:{active?:boolean;offerId?:string;fingerprint?:string;unreadCount?:number}={}):void{const l=r.launch,g=l.reservation;try{this.sink({type,ownerId:l.ownerId,daemonId:l.daemonId,workspaceId:l.workspaceId,projectId:l.projectId,agentId:g.agentId,panelInstanceId:g.instanceId,spawnAttemptId:g.spawnAttemptId,sessionId:l.sessionId,consumerEpoch:r.epoch,...extra})}catch{}}
  prepare(launch:PreparedLaunch):boolean {
    const r=launch.reservation,k=r.agentId
    if(!this.manager.isGenerationPending(r)||this.pending.has(k)||this.records.has(k)||this.retiredEmitters.has(k)||this.pending.size+this.records.size+this.retiredEmitters.size>=this.capacity||!id(launch.ownerId)||!id(launch.daemonId)||!id(launch.workspaceId)||!id(launch.projectId)||!sessionPattern.test(launch.sessionId)||!launch.runtimePath.startsWith('/')||!launch.helperPath.startsWith('/'))return false
    this.pending.set(k,Object.freeze({...launch}));return true
  }
  async activate(reservation:PtyGenerationReservation):Promise<boolean> {
    const l=this.pending.get(reservation.agentId);if(!l||l.reservation!==reservation||!this.manager.isGenerationLive(reservation))return false
    const target=this.manager.getLiveHookTarget(reservation.agentId,reservation.instanceId),meta=this.manager.getPanelMetaForNative(reservation.agentId,reservation.spawnAttemptId)
    if(!target||target.agentKey!=='claude'||target.processHooks!==true||target.controlledSessionId!==l.sessionId||meta?.agentKey!=='claude'||meta.role!=='orchestrator'||meta.credentialBound!==true||meta.projectId!==l.projectId||meta.workspaceId!==l.workspaceId)return false
    const host=await readHookProcess(target.pid),after=this.manager.getLiveHookTarget(reservation.agentId,reservation.instanceId),current=this.manager.getPanelMetaForNative(reservation.agentId,reservation.spawnAttemptId)
    if(!host||host.uid!==process.getuid?.()||this.pending.get(reservation.agentId)!==l||this.records.has(reservation.agentId)||!this.manager.isGenerationLive(reservation)||!after||after.pid!==target.pid||after.agentKey!=='claude'||after.processHooks!==true||after.controlledSessionId!==l.sessionId||current?.agentKey!=='claude'||current.role!=='orchestrator'||current.credentialBound!==true||current.projectId!==l.projectId||current.workspaceId!==l.workspaceId)return false
    this.pending.delete(reservation.agentId);const record:RecordState={launch:Object.freeze({...l,host:Object.freeze({pid:host.pid,uid:host.uid,start:host.start})}),epoch:randomUUID(),issued:false,disabled:false};this.records.set(reservation.agentId,record);this.emit('availability',record,{active:false});this.wakeAdmission(reservation.agentId);return true
  }
  cancelPreparation(reservation:PtyGenerationReservation):void { if(this.pending.get(reservation.agentId)?.reservation===reservation){this.pending.delete(reservation.agentId);this.wakeAdmission(reservation.agentId)} }
  bind(socket:object,negotiated:boolean):void{
    if(this.socket&&(this.socket!==socket||!negotiated))this.disconnect(this.socket)
    this.socket=socket;this.negotiated=negotiated
    for(const r of this.records.values()) {
      if(this.socket!==socket||!this.negotiated||(socket as {readyState?:unknown}).readyState!==1||this.manager.getCurrentWs()!==socket)break
      const active=r.slot?.phase==='waiting'&&this.peerCurrent(r)
      if(this.socket!==socket||!this.negotiated||this.manager.getCurrentWs()!==socket)break
      this.emit('availability',r,{active})
    }
  }
  disconnect(socket:object):void{if(this.socket!==socket)return;this.socket=undefined;this.negotiated=false;for(const r of this.records.values()){if(r.slot?.phase==='waiting')this.emit('availability',r,{active:false});if(r.slot?.phase==='finalizing'){r.slot.offer=undefined;r.slot.deadline=undefined}}}
  invalidate(agentId:string,instanceId:number):void { const r=this.records.get(agentId);if(!r||r.launch.reservation.instanceId!==instanceId)return;r.disabled=true;if(r.slot?.phase==='waiting')quiet(r.slot.res);if(r.slot?.phase==='finalizing'){r.slot.offer=undefined;r.slot.deadline=undefined}this.emit('availability',r,{active:false}) }
  recheckMeta(agentId:string):void {
    const p=this.pending.get(agentId),r=this.records.get(agentId),launch=r?.launch??p;if(!launch)return
    const m=this.manager.getPanelMetaForNative(agentId,launch.reservation.spawnAttemptId)
    if(!m||m.role!=='orchestrator'||m.agentKey!=='claude'||m.credentialBound!==true||m.projectId!==launch.projectId||m.workspaceId!==launch.workspaceId){if(p)this.cancelPreparation(p.reservation);if(r)this.invalidate(agentId,r.launch.reservation.instanceId)}
  }
  noteSession(agentId:string,instanceId:number,sessionId:string):void {
    const pending=this.pending.get(agentId)
    if(pending&&pending.reservation.instanceId===instanceId&&pending.sessionId!==sessionId)this.cancelPreparation(pending.reservation)
    const r=this.records.get(agentId);if(r&&r.launch.reservation.instanceId===instanceId&&r.launch.sessionId!==sessionId)this.invalidate(agentId,instanceId)
    this.wakeAdmission(agentId)
  }
  /** Reap only a proven dead/reused retired helper; never signal it. */
  async reapRetired(agentId:string):Promise<boolean> {
    const peer=this.retiredEmitters.get(agentId);if(!peer)return true
    const live=await readHookProcess(peer.pid);if(this.retiredEmitters.get(agentId)!==peer)return false
    if(live&&live.start!==peer.start){this.retiredEmitters.delete(agentId);return true}
    if(!live){try{process.kill(peer.pid,0)}catch(e){if((e as NodeJS.ErrnoException).code==='ESRCH'){this.retiredEmitters.delete(agentId);return true}}}
    return false
  }
  /** On a full registry, bound each launch's opportunistic reclamation work. */
  async reapForLaunch(agentId:string):Promise<boolean> {
    if(!await this.reapRetired(agentId))return false
    if(this.pending.size+this.records.size+this.retiredEmitters.size<this.capacity)return true
    const keys=[...this.retiredEmitters.keys()];if(keys.length===0)return false
    const start=this.reapCursor%keys.length,limit=Math.min(32,keys.length)
    this.reapCursor=(start+limit)%keys.length
    for(let i=0;i<limit;i++) {
      await this.reapRetired(keys[(start+i)%keys.length]!)
      if(this.pending.size+this.records.size+this.retiredEmitters.size<this.capacity)return true
    }
    return false
  }
  private live(r:RecordState):boolean {
    const l=r.launch,g=l.reservation,t=this.manager.getLiveHookTarget(g.agentId,g.instanceId),m=this.manager.getPanelMetaForNative(g.agentId,g.spawnAttemptId),current=getClaudeHookSession(g.agentId,g.instanceId)
    if((current!==undefined&&current!==l.sessionId)||!m||m.agentKey!=='claude'||m.role!=='orchestrator'||m.credentialBound!==true||m.projectId!==l.projectId||m.workspaceId!==l.workspaceId){r.disabled=true;if(r.slot?.phase==='waiting')quiet(r.slot.res);this.emit('availability',r,{active:false})}
    return !r.disabled&&this.manager.isGenerationLive(g)&&!!t&&t.pid===l.host.pid&&t.processHooks===true&&t.agentKey==='claude'&&t.controlledSessionId===l.sessionId&&m?.role==='orchestrator'&&m.credentialBound===true&&m.projectId===l.projectId&&m.workspaceId===l.workspaceId&&current===l.sessionId
  }
  private peerCurrent(r:RecordState):boolean{return !!this.socket&&(this.socket as {readyState?:unknown}).readyState===1&&this.negotiated&&this.manager.getCurrentWs()===this.socket&&this.live(r)}
  async handle(req:IncomingMessage,res:ServerResponse,value:unknown):Promise<void> {
    const m=parse(value),pidText=req.headers['x-jerico-hook-pid'];if(!m||typeof pidText!=='string'||!/^[1-9][0-9]{0,9}$/.test(pidText)){quiet(res);return}
    let r=this.records.get(m.agentId)
    const prepared=this.pending.get(m.agentId), launch=r?.launch??prepared, generation=launch?.reservation
    if(m.operation==='wait'&&launch?.waitForInitialSession&&generation&&generation.instanceId===m.panelInstanceId&&generation.spawnAttemptId===m.spawnAttemptId&&launch.projectId===m.projectId&&launch.workspaceId===m.workspaceId&&launch.sessionId===m.sessionId&&this.manager.isGenerationLive(generation)&&(!r||getClaudeHookSession(m.agentId,m.panelInstanceId)===undefined)) {
      if(this.verifying>=32||this.admissionWaiters.has(m.agentId)){quiet(res);return}
      this.verifying++
      try { await new Promise<void>(resolve=>{
        let finished=false
        const finish=()=>{if(finished)return;finished=true;clearTimeout(timer);res.off('close',finish);if(this.admissionWaiters.get(m.agentId)===changed)this.admissionWaiters.delete(m.agentId);resolve()}
        const changed=()=>{const current=this.records.get(m.agentId);if(res.destroyed||(!this.pending.has(m.agentId)&&!current)||!this.manager.isGenerationLive(generation)||current&&(current.disabled||getClaudeHookSession(m.agentId,m.panelInstanceId)!==undefined))finish()}
        const timer=setTimeout(finish,10_000);this.admissionWaiters.set(m.agentId,changed);res.once('close',finish);changed()
      }) } finally {this.verifying--}
      r=this.records.get(m.agentId)
    }
    if(!r||!this.peerCurrent(r)){quiet(res);return}
    const l=r.launch,g=l.reservation
    if(m.panelInstanceId!==g.instanceId||m.spawnAttemptId!==g.spawnAttemptId||m.workspaceId!==l.workspaceId||m.projectId!==l.projectId||m.sessionId!==l.sessionId){quiet(res);return}
    if(m.operation==='wait') {
      if((r.slot?.phase==='issued'||r.slot?.phase==='finalizing')&&r.slot.peer) {
        const priorSlot=r.slot,prior=priorSlot.peer!;const still=await readHookProcess(prior.pid)
        if(r.slot!==priorSlot){quiet(res);return}
        if(still&&still.start!==prior.start)r.slot=undefined
        else if(!still){try{process.kill(prior.pid,0);quiet(res);return}catch(e){if((e as NodeJS.ErrnoException).code==='ESRCH')r.slot=undefined;else{quiet(res);return}}}
      }
      if(r.slot||this.verifying>=32){quiet(res);return}
      const slot:Slot={waiterId:m.waiterId,event:m.event,res,phase:'verifying',issueVerifying:false};r.slot=slot;this.verifying++
      const vanished=()=>{if(r.slot===slot&&slot.phase==='waiting'&&!res.writableFinished){r.slot=undefined;this.emit('availability',r,{active:false})}}
      res.once('close',vanished)
      const socket=this.socket
      try {
        const peer=await resolveHookPeer(req.socket,{claimedPid:Number(pidText),host:l.host,runtimePath:l.runtimePath,helperPath:l.helperPath,event:m.event})
        if(!peer||this.records.get(m.agentId)!==r||r.slot!==slot||res.destroyed||res.writableEnded||this.socket!==socket||!this.peerCurrent(r)){if(r.slot===slot)r.slot=undefined;quiet(res);return}
        slot.peer=peer;slot.phase='waiting';this.emit('availability',r,{active:true})
      } finally {this.verifying--}
      return
    }
    const slot=r.slot
    if(!slot||slot.phase!=='finalizing'||slot.issueVerifying||slot.waiterId!==m.waiterId||slot.event!==m.event||!slot.peer||!slot.offer||this.now()>=(slot.deadline??0)||m.consumerEpoch!==r.epoch||m.offerId!==slot.offer.offerId||m.fingerprint!==slot.offer.fingerprint||m.unreadCount!==slot.offer.unreadCount||this.verifying>=32){quiet(res);return}
    slot.issueVerifying=true;this.verifying++;const socket=this.socket
    try {
      const peer=await resolveHookPeer(req.socket,{claimedPid:Number(pidText),host:l.host,runtimePath:l.runtimePath,helperPath:l.helperPath,event:m.event})
      if(!peer||this.records.get(m.agentId)!==r||res.destroyed||res.writableEnded||peer.pid!==slot.peer.pid||peer.start!==slot.peer.start||r.slot!==slot||slot.phase!=='finalizing'||!slot.offer||this.socket!==socket||!this.peerCurrent(r)||this.now()>=(slot.deadline??0)||r.fingerprint!==slot.offer.fingerprint||r.issued){quiet(res);return}
      r.issued=true;slot.phase='issued'
      try { res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({...m,operation:'emit'})) } catch {} finally { this.emit('issued',r,{offerId:slot.offer.offerId,fingerprint:slot.offer.fingerprint,unreadCount:slot.offer.unreadCount}) }
    } finally {slot.issueVerifying=false;this.verifying--}
  }
  offer(agentId:string,socket:object,offer:Offer):OfferResult {
    const r=this.records.get(agentId);if(!r||this.socket!==socket||!this.peerCurrent(r))return {status:'unavailable',writeExtent:'none'}
    const l=r.launch,g=l.reservation
    if(offer.ownerId!==l.ownerId||offer.daemonId!==l.daemonId||offer.workspaceId!==l.workspaceId||offer.projectId!==l.projectId||offer.agentId!==g.agentId||offer.panelInstanceId!==g.instanceId||offer.spawnAttemptId!==g.spawnAttemptId||offer.consumerEpoch!==r.epoch||!id(offer.offerId)||!/^[a-f0-9]{64}$/.test(offer.fingerprint)||!Number.isSafeInteger(offer.unreadCount)||offer.unreadCount<1||offer.unreadCount>1_000_000)return {status:'unavailable',writeExtent:'none'}
    if(r.fingerprint===offer.fingerprint&&r.issued)return {status:'duplicate',originalStatus:'issued',writeExtent:'possible'}
    const slot=r.slot;if(!slot||slot.phase!=='waiting')return {status:'no_waiter',writeExtent:'none'}
    r.fingerprint=offer.fingerprint;r.issued=false;slot.offer={...offer};slot.deadline=this.now()+5_000;slot.phase='finalizing';this.emit('availability',r,{active:false})
    if(this.records.get(agentId)!==r||r.slot!==slot||slot.phase!=='finalizing'||!slot.offer||this.socket!==socket||!this.peerCurrent(r))return {status:'unavailable',writeExtent:'none'}
    try{slot.res.writeHead(200,{'content-type':'application/json'});slot.res.end(JSON.stringify({type:'duty_hook_rewake',version:1,agentId:g.agentId,panelInstanceId:g.instanceId,spawnAttemptId:g.spawnAttemptId,workspaceId:r.launch.workspaceId,projectId:r.launch.projectId,sessionId:r.launch.sessionId,event:slot.event,waiterId:slot.waiterId,operation:'offer',consumerEpoch:offer.consumerEpoch,offerId:offer.offerId,fingerprint:offer.fingerprint,unreadCount:offer.unreadCount}))}catch{return {status:'unavailable',writeExtent:'none'}}
    return {status:'reserved'}
  }
  /** Owner is taken from the trusted launch, never from a received frame. */
  offerFromServer(agentId:string,socket:object,offer:Omit<Offer,'ownerId'> & {sessionId:string}):OfferResult {
    const r=this.records.get(agentId)
    if(!r||r.launch.sessionId!==offer.sessionId)return {status:'unavailable',writeExtent:'none'}
    const {sessionId:_,...rest}=offer;void _
    return this.offer(agentId,socket,{...rest,ownerId:r.launch.ownerId})
  }
  retire(agentId:string,instanceId:number):void {
    const pending=this.pending.get(agentId);if(pending?.reservation.instanceId===instanceId)this.pending.delete(agentId)
    const r=this.records.get(agentId);if(!r||r.launch.reservation.instanceId!==instanceId){this.wakeAdmission(agentId);return}
    if(r.slot?.phase==='waiting'||r.slot?.phase==='verifying')quiet(r.slot.res)
    if(r.slot?.phase==='issued'&&r.slot.peer)this.retiredEmitters.set(agentId,r.slot.peer)
    this.records.delete(agentId);this.wakeAdmission(agentId);this.emit('retired',r)
  }
}
