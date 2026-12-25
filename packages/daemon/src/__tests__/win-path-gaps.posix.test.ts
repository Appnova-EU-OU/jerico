import { expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { resolveWriteTarget } from '../ws/write-jail.js'

test('write target rejects a sibling-prefix escape', () => {
  const temp = mkdtempSync(join(process.cwd(), '.win-path-jail-'))
  try {
    const root = join(temp, 'foo')
    mkdirSync(root)
    mkdirSync(join(temp, 'foobar'))
    expect(resolveWriteTarget(root, '../foobar/x')).toEqual({ error: 'path_denied' })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
