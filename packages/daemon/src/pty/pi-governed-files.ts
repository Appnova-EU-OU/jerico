// Reads for the profiles without write access. This code runs in its own child
// process, which holds no login and no Bridge credential. Every path is a claim
// from the model: it is resolved, opened without following a link, and compared
// with the opened file again before a byte leaves this module.
import { constants, type BigIntStats } from 'node:fs'
import fs from 'node:fs'
import path from 'node:path'
import type { PiControlFrame } from '@jerico/shared'
import { limitResult, type LimitedText } from './pi-governed-text.js'

type FileArgs = Record<string, string | number | boolean>
export interface PiFileScope {
  /** Canonical working directory. */
  root: string
  /** Canonical directories that are never readable, also inside the root. */
  denied: readonly string[]
}

/** The message goes to the model, so it never names a resolved path. */
export class PiFileRefusal extends Error {}

const scanBytes = 64 * 1024 * 1024
const searchFileBytes = 1024 * 1024
const searchMs = 10_000
const searchEntries = 50_000
const listEntries = 5_000

const inside = (root: string, target: string): boolean =>
  target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep)

const sameFile = (a: BigIntStats, b: BigIntStats): boolean =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs

/** The text form of a path, before the file system is asked anything. */
export function relativePath(value: unknown): string {
  const text = value === undefined ? '.' : value
  if (typeof text !== 'string' || !text || text.length > 4096 || text.includes('\0')) throw new PiFileRefusal('invalid path')
  if (path.isAbsolute(text) || text.startsWith('~')) throw new PiFileRefusal('use a path relative to the project folder')
  if (text.split(/[\\/]/).includes('..')) throw new PiFileRefusal('".." is not allowed in a path')
  return path.normalize(text)
}

/** Follows links, then refuses everything outside the root. Works below Node's permission model. */
export function resolveInside(scope: PiFileScope, value: unknown): string {
  const relative = relativePath(value)
  let real: string
  try { real = fs.realpathSync.native(path.join(scope.root, relative)) }
  catch { throw new PiFileRefusal('not found or not readable') }
  if (!inside(scope.root, real) || scope.denied.some(dir => inside(dir, real))) {
    throw new PiFileRefusal('this path is outside the project folder')
  }
  return real
}

/**
 * Opens a regular file and proves that the open file is the one the checked
 * path names. `verify` repeats the proof: call it after the last read.
 */
function openChecked(scope: PiFileScope, value: unknown): { fd: number; size: number; verify(): void } {
  const real = resolveInside(scope, value)
  // A device or pipe is refused before it is opened: opening one can have effects.
  let before: BigIntStats
  try { before = fs.lstatSync(real, { bigint: true }) } catch { throw new PiFileRefusal('not found or not readable') }
  if (!before.isFile()) throw new PiFileRefusal(before.isDirectory() ? 'this is a folder' : 'not a regular file')
  let fd: number
  try { fd = fs.openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) }
  catch { throw new PiFileRefusal('not found or not readable') }
  const verify = (): void => {
    let held: BigIntStats
    let named: BigIntStats
    try {
      held = fs.fstatSync(fd, { bigint: true })
      named = fs.lstatSync(resolveInside(scope, value), { bigint: true })
    } catch { throw new PiFileRefusal('the file changed during the read, try again') }
    if (!held.isFile() || !sameFile(before, held) || !sameFile(held, named)) {
      throw new PiFileRefusal('the file changed during the read, try again')
    }
  }
  try { verify() } catch (error) { fs.closeSync(fd); throw error }
  return { fd, size: Number(before.size), verify }
}

const count = (value: unknown, fallback: number, max: number): number => {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new PiFileRefusal('line numbers start at 1')
  return Math.min(value as number, max)
}

function readFile(scope: PiFileScope, args: FileArgs): LimitedText {
  const offset = count(args.offset, 1, Number.MAX_SAFE_INTEGER)
  const limit = count(args.limit, 2000, 2000)
  const file = openChecked(scope, args.path)
  try {
    const kept: Buffer[] = []
    let keptBytes = 0
    let line = 1
    let scanned = 0
    let truncated = false
    const chunk = Buffer.alloc(64 * 1024)
    read: while (true) {
      const size = fs.readSync(file.fd, chunk, 0, chunk.length, null)
      if (size === 0) break
      if (scanned === 0 && chunk.subarray(0, Math.min(size, 8192)).includes(0)) throw new PiFileRefusal('this is a binary file')
      scanned += size
      let from = line >= offset ? 0 : -1
      for (let at = chunk.indexOf(10); at >= 0 && at < size; at = chunk.indexOf(10, at + 1)) {
        line++
        if (from < 0 && line >= offset) from = at + 1
        if (line >= offset + limit) {
          kept.push(Buffer.from(chunk.subarray(from, at + 1)))
          truncated = at + 1 < size || scanned < file.size
          break read
        }
      }
      if (from >= 0 && from < size) { kept.push(Buffer.from(chunk.subarray(from, size))); keptBytes += size - from }
      // One extra chunk lets limitResult report the cut.
      if (keptBytes > 512 * 1024 || scanned >= scanBytes) { truncated = scanned < file.size; break }
    }
    file.verify()
    if (scanned > 0 && kept.length === 0 && line < offset) throw new PiFileRefusal(`the file has only ${line} lines`)
    return limitResult(Buffer.concat(kept).toString('utf8'), truncated)
  } finally {
    fs.closeSync(file.fd)
  }
}

/** Walks without following links, in name order. A folder that cannot be read is left out. */
async function* walk(scope: PiFileScope, start: string, recursive: boolean): AsyncGenerator<{ path: string; entry: fs.Dirent }> {
  const stack = [start]
  let pause = 0
  while (stack.length > 0) {
    const dir = stack.pop()!
    if (scope.denied.some(denied => inside(denied, dir))) continue
    let entries: fs.Dirent[]
    try {
      // A folder that became a link between the listing and now is not followed.
      if (fs.realpathSync.native(dir) !== dir) continue
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch { continue }
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    const folders: string[] = []
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (scope.denied.some(denied => inside(denied, full))) continue
      yield { path: full, entry }
      if (recursive && entry.isDirectory() && entry.name !== '.git' && entry.name !== 'node_modules') folders.push(full)
    }
    stack.push(...folders.reverse())
    // Other requests run between folders.
    if (++pause % 32 === 0) await new Promise(resolve => setImmediate(resolve))
  }
}

async function listFiles(scope: PiFileScope, args: FileArgs): Promise<LimitedText> {
  const start = resolveInside(scope, args.path)
  if (!fs.lstatSync(start).isDirectory()) throw new PiFileRefusal('not a folder')
  const lines: string[] = []
  let truncated = false
  for await (const { path: full, entry } of walk(scope, start, args.recursive === true)) {
    if (lines.length >= listEntries) { truncated = true; break }
    const mark = entry.isDirectory() ? '/' : entry.isSymbolicLink() ? '@' : ''
    // A file name can hold a line break. One entry is always one line.
    lines.push((path.relative(scope.root, full) + mark).replace(/[\r\n]/g, '�'))
  }
  return limitResult(lines.join('\n'), truncated)
}

async function searchFiles(scope: PiFileScope, args: FileArgs): Promise<LimitedText> {
  const query = args.query
  if (typeof query !== 'string' || !query || query.length > 1000 || query.includes('\n')) throw new PiFileRefusal('query must be one line of text')
  const fold = args.ignoreCase === true
  const needle = fold ? query.toLowerCase() : query
  const start = resolveInside(scope, args.path)
  const until = Date.now() + searchMs
  const found: string[] = []
  let bytes = 0
  let entries = 0
  let truncated = false
  const scan = (full: string): void => {
    const relative = path.relative(scope.root, full)
    let file: ReturnType<typeof openChecked>
    try { file = openChecked(scope, relative) } catch { return }
    try {
      if (file.size === 0) return
      if (file.size > searchFileBytes) { truncated = true; return }
      const content = Buffer.alloc(file.size)
      let used = 0
      while (used < content.length) {
        const size = fs.readSync(file.fd, content, used, content.length - used, null)
        if (size === 0) break
        used += size
      }
      if (content.subarray(0, 8192).includes(0)) return
      const matches: string[] = []
      content.toString('utf8').split('\n').forEach((line, index) => {
        if (!(fold ? line.toLowerCase() : line).includes(needle)) return
        matches.push(`${relative.replace(/[\r\n]/g, '�')}:${index + 1}:${line.length > 400 ? `${line.slice(0, 400)}…` : line}`)
      })
      file.verify()
      for (const match of matches) { found.push(match); bytes += match.length }
    } catch {
      // A file that changed meanwhile contributes nothing.
      truncated = true
    } finally {
      fs.closeSync(file.fd)
    }
  }
  if (fs.lstatSync(start).isFile()) scan(start)
  else {
    for await (const { path: full, entry } of walk(scope, start, true)) {
      if (Date.now() > until || ++entries > searchEntries || found.length > 2000 || bytes > 512 * 1024) { truncated = true; break }
      if (entry.isFile()) scan(full)
    }
  }
  return limitResult(found.length > 0 ? found.join('\n') : 'no match', truncated)
}

export async function runFileRequest(
  scope: PiFileScope, request: PiControlFrame<'supervisorToFileChild'>,
): Promise<{ t: 'result'; id: number; ok: boolean; text: string; truncated: boolean }> {
  try {
    const result = request.op === 'read' ? readFile(scope, request.args)
      : request.op === 'list' ? await listFiles(scope, request.args)
        : await searchFiles(scope, request.args)
    return { t: 'result', id: request.id, ok: true, ...result }
  } catch (error) {
    const text = error instanceof PiFileRefusal ? error.message : 'not found or not readable'
    return { t: 'result', id: request.id, ok: false, text, truncated: false }
  }
}
