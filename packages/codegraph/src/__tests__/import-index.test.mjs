import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import cp from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const require = createRequire(path.join(pkg, 'package.json'))
if (!process.env.CODEGRAPH_IMPORT_TEST_HOME) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-import-'))
  try {
    fs.symlinkSync(path.join(pkg, 'node_modules'), path.join(scratch, 'node_modules'))
    fs.symlinkSync(path.join(pkg, 'dist/wasm'), path.join(scratch, 'wasm'))
    require('esbuild').buildSync({ entryPoints: [path.join(pkg, 'src/engine.ts')], bundle: true, platform: 'node', format: 'cjs', packages: 'external', outfile: path.join(scratch, 'engine.cjs') })
    const result = cp.spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, HOME: scratch, CODEGRAPH_IMPORT_TEST_HOME: scratch }, stdio: 'inherit', timeout: 60000,
    })
    process.exitCode = result.status ?? 1
  } finally { fs.rmSync(scratch, { recursive: true, force: true }) }
} else {
  const scratch = process.env.CODEGRAPH_IMPORT_TEST_HOME
  const { Engine } = require(path.join(scratch, 'engine.cjs'))
  const dir = path.join(scratch, 'project')
  fs.mkdirSync(dir)
  const engine = new Engine()
  const project = await engine.getProject(dir)
  const plan = project.db.prepare('EXPLAIN QUERY PLAN SELECT spec, imported_names FROM import WHERE file_path = ?').all('seed.ts')
  assert.match(plan.map(row => row.detail).join(' '), /USING INDEX idx_import_file/)
  project.close()
  console.log('PASS import lookup query plan')
}
