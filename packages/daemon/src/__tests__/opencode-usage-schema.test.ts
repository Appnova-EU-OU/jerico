import { afterAll, describe, expect, mock, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The worker runs on Node with better-sqlite3, which Bun cannot load. bun:sqlite has the same
// prepare/get/close surface, so the real worker message handler runs against a real database.
const originalWorkerThreads = { ...require('node:worker_threads') }
let onMessage: ((message: unknown) => void) | undefined
const posted: any[] = []

mock.module('node:worker_threads', () => ({
  ...originalWorkerThreads,
  parentPort: {
    on: (_event: string, handler: (message: unknown) => void) => { onMessage = handler },
    postMessage: (message: unknown) => { posted.push(message) },
  },
}))
function BetterSqlite(file: string) {
  return new Database(file, { readonly: true })
}
const sqlitePath = require.resolve('better-sqlite3')
const originalSqlite = require.cache[sqlitePath]
require.cache[sqlitePath] = { id: sqlitePath, filename: sqlitePath, loaded: true, exports: BetterSqlite } as any

await import('../pty/opencode-worker.js')

const dir = mkdtempSync(path.join(os.tmpdir(), 'opencode-usage-'))
afterAll(() => {
  mock.module('node:worker_threads', () => originalWorkerThreads)
  if (originalSqlite) require.cache[sqlitePath] = originalSqlite
  else delete require.cache[sqlitePath]
  rmSync(dir, { recursive: true, force: true })
})

const CUTOFF = 1_000_000

function fixture(name: string, tables: Record<string, Array<[number, number, number, number]>>): string {
  const file = path.join(dir, `${name}.db`)
  const db = new Database(file, { create: true })
  for (const [table, rows] of Object.entries(tables)) {
    db.run(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER, time_updated INTEGER)`)
    for (const row of rows) {
      db.query(`INSERT INTO ${table} (tokens_input, tokens_output, tokens_reasoning, time_updated) VALUES (?, ?, ?, ?)`).run(...row)
    }
  }
  db.close()
  return file
}

function scan(dbPath: string): any {
  posted.length = 0
  onMessage!({ type: 'scan', dbPath, cutoffMs: CUTOFF })
  return posted[0]
}

describe('opencode usage worker schema', () => {
  test('v2 session_v2 table returns tokens', () => {
    const file = fixture('v2', { session_v2: [[10, 20, 5, CUTOFF + 1], [100, 200, 50, CUTOFF - 1]] })
    expect(scan(file)).toEqual({ type: 'result', tokensSpent5h: 35, tokensTotal: 385 })
  })

  test('legacy session table still works', () => {
    const file = fixture('v1', { session: [[1, 2, 3, CUTOFF + 1], [4, 5, 6, CUTOFF - 1]] })
    expect(scan(file)).toEqual({ type: 'result', tokensSpent5h: 6, tokensTotal: 21 })
  })

  test('session_v2 wins over a leftover session table', () => {
    const file = fixture('both', {
      session: [[1000, 0, 0, CUTOFF + 1]],
      session_v2: [[7, 0, 0, CUTOFF + 1]],
    })
    expect(scan(file)).toEqual({ type: 'result', tokensSpent5h: 7, tokensTotal: 7 })
  })

  test('an empty database reports an error instead of fabricated zeros', () => {
    const file = fixture('none', {})
    expect(scan(file).type).toBe('error')
  })
})
