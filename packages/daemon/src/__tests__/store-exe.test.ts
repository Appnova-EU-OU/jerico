import { describe, test, expect } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { agentVisibleExe, isStorePackagedExe, refreshStoreExeCopy, removeStoreExeCopy, storeExeDeps, type StoreExeDeps } from '../store-exe'

const fixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'store-exe-'))
  const source = path.join(dir, 'source.exe'), target = path.join(dir, 'bin', 'bridge-agent.exe')
  mkdirSync(path.dirname(target)); writeFileSync(source, 'new'); writeFileSync(target, 'old')
  let locked = false
  const deps: StoreExeDeps = { ...storeExeDeps, allowMoveAside: true, fs: { ...storeExeDeps.fs }, lock: (_target, action) => { locked = true; try { return action() } finally { locked = false } } }
  return { dir, source, target, deps, isLocked: () => locked }
}
const error = (code: string) => Object.assign(new Error(code), { code })

describe('Store executable', () => {
  test('recognises only packaged WindowsApps executables', () => {
    expect(isStorePackagedExe(String.raw`C:\WindowsApps\Pkg\app\bridge-agent.exe`, 'win32', true)).toBe(true)
    expect(isStorePackagedExe('/ordinary/exe', 'win32', true)).toBe(false)
  })
  test('non Store path does no filesystem, lock, or profile work', () => {
    const f = fixture()
    f.deps.target = () => { throw new Error('profile accessed') }
    f.deps.lock = () => { throw new Error('lock accessed') }
    f.deps.fs.existsSync = () => { throw new Error('fs accessed') }
    expect(agentVisibleExe('/ordinary/exe', undefined, f.deps)).toBe('/ordinary/exe')
  })
  test('permission error preserves target and removes created stage', () => {
    const f = fixture(); const rename = f.deps.fs.renameSync
    f.deps.fs.renameSync = ((a, b) => { if (String(b) === f.target) throw error('EACCES'); return rename(a, b) }) as typeof rename
    expect(() => refreshStoreExeCopy(f.source, f.target, f.deps)).toThrow()
    expect(readFileSync(f.target, 'utf8')).toBe('old')
    expect(readdirSync(path.dirname(f.target))).toEqual(['bridge-agent.exe'])
  })
  test('unreadable target still allows direct replacement but never move-aside', () => {
    const f = fixture(); const read = f.deps.fs.readFileSync; const rename = f.deps.fs.renameSync
    f.deps.fs.readFileSync = ((name: any, ...args: any[]) => { if (String(name) === f.target) throw error('EACCES'); return (read as any)(name, ...args) }) as typeof read
    expect(refreshStoreExeCopy(f.source, f.target, f.deps)).toBe('copied')
    expect(readFileSync(f.target, 'utf8')).toBe('new')
    writeFileSync(f.target, 'old')
    f.deps.fs.renameSync = ((a, b) => { if (String(b) === f.target) throw error('EBUSY'); return rename(a, b) }) as typeof rename
    expect(() => refreshStoreExeCopy(f.source, f.target, f.deps)).toThrow()
    expect(readFileSync(f.target, 'utf8')).toBe('old')
    expect(existsSync(`${f.target}.rollback`)).toBe(false)
  })
  test('lock acquisition failure leaves target and residue untouched', () => {
    const f = fixture(); writeFileSync(`${f.target}.stale.old`, 'keep')
    f.deps.lock = () => { throw error('SQLITE_BUSY') }
    expect(() => refreshStoreExeCopy(f.source, f.target, f.deps)).toThrow()
    expect(readFileSync(f.target, 'utf8')).toBe('old')
    expect(readFileSync(`${f.target}.stale.old`, 'utf8')).toBe('keep')
  })
  test('unverified Windows binding gate preserves target on a lock error', () => {
    const f = fixture(); f.deps.allowMoveAside = false
    const rename = f.deps.fs.renameSync
    f.deps.fs.renameSync = ((a, b) => { if (String(b) === f.target) throw error('EBUSY'); return rename(a, b) }) as typeof rename
    expect(() => refreshStoreExeCopy(f.source, f.target, f.deps)).toThrow()
    expect(readFileSync(f.target, 'utf8')).toBe('old')
    expect(existsSync(`${f.target}.rollback`)).toBe(false)
  })
  test('locked stage cannot move target aside', () => {
    const f = fixture(); const rename = f.deps.fs.renameSync
    f.deps.fs.renameSync = ((a, b) => { if (String(a).endsWith('.tmp')) throw error('EBUSY'); return rename(a, b) }) as typeof rename
    expect(() => refreshStoreExeCopy(f.source, f.target, f.deps)).toThrow()
    expect(readFileSync(f.target, 'utf8')).toBe('old')
  })
  test('a non-regular target is never moved aside', () => {
    const f = fixture(); const rename = f.deps.fs.renameSync; const lstat = f.deps.fs.lstatSync
    f.deps.fs.renameSync = ((a, b) => { if (String(b) === f.target) throw error('EBUSY'); return rename(a, b) }) as typeof rename
    f.deps.fs.lstatSync = ((...args: Parameters<typeof lstat>) => Object.assign(lstat(...args), { isFile: () => false })) as typeof lstat
    expect(() => refreshStoreExeCopy(f.source, f.target, f.deps)).toThrow()
    expect(readFileSync(f.target, 'utf8')).toBe('old')
  })
  test('promotion failure restores original', () => {
    const f = fixture(); const rename = f.deps.fs.renameSync; let promotions = 0
    f.deps.fs.renameSync = ((a, b) => { if (String(b) === f.target && String(a).endsWith('.tmp')) { promotions++; throw error(promotions === 1 ? 'EBUSY' : 'EACCES') } return rename(a, b) }) as typeof rename
    expect(() => refreshStoreExeCopy(f.source, f.target, f.deps)).toThrow()
    expect(readFileSync(f.target, 'utf8')).toBe('old')
  })
  test('failed rollback retains slot and next invocation recovers', () => {
    const f = fixture(); const rename = f.deps.fs.renameSync
    f.deps.fs.renameSync = ((a, b) => { if (String(b) === f.target) throw error(String(a).endsWith('.tmp') ? 'EBUSY' : 'EACCES'); return rename(a, b) }) as typeof rename
    expect(() => refreshStoreExeCopy(f.source, f.target, f.deps)).toThrow()
    expect(readFileSync(`${f.target}.rollback`, 'utf8')).toBe('old')
    f.deps.fs.renameSync = rename
    refreshStoreExeCopy(f.source, f.target, f.deps)
    expect(readFileSync(f.target, 'utf8')).toBe('new')
  })
  test('recovers the slot before reading source', () => {
    const f = fixture(); f.deps.fs.renameSync(f.target, `${f.target}.rollback`)
    expect(() => refreshStoreExeCopy(path.join(f.dir, 'missing'), f.target, f.deps)).toThrow()
    expect(readFileSync(f.target, 'utf8')).toBe('old')
  })
  test('a failed finalize is retired before a later refresh', () => {
    const f = fixture(); const rename = f.deps.fs.renameSync; let direct = true
    f.deps.fs.renameSync = ((a, b) => {
      if (String(b) === f.target && String(a).endsWith('.tmp') && direct) { direct = false; throw error('EBUSY') }
      if (String(a) === `${f.target}.rollback`) throw error('EACCES')
      return rename(a, b)
    }) as typeof rename
    expect(() => refreshStoreExeCopy(f.source, f.target, f.deps)).toThrow()
    expect(readFileSync(f.target, 'utf8')).toBe('new')
    expect(readFileSync(`${f.target}.rollback`, 'utf8')).toBe('old')
    f.deps.fs.renameSync = rename; writeFileSync(f.source, 'newer')
    expect(refreshStoreExeCopy(f.source, f.target, f.deps)).toBe('copied')
    expect(readFileSync(f.target, 'utf8')).toBe('newer')
  })
  test('sweeps owned residue only under lock', () => {
    const f = fixture(); writeFileSync(`${f.target}.stale.tmp`, 'x'); writeFileSync(`${f.target}.stale.old`, 'x')
    const rm = f.deps.fs.rmSync
    f.deps.fs.rmSync = ((...args: Parameters<typeof rm>) => { expect(f.isLocked()).toBe(true); return rm(...args) }) as typeof rm
    refreshStoreExeCopy(f.source, f.target, f.deps)
    expect(existsSync(`${f.target}.stale.tmp`)).toBe(false)
    expect(existsSync(`${f.target}.stale.old`)).toBe(false)
  })
  test('failed refresh backs off and retries after the deadline', () => {
    const f = fixture(); let now = 0, attempts = 0
    f.deps.isStore = () => true; f.deps.now = () => now
    f.deps.lock = (_target, action) => { attempts++; if (attempts === 1) throw error('EBUSY'); return action() }
    expect(agentVisibleExe(f.source, f.target, f.deps)).toBe(f.target)
    expect(agentVisibleExe(f.source, f.target, f.deps)).toBe(f.target)
    expect(attempts).toBe(1)
    now = 1000
    expect(agentVisibleExe(f.source, f.target, f.deps)).toBe(f.target)
    expect(attempts).toBe(2)
    expect(readFileSync(f.target, 'utf8')).toBe('new')
  })

  test('uninstall removes owned artifacts only while locked', () => {
    const f = fixture()
    for (const suffix of ['.rollback', '.stale.tmp', '.stale.old', '.unrelated']) writeFileSync(f.target + suffix, 'x')
    const rm = f.deps.fs.rmSync
    f.deps.fs.rmSync = ((...args: Parameters<typeof rm>) => { expect(f.isLocked()).toBe(true); return rm(...args) }) as typeof rm
    removeStoreExeCopy(f.target, f.deps)
    expect(readdirSync(path.dirname(f.target))).toEqual(['bridge-agent.exe.unrelated'])
  })
  test('uninstall skips lock without Store artifacts and locks for residue', () => {
    const f = fixture(); f.deps.fs.rmSync(f.target); writeFileSync(`${f.target}.unrelated`, 'x')
    let locks = 0; const lock = f.deps.lock
    f.deps.lock = (target, action) => { locks++; return lock(target, action) }
    removeStoreExeCopy(f.target, f.deps)
    expect(locks).toBe(0)
    writeFileSync(`${f.target}.stale.tmp`, 'x')
    removeStoreExeCopy(f.target, f.deps)
    expect(locks).toBe(1)
    expect(existsSync(`${f.target}.stale.tmp`)).toBe(false)
  })

  test('uninstall removes the writer lock file and sidecars only after the lock is released', () => {
    const f = fixture()
    for (const suffix of ['.lock.sqlite', '.lock.sqlite-journal', '.lock.sqlite-wal', '.lock.sqlite-shm', '.lock.sqlite.keep']) writeFileSync(f.target + suffix, 'x')
    const rm = f.deps.fs.rmSync
    f.deps.fs.rmSync = ((name, options) => { if (String(name).includes('.lock.sqlite')) expect(f.isLocked()).toBe(false); return rm(name, options) }) as typeof rm
    removeStoreExeCopy(f.target, f.deps)
    expect(readdirSync(path.dirname(f.target))).toEqual(['bridge-agent.exe.lock.sqlite.keep'])
  })
  test('uninstall removes a lone lock file without taking the lock', () => {
    const f = fixture(); f.deps.fs.rmSync(f.target); writeFileSync(`${f.target}.lock.sqlite`, 'x')
    let locks = 0; const lock = f.deps.lock
    f.deps.lock = (target, action) => { locks++; return lock(target, action) }
    removeStoreExeCopy(f.target, f.deps)
    expect(locks).toBe(0)
    expect(readdirSync(path.dirname(f.target))).toEqual([])
  })

  test('Node SQLite binding excludes a concurrent writer', () => {
    const f = fixture()
    // The distributed executable uses Node; Bun does not support this native addon.
    const script = `const Database = require('better-sqlite3'); const a = new Database(process.argv[1]); const b = new Database(process.argv[1], {timeout: 20}); a.exec('BEGIN IMMEDIATE'); try { b.exec('BEGIN IMMEDIATE'); process.exitCode = 1 } catch (e) { if (e.code !== 'SQLITE_BUSY') throw e } finally { a.exec('ROLLBACK'); a.close(); b.close() }`
    const child = spawnSync('node', ['-e', script, `${f.target}.lock.sqlite`], { cwd: process.cwd(), encoding: 'utf8' })
    expect(child.stderr).toBe('')
    expect(child.status).toBe(0)
  })
  test('uninstall continues after a failed removal and reports the failure', () => {
    const f = fixture(); writeFileSync(`${f.target}.stale.tmp`, 'x')
    const rm = f.deps.fs.rmSync
    f.deps.fs.rmSync = ((name, options) => { if (String(name) === f.target) throw error('EACCES'); return rm(name, options) }) as typeof rm
    expect(() => removeStoreExeCopy(f.target, f.deps)).toThrow()
    expect(existsSync(`${f.target}.stale.tmp`)).toBe(false)
    expect(readFileSync(f.target, 'utf8')).toBe('old')
  })
  test('lock files are still removed when taking the lock throws, and the error propagates', () => {
    const f = fixture()
    for (const suffix of ['.lock.sqlite', '.lock.sqlite-journal', '.lock.sqlite-wal', '.lock.sqlite-shm']) writeFileSync(f.target + suffix, 'x')
    f.deps.lock = () => { throw new Error('binding failed to load') }
    expect(() => removeStoreExeCopy(f.target, f.deps)).toThrow('binding failed to load')
    expect(readdirSync(path.dirname(f.target))).toEqual(['bridge-agent.exe'])
  })
  test('lock files are still removed when the in-lock removal fails', () => {
    const f = fixture()
    for (const suffix of ['.lock.sqlite', '.lock.sqlite-wal']) writeFileSync(f.target + suffix, 'x')
    const rm = f.deps.fs.rmSync
    f.deps.fs.rmSync = ((name, options) => { if (String(name) === f.target) throw error('EACCES'); return rm(name, options) }) as typeof rm
    expect(() => removeStoreExeCopy(f.target, f.deps)).toThrow()
    expect(readdirSync(path.dirname(f.target))).toEqual(['bridge-agent.exe'])
  })

})
