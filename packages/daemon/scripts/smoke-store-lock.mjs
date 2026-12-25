#!/usr/bin/env node
/**
 * Node smoke of the BUILT dist/store-lock.cjs (bun cannot load better-sqlite3, so this is not a bun test).
 * Proves: round-trip result, a second process is excluded (SQLITE_BUSY), a killed holder releases the
 * lock, and a throwing action rolls back and releases it.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const bundle = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'store-lock.cjs')
const { withStoreExeLock } = createRequire(import.meta.url)(bundle)
const dir = mkdtempSync(path.join(os.tmpdir(), 'store-lock-smoke-'))
const target = path.join(dir, 'nested', 'bridge-agent.exe')

// Child: holds the lock until killed; prints READY once acquired.
const holderSrc = `const { withStoreExeLock } = require(${JSON.stringify(bundle)});
withStoreExeLock(${JSON.stringify(target)}, () => { console.log('READY'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000) })`

let holder
/** Kill the holder only if it is still running; wait for 'exit' only in that case (cannot hang). */
async function stopHolder() {
  if (!holder || holder.exitCode !== null || holder.signalCode !== null) return
  const exited = new Promise((resolve) => holder.once('exit', resolve))
  holder.kill('SIGKILL')
  await exited
}

try {
  assert.equal(withStoreExeLock(target, () => 42), 42, 'round-trip returns the action result')

  assert.throws(() => withStoreExeLock(target, () => { throw new Error('boom') }), /boom/, 'action error propagates')
  assert.equal(withStoreExeLock(target, () => 'free'), 'free', 'lock released after a throwing action')

  holder = spawn(process.execPath, ['-e', holderSrc], { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => reject(new Error('holder never printed READY within 15 s')), 15000)
    const done = (fn, arg) => { clearTimeout(timer); fn(arg) }
    holder.stdout.on('data', (chunk) => { out += chunk; if (out.includes('READY')) done(resolve) })
    holder.once('error', (err) => done(reject, err))
    holder.once('exit', (code, signal) => done(reject, new Error(`holder exited early (${code ?? signal})`)))
  })
  holder.removeAllListeners('exit')
  assert.throws(() => withStoreExeLock(target, () => 'must not run'), (e) => e?.code === 'SQLITE_BUSY', 'second writer is excluded')
  await stopHolder()
  assert.equal(withStoreExeLock(target, () => 'after-kill'), 'after-kill', 'killed holder releases the lock')
  console.log('[smoke-store-lock] ok')
} finally {
  await stopHolder()
  rmSync(dir, { recursive: true, force: true })
}
