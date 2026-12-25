import { test, expect } from 'bun:test'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { resolveWriteTarget } from './write-jail'

test('rejects a new file through an escaping symlinked parent', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'write-jail-'))
  try {
    const root = path.join(tmp, 'root')
    const outside = path.join(tmp, 'outside')
    fs.mkdirSync(root)
    fs.mkdirSync(outside)
    fs.symlinkSync(outside, path.join(root, 'link'))
    const result = resolveWriteTarget(root, 'link/new.txt')
    if (!('error' in result)) fs.writeFileSync(result.target, 'escaped')
    expect(result).toEqual({ error: 'path_denied' })
    expect(fs.existsSync(path.join(outside, 'new.txt'))).toBe(false)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('allows in-root symlinks and missing descendants, denies dangling and escaping targets', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'write-jail-'))
  try {
    const root = path.join(tmp, 'root')
    const outside = path.join(tmp, 'outside')
    fs.mkdirSync(root)
    fs.mkdirSync(outside)
    fs.mkdirSync(path.join(root, 'inside'))
    fs.symlinkSync(path.join(root, 'inside'), path.join(root, 'safe'))
    fs.symlinkSync(path.join(root, 'missing'), path.join(root, 'dangling'))
    fs.symlinkSync(outside, path.join(root, 'escape'))
    fs.writeFileSync(path.join(outside, 'existing'), 'outside')
    fs.symlinkSync(path.join(outside, 'existing'), path.join(root, 'external-file'))
    expect(resolveWriteTarget(root, 'safe/new.txt')).toHaveProperty('target')
    expect(resolveWriteTarget(root, 'new/sub/file')).toHaveProperty('target')
    expect(resolveWriteTarget(root, 'dangling')).toEqual({ error: 'path_denied' })
    expect(resolveWriteTarget(root, 'dangling/file')).toEqual({ error: 'path_denied' })
    expect(resolveWriteTarget(root, 'escape/new/sub/file')).toEqual({ error: 'path_denied' })
    expect(resolveWriteTarget(root, 'external-file')).toEqual({ error: 'path_denied' })
    expect(resolveWriteTarget(root, '../outside/file')).toEqual({ error: 'path_denied' })
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
