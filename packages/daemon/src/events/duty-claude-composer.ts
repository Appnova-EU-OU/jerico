/** Narrow candidate for the captured Claude 2.1.316 80x24 renderer.
 * Construct synchronously for a NEW blank PTY before its first output byte.
 * Attaching to an existing PTY must not use this initial-screen assumption. */
export type ComposerContext = Readonly<{ agentId: string; panelInstanceId: number; spawnAttemptId: string; contextId: string; cols: number; rows: number; mutationVersion: number }>
export type EmptyComposerEvidence = Readonly<ComposerContext & { profile: 'claude_2_1_316_80x24_candidate' }>
const same = (a: ComposerContext, b: ComposerContext) => a.agentId === b.agentId && a.panelInstanceId === b.panelInstanceId && a.spawnAttemptId === b.spawnAttemptId && a.contextId === b.contextId && a.cols === b.cols && a.rows === b.rows && a.mutationVersion === b.mutationVersion
const valid = (c: ComposerContext) => !!c.agentId && !!c.spawnAttemptId && !!c.contextId && Number.isSafeInteger(c.panelInstanceId) && c.panelInstanceId >= 0 && Number.isSafeInteger(c.mutationVersion) && c.mutationVersion >= 0 && c.cols === 80 && c.rows === 24
const glyphs = '▐▛█▝▜▀·─❯\u00a0⏵←◐…✢✳✶✻✽↓⏺'
const MAX_CHUNK_BYTES = 64 * 1024
export class DutyClaudeComposer {
  private context: ComposerContext
  private grid: string[][] = []
  private known: boolean[][] = []
  private row = 0
  private col = 0
  private saved: [number,number] = [0,0]
  private savedKnown = false
  private pendingWrap = false
  private trustworthy = false
  private poisoned = false
  private cursorKnown = false
  private cleared = false
  private capped = false
  private complete = false
  private utf8 = Buffer.alloc(0)
  private control = ''
  constructor(context: ComposerContext) { this.context = { ...context }; this.reset(true) }
  private reset(fresh: boolean): void {
    this.grid = valid(this.context) ? Array.from({length:24}, () => Array<string>(80).fill(' ')) : []
    this.known = valid(this.context) ? Array.from({length:24}, () => Array<boolean>(80).fill(fresh)) : []
    this.row = this.col = 0; this.saved = [0,0]; this.savedKnown = fresh; this.pendingWrap = false; this.trustworthy = fresh; this.cursorKnown = fresh; this.cleared = false; this.capped = false; this.complete = false; this.utf8 = Buffer.alloc(0); this.control = ''
  }
  synchronize(context: ComposerContext): void { if (!same(this.context, context)) { this.context = { ...context }; this.reset(false) } }
  feed(raw: Buffer, context: ComposerContext): void {
    if (!same(this.context, context)) { this.reset(false); return }
    if (!valid(context) || this.capped || raw.length === 0) return
    this.complete = false
    if (raw.length > MAX_CHUNK_BYTES) { this.trustworthy = false; this.poisoned = true; this.capped = true; this.utf8 = Buffer.alloc(0); this.control = ''; return }
    const data = Buffer.concat([this.utf8,raw]); let cut = data.length, start = cut - 1
    while (start >= 0 && (data[start]! & 0xc0) === 0x80) start--
    if (start >= 0) { const b=data[start]!, needed=b<0x80?1:b>=0xc2&&b<=0xdf?2:b>=0xe0&&b<=0xef?3:b>=0xf0&&b<=0xf4?4:0; if (needed > data.length-start) cut=start }
    this.utf8 = Buffer.from(data.subarray(cut)); let text: string
    try { text = new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(0,cut)) } catch { this.fail(); this.utf8=Buffer.alloc(0); this.control=''; return }
    for (const ch of text) {
      this.complete = false
      if (this.control) {
        this.control += ch
        if (this.control.length > 512) { this.fail(); this.control=''; continue }
        if (this.control === '\x1b[' || this.control === '\x1b]') continue
        if (this.control.startsWith('\x1b]')) {
          if (ch === '\x07' || this.control.endsWith('\x1b\\')) { const value=this.control.slice(2,ch==='\x07'?-1:-2); if (!/^(?:0;[^\x00-\x1f]{0,256}|7501;\?)$/.test(value)) this.fail(); this.control='' }
          continue
        }
        if (this.control.length === 2 && ch === '7') { this.saved=[this.row,this.col]; this.savedKnown=this.cursorKnown; this.pendingWrap=false; this.control=''; continue }
        if (this.control.length === 2 && ch === '8') { [this.row,this.col]=this.saved; this.cursorKnown=this.savedKnown; if (!this.cursorKnown) this.trustworthy=false; this.pendingWrap=false; this.control=''; continue }
        if (this.control.length === 2 && ch !== '[') { this.fail(); this.control=''; continue }
        if (this.control.length > 2 && /[@-~]/.test(ch)) { this.apply(this.control.slice(2,-1),ch); this.control='' }
        continue
      }
      if (ch === '\x1b') { this.control=ch; continue }
      if (ch === '\r') { this.col=0; this.pendingWrap=false; continue }
      if (ch === '\n') { this.nextRow(); this.pendingWrap=false; continue }
      if (!(ch >= ' ' && ch <= '~') && !glyphs.includes(ch)) { this.fail(); continue }
      if (this.pendingWrap) { this.nextRow(); this.col=0; this.pendingWrap=false }
      this.grid[this.row]![this.col]=ch; this.known[this.row]![this.col]=true
      if (this.col===79) this.pendingWrap=true; else this.col++
    }
  }
  private nextRow(): void {
    if (this.row < 23) { this.row++; return }
    this.grid.shift(); this.grid.push(Array<string>(80).fill(' '))
    this.known.shift(); this.known.push(Array<boolean>(80).fill(true))
  }
  private fail(): void { this.trustworthy=false; this.poisoned=true; this.complete=false }
  private apply(params: string, op: string): void {
    if (op === 'm' && /^[0-9;]*$/.test(params)) return
    if ((op === 'h' || op === 'l') && /^\?(?:25|2004|2031|1004)$/.test(params)) { if (params==='?25' && op==='h') this.complete=true; return }
    if ((op==='q' && params==='>0') || (op==='u' && params==='?') || (op==='c' && params==='')) return
    if (op==='r' && params==='') { this.pendingWrap=false; return }
    if (op==='J' && params==='2') { this.grid=Array.from({length:24},()=>Array<string>(80).fill(' ')); this.known=Array.from({length:24},()=>Array<boolean>(80).fill(true)); this.cleared=true; this.trustworthy=this.cursorKnown && !this.poisoned; this.pendingWrap=false; return }
    if (op==='K' && (params==='' || params==='0' || params==='2')) { const from=params==='2'?0:this.col; for(let i=from;i<80;i++){this.grid[this.row]![i]=' ';this.known[this.row]![i]=true}; this.pendingWrap=false; return }
    if (op==='H' && /^\d{1,3};\d{1,3}$/.test(params)) { const [r,c]=params.split(';').map(Number); if (!r || !c || r>24 || c>80) { this.fail(); return }; this.row=r-1; this.col=c-1; this.cursorKnown=true; if (this.cleared && !this.poisoned) this.trustworthy=true; this.pendingWrap=false; return }
    if (!/^(?:\d{0,3})$/.test(params)) { this.fail(); return }
    const n=Number(params)||1
    if (op==='A') this.row=Math.max(0,this.row-n)
    else if (op==='B') this.row=Math.min(23,this.row+n)
    else if (op==='C') this.col=Math.min(79,this.col+n)
    else if (op==='D') this.col=Math.max(0,this.col-n)
    else if (op==='G') this.col=Math.min(79,n-1)
    else { this.fail(); return }
    this.pendingWrap=false
  }
  evidence(context: ComposerContext): EmptyComposerEvidence | undefined {
    if (!same(this.context,context) || !valid(context) || !this.trustworthy || this.capped || !this.complete || this.utf8.length || this.control || this.pendingWrap) return undefined
    const line=(r:number)=>this.grid[r]!.join('')
    const cursor=this.row, top=cursor-1, bottom=cursor+1
    if (this.col!==2 || top<0 || bottom+2>=24 || line(top)!=='─'.repeat(80) || line(bottom)!=='─'.repeat(80) || line(cursor)!=='❯\u00a0'+' '.repeat(78) || !this.known[top]!.every(Boolean) || !this.known[cursor]!.every(Boolean) || !this.known[bottom]!.every(Boolean)) return undefined
    const footer=line(bottom+2).trimEnd()
    if (!/^  ⏵⏵ bypass permissions on \(shift\+tab to cycle\)(?: · ← [0-9x]+ (?:agents|xxxxxx))?$/.test(footer)) return undefined
    const vicinity=this.grid.slice(top).map(r=>r.join('')).join('\n')
    const viewport=this.grid.map(r=>r.join('')).join('\n')
    const optionalStatus = bottom+3 < 24 ? line(bottom+3).trim() : ''
    if (/allow (?:this|the)|permission required|trust this|how was this response|press enter to confirm|\b[1-9][.)]\s+(?:yes|no|always|never)|\by\s*\/\s*n\b/i.test(viewport) || /allow|permission required|trust this|select|choose|survey|how was|approval|press enter|\b[1-9][.)]\s+(?:yes|no|always|never)|\by\s*\/\s*n\b/i.test(vicinity) || (optionalStatus && !optionalStatus.includes('resets')) || this.grid.slice(bottom+4).some(r=>r.join('').trim()!=='')) return undefined
    return Object.freeze({ ...this.context, profile:'claude_2_1_316_80x24_candidate' as const })
  }
}
