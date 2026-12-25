/**
 * Writer exclusion for the Windows Store exe copy (see store-exe.ts).
 *
 * Built as its own bundle (dist/store-lock.cjs, better-sqlite3 external) and loaded lazily on the
 * Store path only, so the daemon's main bundle never depends on the native better-sqlite3 ABI
 * (engine-free invariant, ci.yml "Daemon build + engine-free bundle assertion").
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'

export function withStoreExeLock<T>(target: string, action: () => T): T {
  mkdirSync(path.dirname(target), { recursive: true })
  const Database = require('better-sqlite3') as typeof import('better-sqlite3')
  const db = new Database(`${target}.lock.sqlite`, { timeout: 1000 })
  try {
    db.exec('BEGIN IMMEDIATE')
    try { const result = action(); db.exec('COMMIT'); return result }
    catch (err) { try { db.exec('ROLLBACK') } catch { /* retain original error */ }; throw err }
  } finally { db.close() }
}
