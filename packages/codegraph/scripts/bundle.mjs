import * as esbuild from 'esbuild'
import { existsSync, readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(pkgDir, 'dist', 'index.cjs')

const bundle = (options) => esbuild.build({
  absWorkingDir: pkgDir,
  entryPoints: ['src/index.ts'],
  bundle:      true,
  platform:    'node',
  format:      'cjs',
  target:      'node20',
  outfile,
  external:    ['better-sqlite3'],
  alias: {
    'web-tree-sitter': createRequire(import.meta.url).resolve('web-tree-sitter'),
    // From source, not from its dist: the Host check of the door is in there.
    '@jerico/shared': path.resolve(pkgDir, '../shared/src/index.ts'),
  },
  banner:      { js: '#!/usr/bin/env node' },
  ...options,
})

export const buildBundle = () => bundle({ write: true })

/**
 * True if dist/index.cjs is exactly what the current source gives. dist is not in
 * git, so an old build stays there unseen. File times do not show that: a checkout
 * of another commit can be older or newer than the build.
 */
export async function bundleIsCurrent() {
  if (!existsSync(outfile)) return false
  const { outputFiles } = await bundle({ write: false })
  return readFileSync(outfile).equals(Buffer.from(outputFiles[0].contents))
}
