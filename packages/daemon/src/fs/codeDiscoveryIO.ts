import type { ChildProcess } from 'node:child_process'
import { constants, type BigIntStats } from 'node:fs'
import { access, lstat, readlink, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { CODE_DISCOVERY_MAX_JOBS, isCodeDiscoveryRelativePath } from '@jerico/shared'

export const WINDOWS = process.platform === 'win32'
export const NULL_DEVICE = WINDOWS ? 'NUL' : '/dev/null'

const MAX_IO_BATCHES = CODE_DISCOVERY_MAX_JOBS * 4
const KILL_GRACE_MS = 200
const ROOT_COMPLETION_CHECK_MS = 250
const DARWIN_ROOT_ALIASES = new Set(['/etc', '/tmp', '/var'])
let activeIOBatches = 0

export class DiscoveryIOBusyError extends Error {}

/** Let a job settle on abort while keeping the native work charged until it drains. */
export async function waitForDiscoveryIO<T>(signal: AbortSignal, check: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  if (activeIOBatches >= MAX_IO_BATCHES) throw new DiscoveryIOBusyError()
  activeIOBatches++
  const work = Promise.resolve().then(() => {
    signal.throwIfAborted()
    return check()
  }).finally(() => { activeIOBatches-- })
  let abort!: () => void
  try {
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
    })
    return await Promise.race([work, cancelled])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export function discoveryEnvironment(executablePath: string): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(GIT_|PATH$|RIPGREP_CONFIG_PATH$)/i.test(key)) delete env[key]
  }
  return {
    ...env,
    PATH: executablePath.split(path.delimiter).filter(dir => path.isAbsolute(dir)).join(path.delimiter),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: NULL_DEVICE,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  }
}

export async function resolveDiscoveryExecutable(
  command: 'git' | 'rg', env: NodeJS.ProcessEnv, signal: AbortSignal,
): Promise<string | undefined> {
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    signal.throwIfAborted()
    if (!dir) continue
    const executable = path.join(dir, WINDOWS ? `${command}.exe` : command)
    try {
      if (!(await stat(executable)).isFile()) continue
      signal.throwIfAborted()
      await access(executable, constants.X_OK)
      return executable
    } catch { /* try the next absolute PATH directory */ }
  }
  return undefined
}

export function stopDiscoveryChildOnAbort(child: ChildProcess, signal: AbortSignal): () => void {
  let closed = false
  let escalation: ReturnType<typeof setTimeout> | undefined
  const kill = (sig: NodeJS.Signals) => {
    if (child.pid === undefined) return
    try {
      if (WINDOWS) child.kill(sig)
      else process.kill(-child.pid, sig)
    } catch { /* exited before the signal */ }
  }
  const stop = () => {
    if (closed || escalation) return
    kill('SIGTERM')
    escalation = setTimeout(() => kill('SIGKILL'), KILL_GRACE_MS)
    escalation.unref()
  }
  child.once('close', () => {
    closed = true
    signal.removeEventListener('abort', stop)
    if (escalation) clearTimeout(escalation)
  })
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) stop()
  return stop
}

interface PathEntry {
  name: string
  stat: BigIntStats
}

export type CodeDiscoveryRoot = PathEntry

export async function resolveCodeRoot(cwd: string, signal: AbortSignal): Promise<CodeDiscoveryRoot> {
  const absolute = path.resolve(cwd)
  const base = path.parse(absolute).root
  const components = cwd.slice(path.parse(cwd).root.length).split(WINDOWS ? /[\\/]/ : '/')
  const parents: Array<{ lexical: string; name: string; stat?: BigIntStats }> = [{ lexical: base, name: base }]
  const walked: PathEntry[] = []
  for (const component of components) {
    if (!component || component === '.') continue
    if (component === '..') {
      if (parents.length > 1) parents.pop()
      continue
    }
    const parent = parents.at(-1)!
    const lexical = path.join(parent.lexical, component)
    const entry = path.join(parent.name, component)
    signal.throwIfAborted()
    const info = await lstat(entry, { bigint: true })
    walked.push({ name: entry, stat: info })
    if (info.isDirectory()) {
      parents.push({ lexical, name: entry, stat: info })
      continue
    }
    if (!info.isSymbolicLink()) throw new Error('Invalid discovery root component')
    signal.throwIfAborted()
    const target = path.resolve(parent.name, await readlink(entry))
    const darwinAlias = process.platform === 'darwin' && entry === lexical && DARWIN_ROOT_ALIASES.has(lexical)
      && target === path.join('/private', lexical)
    // An interior alias may resolve to a previously checked ancestor. A
    // symlink at the bound folder would widen or redirect the job's scope.
    const allowed = darwinAlias ? target : lexical === absolute ? undefined
      : parents.find(candidate => candidate.lexical === target || candidate.name === target)?.name
    if (!allowed || await realpath(entry) !== (darwinAlias ? allowed : await realpath(allowed))) throw new Error('Discovery root escapes its bound path')
    parents.push({ lexical, name: allowed })
  }

  signal.throwIfAborted()
  const observed = parents.at(-1)!
  const name = await realpath(absolute)
  // Recheck every walked component, including links and entries popped by '..'.
  for (const entry of walked) {
    signal.throwIfAborted()
    const current = await lstat(entry.name, { bigint: true })
    if (!sameDiscoveryEntry(entry.stat, current)) throw new Error('Invalid discovery root')
  }
  if (await realpath(observed.name) !== name || name.split(path.sep).some(segment => segment.toLowerCase() === '.git')) {
    throw new Error('Invalid discovery root')
  }
  signal.throwIfAborted()
  const stat = await lstat(name, { bigint: true })
  signal.throwIfAborted()
  if (!stat.isDirectory() || (observed.stat && !sameRootIdentity(observed.stat, stat))) {
    throw new Error('Discovery root changed during resolution')
  }
  return { name, stat }
}

function sameRootIdentity(before: BigIntStats, after: BigIntStats): boolean {
  return before.dev === after.dev && before.ino === after.ino
}

export async function verifyCodeRoot(cwd: string, root: CodeDiscoveryRoot, signal: AbortSignal): Promise<void> {
  const current = await waitForDiscoveryIO(signal, () => resolveCodeRoot(cwd, signal))
  if (current.name !== root.name || !sameRootIdentity(root.stat, current.stat)) {
    throw new Error('Discovery root changed during the job')
  }
}

export async function verifyCodeRootAtCompletion(cwd: string, root: CodeDiscoveryRoot, signal: AbortSignal): Promise<void> {
  // A partial result also needs a fresh identity check after the work timer expires.
  const controller = new AbortController()
  const abort = () => controller.abort(signal.reason)
  const timer = setTimeout(() => controller.abort(new Error('Discovery root completion check timed out')), ROOT_COMPLETION_CHECK_MS)
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  try {
    await verifyCodeRoot(cwd, root, controller.signal)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

function isContained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

export function sameDiscoveryEntry(before: BigIntStats, after: BigIntStats): boolean {
  return before.dev === after.dev && before.ino === after.ino && before.mode === after.mode
}

export async function verifyCodeFileSnapshot(entries: PathEntry[], signal: AbortSignal): Promise<boolean> {
  // Check from the leaf back to the trusted root, as a changed ancestor can
  // turn a regular leaf into an escape even if the leaf is not itself a link.
  for (let index = entries.length - 1; index >= 0; index--) {
    signal.throwIfAborted()
    const entry = entries[index]!
    if (!sameDiscoveryEntry(entry.stat, await lstat(entry.name, { bigint: true }))) return false
  }
  return true
}

export async function snapshotCodeFile(
  root: CodeDiscoveryRoot, relative: string, signal: AbortSignal,
): Promise<{ entries: PathEntry[]; file: PathEntry } | 'exclude' | 'skipped'> {
  if (!isCodeDiscoveryRelativePath(relative)) return 'skipped'
  const segments = relative.split('/')
  // Reject Windows aliases and device names before building a native path.
  if (WINDOWS && segments.some(segment =>
    /[\\:<>|"\x00-\x1f?*]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment))) return 'skipped'
  if (!isContained(root.name, path.join(root.name, ...segments))) return 'skipped'

  const entries = [root]
  let name = root.name
  let canonicalPrefix = root.name
  for (const [index, segment] of segments.entries()) {
    signal.throwIfAborted()
    name = path.join(name, segment)
    const stat = await lstat(name, { bigint: true })
    if (stat.isSymbolicLink() || (index === segments.length - 1 ? !stat.isFile() : !stat.isDirectory())) return 'exclude'
    entries.push({ name, stat })
    if (!WINDOWS && name.includes('\\')) continue
    canonicalPrefix = name
  }

  // Bun/macOS realpath treats POSIX backslashes as separators. Canonicalize
  // the prefix before a backslash and recheck native entry identities.
  signal.throwIfAborted()
  const canonical = await realpath(canonicalPrefix)
  const canonicalRelative = path.relative(root.name, canonical)
  const withinRoot = canonicalPrefix === root.name ? canonicalRelative === '' : isContained(root.name, canonical)
  if (!withinRoot || canonicalRelative.split(path.sep).some(segment => segment.toLowerCase() === '.git')) return 'skipped'
  if (!await verifyCodeFileSnapshot(entries, signal)) return 'skipped'
  return { entries, file: entries[entries.length - 1]! }
}
