/**
 * Microsoft Store (MSIX) build only.
 *
 * The package installs under ...\WindowsApps\<package>_<version>_..., and Windows refuses to run
 * an exe there for a process that has no package identity: an agent CLI started in a Jerico
 * terminal gets "access denied" when it starts the stdio MCP server from the daemon's own path.
 * The path also changes with every update.
 *
 * So the daemon keeps a copy of itself in the user's profile and hands THAT path to other
 * processes. Everywhere else (NSIS, npm, macOS) the path is returned unchanged.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { getStoreExeCopyPath } from './profile.js'

/** A pkg binary running from a WindowsApps folder (on any drive) is the Store build. */
export function isStorePackagedExe(
  execPath: string = process.execPath,
  platform: NodeJS.Platform = process.platform,
  packaged: boolean = (process as { pkg?: unknown }).pkg !== undefined,
): boolean {
  return platform === 'win32' && packaged && /[\\/]WindowsApps[\\/][^\\/]+[\\/]/i.test(execPath)
}

export const storeExeFs = { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync }
export type StoreExeFs = typeof storeExeFs
export type StoreExeLock = <T>(target: string, action: () => T) => T
export interface StoreExeDeps { fs: StoreExeFs; lock: StoreExeLock; target: () => string; isStore: (source: string) => boolean; now: () => number; allowMoveAside: boolean }
// Running-image EPERM was observed in Desktop Build run 47224980710. Packaged binding and
// writer exclusion were observed in run 47021592011; move-aside is covered by store-exe.win32.test.ts
// in desktop.yml's Windows daemon tests.
const EPERM_IS_RUNNING_IMAGE_LOCK = process.platform === 'win32'
export const storeExeDeps: StoreExeDeps = {
  // Move-aside runs under the writer lock and re-verifies the target is unchanged; any failure keeps the old copy.
  fs: storeExeFs, target: getStoreExeCopyPath, isStore: isStorePackagedExe, now: Date.now, allowMoveAside: process.platform === 'win32',
  // Lazy: non-Store callers must never load the native binding. The binding lives in its own
  // bundle (dist/store-lock.cjs) so the main bundle stays engine-free; the literal relative require
  // is what lets pkg embed it.
  lock: (target, action) => (require('./store-lock.cjs') as { withStoreExeLock: StoreExeLock }).withStoreExeLock(target, action),
}

const digest = (file: string, fs: StoreExeFs): string => createHash('sha256').update(fs.readFileSync(file)).digest('hex')

/** Left behind by a replace while the previous copy was still running. */
function sweepOldCopies(target: string, fs: StoreExeFs): void {
  const dir = path.dirname(target)
  const prefix = `${path.basename(target)}.`
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(prefix) || !(name.endsWith('.old') || name.endsWith('.tmp'))) continue
      // Still running: Windows refuses, and a later call removes it.
      try { fs.rmSync(path.join(dir, name), { force: true }) } catch { /* in use */ }
    }
  } catch { /* best effort */ }
}

/** Make `target` byte-identical to `source`. Safe while an older copy is running. */
export function refreshStoreExeCopy(source: string, target: string, deps: StoreExeDeps = storeExeDeps): 'current' | 'copied' {
  return deps.lock(target, () => refreshUnlocked(source, target, deps.fs, deps.allowMoveAside))
}

function refreshUnlocked(source: string, target: string, fs: StoreExeFs, allowMoveAside: boolean): 'current' | 'copied' {
  const slot = `${target}.rollback`
  if (!fs.existsSync(target) && fs.existsSync(slot)) fs.renameSync(slot, target)
  if (fs.existsSync(target) && fs.existsSync(slot)) {
    try { fs.renameSync(slot, `${target}.${randomUUID()}.old`) }
    catch (err) { console.warn('[daemon] store.exe_copy.retire_failed', String(err)) }
  }
  if (fs.existsSync(target)) sweepOldCopies(target, fs)
  try {
    if (fs.existsSync(target) && fs.statSync(target).size === fs.statSync(source).size && digest(target, fs) === digest(source, fs)) return 'current'
  } catch { /* still attempt direct replacement when the existing copy cannot be read */ }
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const temp = `${target}.${randomUUID()}.tmp`
  let stage = temp
  try {
    fs.writeFileSync(temp, fs.readFileSync(source), { flag: 'wx', mode: 0o700 })
    const before = fs.existsSync(target) ? fs.lstatSync(target) : undefined
    let previousDigest: string | undefined
    try { if (before?.isFile()) previousDigest = digest(target, fs) } catch { /* move-aside requires a readable snapshot */ }
    try { fs.renameSync(stage, target) }
    catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (!allowMoveAside) throw err
      if (fs.existsSync(slot)) throw err
      if (code !== 'EBUSY' && !(EPERM_IS_RUNNING_IMAGE_LOCK && code === 'EPERM')) throw err
      if (!before?.isFile() || previousDigest === undefined || !fs.existsSync(target)) throw err
      const after = fs.lstatSync(target)
      if (!after.isFile() || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino || digest(target, fs) !== previousDigest) throw err
      // Prove the stage itself can be renamed before touching the stable target.
      const probe = `${target}.${randomUUID()}.tmp`
      fs.renameSync(stage, probe); stage = probe
      fs.renameSync(target, slot)
      try { fs.renameSync(stage, target) }
      catch (promotionError) {
        try { fs.renameSync(slot, target) } catch { /* slot remains for entry recovery */ }
        throw promotionError
      }
      fs.renameSync(slot, `${target}.${randomUUID()}.old`)
    }
  } finally {
    try { fs.rmSync(stage, { force: true }) } catch { /* best effort */ }
  }
  sweepOldCopies(target, fs)
  return 'copied'
}

/** Remove only the Store copy and its owned residue while holding the writer lock. */
export function removeStoreExeCopy(target: string, deps: StoreExeDeps = storeExeDeps): void {
  if (!deps.fs.existsSync(path.dirname(target))) return
  const prefix = `${path.basename(target)}.`
  const owned = (name: string) => name === path.basename(target) || name === `${path.basename(target)}.rollback` ||
    (name.startsWith(prefix) && (name.endsWith('.tmp') || name.endsWith('.old')))
  // The writer lock's own SQLite file (and its sidecars) cannot be deleted while the lock is held,
  // so it is removed after the lock closes. Exact names only: no globbing of unknown content.
  const lockBase = `${path.basename(target)}.lock.sqlite`
  const lockFiles = [lockBase, `${lockBase}-journal`, `${lockBase}-wal`, `${lockBase}-shm`]
  const names0 = deps.fs.readdirSync(path.dirname(target))
  if (!names0.some(owned) && !names0.some(n => lockFiles.includes(n))) return
  const errors: unknown[] = []
  // Phase 1 failing (lock cannot be taken, or in-lock removal failed) must not skip the lock-file
  // sweep: remove what can still be removed, then report every failure.
  if (names0.some(owned)) {
    try {
      deps.lock(target, () => {
        const names = deps.fs.readdirSync(path.dirname(target))
        const inLock: unknown[] = []
        for (const name of names) {
          if (owned(name)) {
            try { deps.fs.rmSync(path.join(path.dirname(target), name), { force: true }) } catch (err) { inLock.push(err) }
          }
        }
        if (inLock.length) throw new AggregateError(inLock, 'Store executable cleanup failed')
      })
    } catch (err) {
      errors.push(err)
    }
  }
  try {
    for (const name of deps.fs.readdirSync(path.dirname(target))) {
      if (lockFiles.includes(name)) {
        try { deps.fs.rmSync(path.join(path.dirname(target), name), { force: true }) } catch (err) { errors.push(err) }
      }
    }
  } catch (err) {
    errors.push(err)
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length) throw new AggregateError(errors, 'Store executable cleanup failed')
}

let refreshed: string | undefined
const failures = new Map<string, { count: number; retryAt: number }>()

/**
 * The daemon exe as a process outside the package can start it. Copies at most once per daemon
 * run (and again if the copy disappears). Never throws: a failed refresh keeps an older copy,
 * which still serves MCP, and without one the package path is returned and logged.
 */
export function agentVisibleExe(
  source: string = process.execPath,
  target?: string,
  deps: StoreExeDeps = storeExeDeps,
): string {
  if (!deps.isStore(source)) return source
  target ??= deps.target()
  if (refreshed === target && deps.fs.existsSync(target)) return target
  const failure = failures.get(target)
  if (failure && deps.now() < failure.retryAt) return deps.fs.existsSync(target) ? target : source
  try {
    const result = refreshStoreExeCopy(source, target, deps)
    failures.delete(target)
    refreshed = target
    // stderr: `__mcp-command` prints its JSON on stdout.
    console.error('[daemon] store.exe_copy.ok', { path: target, result })
    return target
  } catch (err) {
    const count = Math.min((failure?.count ?? 0) + 1, 7)
    failures.set(target, { count, retryAt: deps.now() + Math.min(1000 * 2 ** (count - 1), 60000) })
    const usable = deps.fs.existsSync(target)
    console.warn('[daemon] store.exe_copy.failed', { path: target, olderCopyKept: usable, error: String(err) })
    return usable ? target : source
  }
}
