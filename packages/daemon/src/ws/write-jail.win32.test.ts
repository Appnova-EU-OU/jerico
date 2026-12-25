import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { resolveWriteTarget } from './write-jail.js'

test('win32: write target rejects sibling-prefix escapes, case drift is allowed, special names are denied', () => {
  const temp = mkdtempSync(join(process.cwd(), '.win-write-jail-'))
  try {
    const root = join(temp, 'proj')
    mkdirSync(root)
    mkdirSync(join(temp, 'proj-other'))
    expect(resolveWriteTarget(root, '..\\proj-other\\x')).toEqual({ error: 'path_denied' })
    expect(resolveWriteTarget(root, 'sub\\x.txt')).toHaveProperty('target')
    // Case drift: a differently-cased cwd and a differently-cased existing component still resolve inside the root.
    mkdirSync(join(root, 'sub'))
    expect(resolveWriteTarget(root.toUpperCase(), 'sub\\x.txt')).toHaveProperty('target')
    expect(resolveWriteTarget(root, 'SUB\\x.txt')).toHaveProperty('target')
    for (const bad of ['CON', 'sub\\NUL.txt', 'a:stream', 'dot.', 'space ']) {
      expect(resolveWriteTarget(root, bad)).toEqual({ error: 'path_denied' })
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
