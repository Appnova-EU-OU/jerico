import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SmokeJournal } from '../git/duty-smoke-journal.js'

test('durable intent is idempotent only for the same binding and restart never invents success', () => {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-journal-'))
  try {
    const a = new SmokeJournal(dir)
    expect(a.start('11111111-1111-4111-8111-111111111111', 'a'.repeat(64))).toMatchObject({ created: true, entry: { state: 'running' } })
    expect(a.start('11111111-1111-4111-8111-111111111111', 'a'.repeat(64))).toMatchObject({ created: false, entry: { state: 'running' } })
    expect(() => a.start('11111111-1111-4111-8111-111111111111', 'b'.repeat(64))).toThrow()
    const b = new SmokeJournal(dir)
    expect(b.recoverInterrupted()[0]?.state).toBe('uncertain')
    expect(b.read('11111111-1111-4111-8111-111111111111')?.state).toBe('uncertain')
    expect(() => b.start('11111111-1111-4111-8111-111111111111', 'a'.repeat(64))).toThrow()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('terminal receipts survive restart and cannot be replaced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-journal-'))
  try {
    const id = '22222222-2222-4222-8222-222222222222'
    const binding = 'c'.repeat(64)
    const journal = new SmokeJournal(dir)
    journal.start(id, binding)
    journal.finish(id, binding, 'failed', { reason: 'check_failed' })
    const restarted = new SmokeJournal(dir)
    expect(restarted.recoverInterrupted()).toEqual([])
    expect(restarted.read(id)).toMatchObject({ state: 'failed', receipt: { reason: 'check_failed' } })
    expect(() => restarted.finish(id, binding, 'succeeded', {})).toThrow()
    expect(() => restarted.read('../escape')).toThrow()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
