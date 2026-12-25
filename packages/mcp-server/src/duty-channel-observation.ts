/** Optional, content-free observation for a single authenticated private adapter.
 * All observer failures invalidate evidence, never native delivery. */
import { constants, closeSync, fstatSync, fstat as fstatCallback, lstatSync, openSync, readSync, realpathSync, write as writeCallback, type Stats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { promisify } from 'node:util'
import type { NativeBinding } from './duty-channel-core.js'

export type PublicationKind = 'probe' | 'hint'
export interface PublicationObserver { attempt(kind: PublicationKind): void; settled(kind: PublicationKind, result: 'returned' | 'rejected'): void; invalidate(): void; close(): void }
const writeAsync = promisify(writeCallback)
const fstatAsync = promisify(fstatCallback)
const uid = () => { if (typeof process.getuid !== 'function') throw Error('uid_unavailable'); const value = process.getuid(); if (!Number.isSafeInteger(value) || value < 0) throw Error('uid_unavailable'); return value }
const own = (st: Stats) => st.uid === uid() && (st.mode & 0o077) === 0
const exact = (v: unknown, keys: string[]): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join(',') === [...keys].sort().join(',')
const directory = (p: string) => { const s = lstatSync(p); if (!s.isDirectory() || s.isSymbolicLink() || !own(s) || realpathSync(p) !== p) throw Error('private_directory') }
const file = (p: string) => { const fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW); try { const s = fstatSync(fd), l = lstatSync(p); if (!s.isFile() || !l.isFile() || l.isSymbolicLink() || !own(s) || !own(l) || s.nlink !== 1 || l.nlink !== 1 || s.dev !== l.dev || s.ino !== l.ino || realpathSync(p) !== p || s.size > 16384) throw Error('private_file'); const b=Buffer.alloc(s.size); if (readSync(fd,b,0,b.length,0)!==b.length || fstatSync(fd).size!==s.size) throw Error('private_file_changed'); return JSON.parse(b.toString('utf8')) as unknown } finally { closeSync(fd) } }

/** Called only after the stdio lease has authenticated the attached binding.
 * HOME and cwd are the actual child values; no inherited harness marker is assumed. */
export function createPrivatePublicationObserver(binding: NativeBinding): PublicationObserver | undefined {
  let fd: number | undefined
  try {
    uid()
    if (!process.env['HOME']) return undefined
    const home = realpathSync(process.env['HOME']), root = path.dirname(home), project = path.join(root, 'project')
    if (home !== path.join(root, 'home') || !/^jerico-sdv1-isolated-[A-Za-z0-9_-]+$/.test(path.basename(root))) return undefined
    const cwd = realpathSync(process.cwd())
    if (cwd !== project && !cwd.startsWith(project + path.sep)) return undefined
    for (const d of [root, home, path.join(root, 'tmp'), project, path.join(home, '.jerico'), path.join(home, '.jerico', 'profiles')]) directory(d)
    let component = project; for (const part of path.relative(project, cwd).split(path.sep).filter(Boolean)) { component = path.join(component, part); directory(component) }
    if (process.env['TMPDIR'] && realpathSync(process.env['TMPDIR']) !== path.join(root, 'tmp')) return undefined
    const context = file(path.join(root, 'native-adapter-observation-context.json'))
    if (!exact(context, ['version', 'profile']) || context.version !== 1 || typeof context.profile !== 'string' || !/^sdv1-[0-9]+-[0-9]+$/.test(context.profile) || (process.env['BRIDGE_PROFILE'] && process.env['BRIDGE_PROFILE'] !== context.profile)) return undefined
    const profile = path.join(home, '.jerico', 'profiles', context.profile); directory(profile)
    const config = file(path.join(profile, 'settings.json'))
    if (!config || typeof config !== 'object' || Array.isArray(config) || (config as Record<string, unknown>).dutyNativeChannel !== 'development') return undefined
    const target = file(path.join(root, 'native-observation-target.json'))
    if (!exact(target, ['version','ownerId','workspaceId','projectId','daemonId','agentId','spawnAttemptId']) || target.version !== 1 || typeof target.daemonId !== 'string' || !target.daemonId || !(['ownerId','workspaceId','projectId','agentId','spawnAttemptId'] as const).every(k => target[k] === binding[k])) return undefined
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(binding.adapterGeneration)) return undefined
    const name = 'native-adapter-' + binding.adapterGeneration
    const journal = path.join(root, name + '.jsonl'), request = path.join(root, name + '.request.json')
    fd = openSync(journal, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    const stat = fstatSync(fd); if (!stat.isFile() || !own(stat) || stat.nlink !== 1 || stat.size !== 0) throw Error('private_journal')
    const ownedFd = fd; fd = undefined
    return new Journal(ownedFd, journal, request, stat.dev, stat.ino, Object.freeze({ ...binding }))
  } catch { if (fd !== undefined) try { closeSync(fd) } catch {} ; return undefined }
}

class Journal implements PublicationObserver {
  private lost = false; private closed = false; private sequence = 0; private size = 0; private queued = 0; private pending = 0
  private counts = { probeAttempted: 0, probeReturned: 0, probeRejected: 0, hintAttempted: 0, hintReturned: 0, hintRejected: 0 }
  private queue: Promise<void> = Promise.resolve(); private readonly producer = randomUUID(); private lastRequest = ''; private readonly seen = new Set<string>(); private polling = false
  private readonly timer: ReturnType<typeof setInterval>
  constructor(private readonly fd: number, private readonly journal: string, private readonly request: string, private readonly dev: number, private readonly ino: number, private readonly binding: NativeBinding) {
    this.enqueue('birth'); this.timer = setInterval(() => { void this.poll() }, 1000); this.timer.unref()
  }
  invalidate() { this.lost = true }
  private enqueue(type: 'birth'|'attempt'|'returned'|'rejected'|'bookend', kind?: PublicationKind, requestId?: string) {
    if (this.closed || this.lost) return
    if (this.queued >= 256 || this.sequence >= 4096) { this.invalidate(); return }
    const record = { version: 1, sequence: ++this.sequence, type, producer: this.producer, pid: process.pid, monotonicNs: process.hrtime.bigint().toString(), binding: this.binding, counts: { ...this.counts }, pending: this.pending, ...(kind ? { kind } : {}), ...(requestId ? { requestId } : {}) }
    const bytes = Buffer.from(JSON.stringify(record) + '\n')
    if (this.size + bytes.length > 4 * 1024 * 1024) { this.invalidate(); return }
    const position = this.size; this.size += bytes.length; this.queued++
    this.queue = this.queue.then(async () => {
      if (this.lost || this.closed) return
      const [s, p] = await Promise.all([fstatAsync(this.fd), lstat(this.journal)])
      if (!s.isFile() || !p.isFile() || p.isSymbolicLink() || !own(s) || !own(p) || s.nlink !== 1 || p.nlink !== 1 || s.dev !== this.dev || s.ino !== this.ino || p.dev !== this.dev || p.ino !== this.ino || s.size !== position) throw Error('journal_changed')
      const result = await writeAsync(this.fd, bytes, 0, bytes.length, position)
      if (result.bytesWritten !== bytes.length) throw Error('journal_partial')
    }).catch(() => { this.invalidate() }).finally(() => { this.queued-- })
  }
  attempt(kind: PublicationKind) {
    if (this.closed || this.lost) return
    const key = kind === 'probe' ? 'probeAttempted' : 'hintAttempted'
    if (this.pending >= 16 || !Number.isSafeInteger(this.counts[key] + 1)) { this.invalidate(); return }
    this.pending++; this.counts[key]++; this.enqueue('attempt', kind)
  }
  settled(kind: PublicationKind, result: 'returned'|'rejected') {
    if (this.closed || this.lost) return
    if (this.pending < 1) { this.invalidate(); return }
    const key = (kind + (result === 'returned' ? 'Returned' : 'Rejected')) as keyof typeof this.counts
    if (!Number.isSafeInteger(this.counts[key] + 1)) { this.invalidate(); return }
    this.pending--; this.counts[key]++; this.enqueue(result, kind)
  }
  private async poll() {
    if (this.closed || this.lost || this.polling) return
    this.polling = true
    try {
      const handle = await open(this.request, constants.O_RDONLY | constants.O_NOFOLLOW)
      let request: unknown
      try {
        const [s, p] = await Promise.all([handle.stat(), lstat(this.request)])
        if (!s.isFile() || !p.isFile() || p.isSymbolicLink() || !own(s) || !own(p) || s.nlink !== 1 || p.nlink !== 1 || s.dev !== p.dev || s.ino !== p.ino || s.size > 1024) { this.invalidate(); return }
        const bytes=Buffer.alloc(s.size), result=await handle.read(bytes,0,bytes.length,0)
        if (result.bytesRead!==bytes.length || (await handle.stat()).size!==s.size) { this.invalidate(); return }
        request = JSON.parse(bytes.toString('utf8'))
      } finally { await handle.close() }
      if (!exact(request, ['version','producer','requestId']) || request.version !== 1 || request.producer !== this.producer || typeof request.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(request.requestId)) { this.invalidate(); return }
      if (request.requestId === this.lastRequest) return
      if (this.seen.has(request.requestId) || this.seen.size >= 4096) { this.invalidate(); return }
      this.lastRequest = request.requestId; this.seen.add(request.requestId); this.enqueue('bookend', undefined, request.requestId)
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.invalidate() } finally { this.polling = false }
  }
  close() { if (this.closed) return; this.closed = true; clearInterval(this.timer); void this.queue.finally(() => { try { closeSync(this.fd) } catch {} }) }
}
