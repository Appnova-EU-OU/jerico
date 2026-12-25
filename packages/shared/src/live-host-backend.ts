/** P1 host execution: process groups are not a sandbox against same-user code. */
import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import type { ExecutionBackend, LiveCheck, LiveHandle, LiveObservation, LivePhase, LivePlan, ProdGuardProbe, RecipeStep, StepResult } from './live-recipe.js'

type Entry = { name: string; kind: 'step' | 'check' | 'service'; state: 'intent' | 'running' | 'gone'; pid?: number; identity?: string }
type Handle = LiveHandle & { plan: LivePlan; dir: string; home: string; temp: string; checkHome: string; checkTemp: string; entries: Entry[]; children: ChildProcess[]; ledger: string; retainUntil?: number }
type Raw = { status: 'pass' | 'fail' | 'timeout'; exitCode: number | null; excerpt: string; truncated: boolean; sha256: string; stdout: string }
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const observation = (phase: LivePhase, ok: boolean, extra: Partial<LiveObservation> = {}): LiveObservation => ({ phase, ok, at: new Date().toISOString(), ...extra })
const signalGroup = (pid: number, signal: NodeJS.Signals) => { try { process.kill(-pid, signal); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH' } }
const groupAlive = (pid: number) => { try { process.kill(-pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH' } }
const startIdentity = (pid: number) => { const p = spawnSync('ps', ['-p', String(pid), '-o', 'lstart=', '-o', 'pgid='], { encoding: 'utf8' }); return p.status === 0 ? p.stdout.trim() : '' }
// A length-delimited BASE-pinned source prefix precedes the JSON on stdin.
// Read exactly that prefix without buffering any JSON, leaving the check's
// stdin contract intact. Retry nonblocking reads without losing partial bytes.
// Memory-backed modules avoid script files (Bun needs blob URLs for large
// sources; Node's default ESM loader supports data URLs instead).
const checkLoader = `
import { readSync } from 'node:fs';
const chunks = [], buffer = Buffer.alloc(65536);
let remaining = __SCRIPT_BYTES__;
while (remaining > 0) {
  let n;
  try { n = readSync(0, buffer, 0, Math.min(buffer.length, remaining), null) }
  catch (e) {
    if (e.code !== 'EAGAIN') throw e;
    await new Promise(resolve => setTimeout(resolve, 1));
    continue;
  }
  if (!n) { await new Promise(resolve => setTimeout(resolve, 1)); continue }
  chunks.push(Buffer.from(buffer.subarray(0, n)));
  remaining -= n;
}
if (process.versions.bun) {
  const url = URL.createObjectURL(new Blob(chunks, { type: 'text/javascript' }));
  try { await import(url) } finally { URL.revokeObjectURL(url) }
} else { await import('data:text/javascript;base64,' + Buffer.concat(chunks).toString('base64')) }
`
async function portFree(port: number): Promise<boolean> {
  return await new Promise(resolve => { const server = net.createServer(); server.once('error', () => resolve(false)); server.listen({ port, host: '127.0.0.1', exclusive: true }, () => server.close(() => resolve(true))) })
}
function scrub(value: string, h: Handle): string {
  return value.split(h.temp).join('<tmp>').split(h.home).join('<home>').split(h.dir).join('<worktree>')
    .replace(/(^|[\s"'`(=:])(?:[A-Za-z]:[\\/]|\/(?:Users|home|private|tmp|var|opt|etc|srv|mnt|Volumes|root|usr|Library|Applications|System|nix|workspace|data|builds)\b)[^\s"'`)]*/g, '$1<path>')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
}
function bounded(value: string): string {
  let text = Buffer.from(value, 'utf8').subarray(-4096).toString('utf8')
  while (Buffer.byteLength(text) > 4096) text = text.slice(1)
  return text.trim() || '(no output)'
}
export class HostProdGuardProbe implements ProdGuardProbe {
  async snapshot(): Promise<string> {
    const parts: string[] = []
    for (const port of [3100, 3101, 3102]) {
      const probe = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], { encoding: 'utf8' })
      if (probe.error || (probe.status !== 0 && probe.status !== 1)) throw new Error('production_guard_unavailable')
      const pids = (probe.stdout ?? '').split('\n').filter(line => /^p\d+$/.test(line)).map(line => line.slice(1)).sort()
      parts.push(`${port}:${pids.length ? pids.join('+') : 'none'}`)
    }
    if (process.platform === 'darwin') {
      const listed = spawnSync('launchctl', ['list'], { encoding: 'utf8' })
      if (listed.error || listed.status !== 0) throw new Error('production_guard_unavailable')
      const line = (listed.stdout ?? '').split('\n').find(row => row.trim().endsWith('\tcom.jerico.bridge-agent') || row.trim().endsWith(' com.jerico.bridge-agent'))
      parts.push(`launchd:${line ? line.trim().split(/\s+/)[0] : 'absent'}`)
    }
    return `listeners ${parts.join(' ')}`.slice(0, 2048)
  }
}
export class HostProcessGroupBackend implements ExecutionBackend {
  readonly scope = 'host_process_group' as const
  private readonly handles = new Map<string, Handle>()
  private readonly cleaned = new WeakSet<LiveHandle>()
  private readonly ledgerDir: string
  private readonly ownerIdentity = startIdentity(process.pid)
  constructor(private readonly scratch: string) {
    // The daemon supplies <profile duty-PR root>/smoke-backend; the standalone
    // runner supplies its own private scratch root. Never mix profile ledgers.
    this.ledgerDir = path.join(scratch, 'handles')
    mkdirSync(this.ledgerDir, { recursive: true, mode: 0o700 })
    const dir = lstatSync(this.ledgerDir)
    if (!dir.isDirectory() || dir.isSymbolicLink() || dir.uid !== process.getuid?.() || (dir.mode & 0o077) !== 0) throw new Error('unsafe_handle_directory')
    this.expireInterruptedScratch()
  }
  private disposeScratch(id: string): void {
    for (const suffix of ['home', 'tmp', 'check-home', 'check-tmp']) rmSync(path.join(this.scratch, `${id}-${suffix}`), { recursive: true, force: true })
  }
  private expireInterruptedScratch(): void {
    // Retain interrupted diagnostics for at most 24h, reaped on backend startup
    // or the next prepare. Keep the small ledger until recovery proves gone:
    // expiring disposable files is never evidence that a process disappeared.
    for (const name of readdirSync(this.ledgerDir)) {
      if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue
      try {
        const file = path.join(this.ledgerDir, name), stat = lstatSync(file)
        if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) continue
        const ledger = JSON.parse(readFileSync(file, 'utf8'))
        if (ledger.id !== name.slice(0, -5)) continue
        if (Number.isFinite(ledger.retainUntil)) { if (Date.now() < ledger.retainUntil) continue }
        else {
          if (Date.now() - stat.mtimeMs < 24 * 60 * 60 * 1000 || this.handles.has(ledger.id)) continue
          if (Number.isSafeInteger(ledger.ownerPid) && ledger.ownerPid > 1 && ledger.ownerIdentity && startIdentity(ledger.ownerPid) === ledger.ownerIdentity) continue
        }
        this.disposeScratch(ledger.id)
      } catch { /* Retain unreadable records; they cannot authorize cleanup. */ }
    }
  }
  private handle(h: LiveHandle): Handle { const own = this.handles.get(h.id); if (!own || own !== h) throw new Error('invalid_handle'); return own }
  private persist(h: Handle): void {
    if (this.cleaned.has(h)) return
    const temp = `${h.ledger}.${randomUUID()}`
    const fd = openSync(temp, 'wx', 0o600)
    try { writeFileSync(fd, JSON.stringify({ id: h.id, entries: h.entries, ports: h.plan.recipe.live.services.map(s => s.port), ownerPid: process.pid, ownerIdentity: this.ownerIdentity, retainUntil: h.retainUntil })); fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(temp, h.ledger)
    const directory = openSync(this.ledgerDir, 'r')
    try { fsyncSync(directory) } finally { closeSync(directory) }
  }
  private intent(h: Handle, kind: Entry['kind'], name: string): Entry { const entry: Entry = { kind, name, state: 'intent' }; h.entries.push(entry); this.persist(h); return entry }
  private spawnChild(h: Handle, entry: Entry, command: string, args: string[], options: SpawnOptions): ChildProcess {
    try { const child = spawn(command, args, options); child.on('error', () => {}); return child }
    catch (error) { entry.state = 'gone'; this.persist(h); throw error }
  }
  private async register(h: Handle, e: Entry, child: ChildProcess): Promise<void> {
    // spawn returned without a PID: the OS never created a process. Persist
    // that proof before reporting failure, rather than leaving an intent forever.
    if (!child.pid) {
      e.state = 'gone'; this.persist(h)
      // Also let the failed child's pipe descriptors finish closing before a
      // later spawn can reuse them (notably on Bun's child_process runtime).
      await new Promise<void>(resolve => child.once('close', () => resolve()))
      throw new Error('spawn_failed')
    }
    e.pid = child.pid; e.state = 'running'; this.persist(h)
    e.identity = startIdentity(child.pid)
    if (!e.identity) {
      if (groupAlive(child.pid)) { signalGroup(child.pid, 'SIGKILL'); throw new Error('identity_unavailable') }
      e.state = 'gone'
    }
    this.persist(h); h.children.push(child)
  }
  private env(h: Handle, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    return { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: h.home, TMPDIR: h.temp, CI: '1', LC_ALL: 'C', JERICO_SMOKE: '1', JERICO_SMOKE_PROFILE: h.plan.recipe.profile, JERICO_SMOKE_PORT: String(h.plan.recipe.port), JERICO_SMOKE_SHA: h.plan.headSha, ...extra }
  }
  async prepare(plan: LivePlan, headWorktree: string): Promise<LiveHandle> {
    this.expireInterruptedScratch()
    for (const service of plan.recipe.live.services) if (!await portFree(service.port)) throw new Error('live_port_busy')
    const id = randomUUID(), home = path.join(this.scratch, `${id}-home`), temp = path.join(this.scratch, `${id}-tmp`)
    const checkHome = path.join(this.scratch, `${id}-check-home`), checkTemp = path.join(this.scratch, `${id}-check-tmp`), dir = realpathSync(headWorktree)
    const h: Handle = { id, plan, dir, home, temp, checkHome, checkTemp, entries: [], children: [], ledger: path.join(this.ledgerDir, `${id}.json`) }
    // Persist ownership before creating disposable directories, so a crash in
    // preparation still has a bounded retention/recovery record.
    this.persist(h)
    try { for (const directory of [home, temp, checkHome, checkTemp]) mkdirSync(directory, { mode: 0o700 }) }
    catch (error) { this.disposeScratch(id); rmSync(h.ledger, { force: true }); throw error }
    this.handles.set(id, h); return h
  }
  private async child(h: Handle, kind: 'step' | 'check', name: string, command: string, args: string[], options: SpawnOptions, input: string, timeoutMs: number, script?: Uint8Array): Promise<Raw> {
    const entry = this.intent(h, kind, name), hash = createHash('sha256')
    let tail: Buffer = Buffer.alloc(0), stdout = '', size = 0, timedOut = false
    let child: ChildProcess | undefined
    try { child = this.spawnChild(h, entry, command, args, { ...options, detached: true, stdio: ['pipe', 'pipe', 'pipe'] }); await this.register(h, entry, child) }
    catch { if (child?.pid) signalGroup(child.pid, 'SIGKILL'); return { status: 'fail', exitCode: null, excerpt: '(spawn failed)', truncated: false, sha256: hash.digest('hex'), stdout: '' } }
    const collect = (chunk: Buffer, isStdout: boolean) => { hash.update(chunk); size += chunk.length; tail = Buffer.concat([tail, chunk]).subarray(-4096); if (isStdout) stdout = (stdout + chunk.toString('utf8')).slice(-65536) }
    child.stdout?.on('data', (chunk: Buffer) => collect(chunk, true)); child.stderr?.on('data', (chunk: Buffer) => collect(chunk, false))
    child.stdin?.on('error', () => {}); child.stdin?.end(script ? Buffer.concat([script, Buffer.from(input)]) : input)
    let timer: ReturnType<typeof setTimeout>
    const exitCode = await new Promise<number | null>(resolve => {
      timer = setTimeout(() => {
        timedOut = true
        if (child.pid && entry.identity && startIdentity(child.pid) === entry.identity) signalGroup(child.pid, 'SIGKILL')
        // A detached descendant may retain inherited pipes after the group dies.
        // Closing our ends makes the deadline authoritative even in that case.
        child.stdin?.destroy(); child.stdout?.destroy(); child.stderr?.destroy()
        resolve(null)
      }, timeoutMs)
      child.once('error', () => resolve(null)); child.once('close', code => resolve(code))
    })
    clearTimeout(timer!)
    child.stdout?.removeAllListeners('data'); child.stderr?.removeAllListeners('data')
    if (child.pid && groupAlive(child.pid) && entry.identity && startIdentity(child.pid) === entry.identity) signalGroup(child.pid, 'SIGKILL')
    const deadline = Date.now() + 1000
    while (child.pid && groupAlive(child.pid) && Date.now() < deadline) await sleep(20)
    if (child.pid && !groupAlive(child.pid)) { entry.state = 'gone'; this.persist(h) }
    const excerpt = bounded(scrub(tail.toString('utf8'), h))
    return { status: timedOut ? 'timeout' : exitCode === 0 && entry.state === 'gone' ? 'pass' : 'fail', exitCode, excerpt, truncated: size > 4096, sha256: hash.digest('hex'), stdout }
  }
  async runStep(handle: LiveHandle, step: RecipeStep, timeoutMs: number): Promise<StepResult> {
    const h = this.handle(handle), started = Date.now()
    const result = await this.child(h, 'step', step.name, '/bin/sh', ['-c', step.run], { cwd: h.dir, env: this.env(h) }, '', timeoutMs)
    return { name: step.name, status: result.status, exitCode: result.exitCode, durationMs: Date.now() - started, output: { excerpt: result.excerpt, truncated: result.truncated, sha256: result.sha256 } }
  }
  async startLive(handle: LiveHandle): Promise<LiveObservation> {
    const h = this.handle(handle), deadline = Date.now() + h.plan.recipe.live.timeouts.startMs
    try {
      for (const service of h.plan.recipe.live.services) {
        const cwd = realpathSync(path.resolve(h.dir, service.cwd))
        if (cwd !== h.dir && !cwd.startsWith(h.dir + path.sep)) throw new Error('cwd')
        const [command, ...args] = service.argv
        if (!command) throw new Error('argv')
        const entry = this.intent(h, 'service', service.name)
        const child = this.spawnChild(h, entry, command, args, { cwd, env: this.env(h, { ...service.env, JERICO_SMOKE_PORT: String(service.port) }), detached: true, stdio: 'ignore' })
        const started = new Promise<boolean>(resolve => { const timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now())); child.once('spawn', () => { clearTimeout(timer); resolve(true) }); child.once('error', () => { clearTimeout(timer); resolve(false) }) })
        await this.register(h, entry, child)
        if (!await started || Date.now() > deadline) throw new Error('spawn')
      }
      return observation('started', true)
    } catch (error) { return observation('started', false, { detail: `Service start failed: ${bounded(scrub(error instanceof Error ? error.message : 'unknown error', h))}`.slice(0, 1024), timedOut: Date.now() >= deadline }) }
  }
  async probe(handle: LiveHandle): Promise<LiveObservation> {
    const h = this.handle(handle), probe = h.plan.recipe.live.ready, service = h.plan.recipe.live.services.find(s => s.name === probe.service), deadline = Date.now() + h.plan.recipe.live.timeouts.readyMs
    while (Date.now() < deadline && service) {
      if (h.entries.some(e => e.kind === 'service' && (!e.pid || !groupAlive(e.pid)))) break
      const remaining = Math.max(1, Math.min(probe.timeoutMs, deadline - Date.now()))
      try {
        if (probe.kind === 'http') {
          const result = await fetch(`http://127.0.0.1:${service.port}${probe.path ?? '/'}`, { redirect: 'manual', signal: AbortSignal.timeout(remaining) })
          await result.body?.cancel(); if (result.status === (probe.expectStatus ?? 200)) return observation('ready', true)
        } else {
          const connected = await new Promise<boolean>(resolve => { const socket = net.connect(service.port, '127.0.0.1'); socket.setTimeout(remaining); socket.once('connect', () => { socket.destroy(); resolve(true) }); socket.once('error', () => resolve(false)); socket.once('timeout', () => { socket.destroy(); resolve(false) }) })
          if (connected) return observation('ready', true)
        }
      } catch { /* retry until deadline */ }
      await sleep(Math.min(100, Math.max(0, deadline - Date.now())))
    }
    return observation('ready', false, { detail: 'readiness failed', timedOut: Date.now() >= deadline, exitCode: h.children.find(child => child.exitCode !== null)?.exitCode ?? null })
  }
  async check(handle: LiveHandle, check: LiveCheck, script: Uint8Array): Promise<LiveObservation> {
    const h = this.handle(handle)
    if (createHash('sha256').update(script).digest('hex') !== check.sha256) return observation('check', false, { check: check.name, detail: 'pinned check digest mismatch' })
    // The pinned bytes travel only over a private pipe; candidate env/cwd never
    // expose a script path. This removes trivial TMPDIR tampering, not the
    // broader same-user host risk (which requires the sandbox backend).
    const services = Object.fromEntries(h.plan.recipe.live.services.map(s => [s.name, { host: '127.0.0.1', port: s.port }]))
    const result = await this.child(h, 'check', check.name, process.execPath, ['--input-type=module', '--eval', checkLoader.replace('__SCRIPT_BYTES__', String(script.byteLength))], { cwd: h.checkTemp, env: { ...this.env(h), HOME: h.checkHome, TMPDIR: h.checkTemp } }, JSON.stringify({ version: 1, services }) + '\n', check.timeoutMs, script)
    let ok = false
    try { const value = JSON.parse(result.stdout.trim()); ok = result.status === 'pass' && value && Object.keys(value).sort().join(',') === 'ok,version' && value.version === 1 && value.ok === true } catch {}
    let detail = Buffer.from(result.excerpt, 'utf8').subarray(0, 1024).toString('utf8')
    while (Buffer.byteLength(detail) > 1024) detail = detail.slice(0, -1)
    return observation('check', ok, { check: check.name, ...(!ok ? { detail: detail || 'pinned check failed', exitCode: result.exitCode, timedOut: result.status === 'timeout' } : {}) })
  }
  async terminateOwned(handle: LiveHandle): Promise<LiveObservation> {
    if (this.cleaned.has(handle)) return observation('terminated', true)
    const h = this.handle(handle), deadline = Date.now() + h.plan.recipe.live.timeouts.teardownMs
    const active = () => h.entries.filter(e => e.state !== 'gone')
    for (const e of active()) if (e.pid && e.identity && startIdentity(e.pid) === e.identity) signalGroup(e.pid, 'SIGTERM')
    const killAt = Date.now() + Math.floor(h.plan.recipe.live.timeouts.teardownMs / 2)
    while (Date.now() < killAt && active().some(e => e.pid && groupAlive(e.pid))) await sleep(25)
    for (const e of active()) if (e.pid && e.identity && groupAlive(e.pid) && startIdentity(e.pid) === e.identity) signalGroup(e.pid, 'SIGKILL')
    while (Date.now() < deadline && active().some(e => e.pid && groupAlive(e.pid))) await sleep(25)
    for (const e of active()) if (e.pid && !groupAlive(e.pid)) e.state = 'gone'
    this.persist(h)
    return observation('terminated', active().length === 0)
  }
  async verifyGone(handle: LiveHandle): Promise<LiveObservation> {
    if (this.cleaned.has(handle)) return observation('gone', true)
    const h = this.handle(handle)
    const gone = h.entries.every(e => e.state === 'gone' && (!e.pid || !groupAlive(e.pid))) && (await Promise.all(h.plan.recipe.live.services.map(s => portFree(s.port)))).every(Boolean)
    if (gone) { this.disposeScratch(h.id); rmSync(h.ledger, { force: true }); this.cleaned.add(handle); this.handles.delete(h.id) }
    else { h.retainUntil ??= Date.now() + 24 * 60 * 60 * 1000; this.persist(h) }
    return observation('gone', gone, gone ? {} : { detail: 'owned process group or port remains' })
  }
  async recover(id: string): Promise<LiveObservation[]> {
    if (!/^[0-9a-f-]{36}$/.test(id)) return [observation('gone', false, { detail: 'invalid recovery handle' })]
    const file = path.join(this.ledgerDir, `${id}.json`)
    // Intent is durable before spawn; its ledger is removed only after proven
    // disappearance. A journalled handle without a ledger is already cleaned.
    try {
      const stat = lstatSync(file); if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) throw new Error('ledger')
      const ledger = JSON.parse(readFileSync(file, 'utf8')) as { id: string; entries: Entry[]; ports: number[] }
      if (ledger.id !== id || !Array.isArray(ledger.entries) || !Array.isArray(ledger.ports)) throw new Error('ledger')
      let uncertain = false
      for (const entry of ledger.entries) {
        if (entry.state === 'gone') continue
        if (!entry.pid || !Number.isSafeInteger(entry.pid) || entry.pid <= 1 || !entry.identity || (groupAlive(entry.pid) && startIdentity(entry.pid) !== entry.identity)) { uncertain = true; continue }
        if (groupAlive(entry.pid)) signalGroup(entry.pid, 'SIGTERM')
      }
      await sleep(250)
      for (const entry of ledger.entries) if (entry.state !== 'gone' && entry.pid && groupAlive(entry.pid) && startIdentity(entry.pid) === entry.identity) signalGroup(entry.pid, 'SIGKILL')
      const deadline = Date.now() + 2000
      while (Date.now() < deadline && ledger.entries.some(e => e.pid && groupAlive(e.pid))) await sleep(25)
      const gone = !uncertain && !ledger.entries.some(e => e.pid && groupAlive(e.pid)) && (await Promise.all(ledger.ports.map(portFree))).every(Boolean)
      if (gone) {
        this.disposeScratch(id); rmSync(file, { force: true })
        const handle = this.handles.get(id)
        if (handle) { this.cleaned.add(handle); this.handles.delete(id) }
      }
      // This proves only disappearance; the job manager records recovery as
      // failed, never as a successful differential or live smoke.
      return [observation('gone', gone, { detail: gone ? 'recovered after interruption' : 'recovery incomplete' })]
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [observation('gone', true, { detail: 'no outstanding handle' })]
      return [observation('gone', false, { detail: 'recovery unavailable' })]
    }
  }
  async cancel(handle: LiveHandle): Promise<void> { await this.terminateOwned(handle); await this.verifyGone(handle) }
  shutdownSync(): void { for (const h of this.handles.values()) for (const e of h.entries) if (e.state !== 'gone' && e.pid && startIdentity(e.pid) === e.identity) signalGroup(e.pid, 'SIGKILL') }
}
