import { describe, expect, test } from 'bun:test'
import { mkdtemp, mkdir, writeFile, symlink, rename, rm, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { reportArtifactExists } from '../ws/report-artifact-exists.js'

describe('reportArtifactExists', () => {
  test('checks confined regular files without reading contents and detects replacement', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'report-stat-'))
    try {
      const root = path.join(base, 'root'), outside = path.join(base, 'outside')
      await mkdir(root); await mkdir(outside)
      await writeFile(path.join(root, 'empty'), '')
      await writeFile(path.join(root, 'binary'), Buffer.alloc(1_100_000, 255))
      if (process.platform !== 'win32') execFileSync('mkfifo', [path.join(root, 'fifo')])
      const sibling = `${root}-sibling`
      await mkdir(sibling)
      await writeFile(path.join(sibling, 'decoy'), '')
      await writeFile(path.join(outside, 'secret'), 'secret')
      const alias = path.join(base, 'alias')
      await symlink(root, alias)
      await symlink('empty', path.join(root, 'inside'))
      await symlink(path.join(outside, 'secret'), path.join(root, 'escape'))
      expect(await reportArtifactExists(alias, 'empty')).toBe(true)
      expect(await reportArtifactExists(alias, path.join(alias, 'empty'))).toBe(true)
      expect(await reportArtifactExists(alias, path.join(await realpath(root), 'empty'))).toBe(true)
      expect(await reportArtifactExists(alias, await realpath(root))).toBe(false)
      expect(await reportArtifactExists(alias, path.join(outside, 'secret'))).toBe(false)
      expect(await reportArtifactExists(root, 'binary')).toBe(true)
      if (process.platform !== 'win32') expect(await reportArtifactExists(root, 'fifo')).toBe(false)
      expect(await reportArtifactExists(root, path.join(sibling, 'decoy'))).toBe(false)
      expect(await reportArtifactExists(root, 'x'.repeat(1025))).toBe(false)
      expect(await reportArtifactExists(root, 'empty')).toBe(true)
      expect(await reportArtifactExists(root, path.join(root, 'empty'))).toBe(true)
      expect(await reportArtifactExists(root, 'inside')).toBe(true)
      for (const p of ['', '.', '../outside/secret', 'escape', 'missing', '\u0000', outside]) {
        expect(await reportArtifactExists(root, p)).toBe(false)
      }
      expect(await reportArtifactExists(root, 'empty', async () => {
        await rename(path.join(root, 'empty'), path.join(root, 'old'))
        await symlink(path.join(outside, 'secret'), path.join(root, 'empty'))
      })).toBe(false)
      await writeFile(path.join(root, 'replacement-check'), '')
      expect(await reportArtifactExists(root, 'replacement-check', async () => {
        await rename(root, `${root}-moved`)
        await symlink(outside, root)
      })).toBe(false)
    } finally { await rm(base, { recursive: true, force: true }) }
  })
})
