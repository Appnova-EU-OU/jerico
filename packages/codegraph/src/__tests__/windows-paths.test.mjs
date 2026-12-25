// Windows path-key + pkg index-child regression. Real engine/SQLite/parser; everything
// writable lives in mkdtemp (HOME/USERPROFILE redirected so no real index is touched).
// Run: node src/__tests__/windows-paths.test.mjs   (from packages/codegraph)
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import cp from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const require = createRequire(path.join(pkg, 'package.json'))

if (!process.env.CODEGRAPH_WINPATH_TEST_CHILD) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-winpath-'))
  // Bundles live INSIDE the package (deleted afterwards) so `better-sqlite3` and the
  // dist/wasm dir resolve without symlinks (unavailable on stock Windows).
  const tag = `${process.pid}-${Date.now()}`
  const engineOut = path.join(pkg, `.test-engine-${tag}.cjs`)
  const childOut = path.join(pkg, `.test-index-child-${tag}.cjs`)
  try {
    const esbuild = require('esbuild')
    esbuild.buildSync({ entryPoints: [path.join(pkg, 'src/engine.ts')], bundle: true, platform: 'node', format: 'cjs', packages: 'external', outfile: engineOut, logLevel: 'error' })
    esbuild.buildSync({ entryPoints: [path.join(pkg, 'src/index-child.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: childOut, logLevel: 'error' })
    const result = cp.spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      cwd: pkg,
      env: { ...process.env, HOME: scratch, USERPROFILE: scratch, BRIDGE_PROFILE: '', CODEGRAPH_WINPATH_TEST_CHILD: scratch, CODEGRAPH_WINPATH_ENGINE: engineOut, CODEGRAPH_WINPATH_INDEX_CHILD: childOut },
      stdio: 'inherit', timeout: 120000,
    })
    process.exitCode = result.status ?? 1
  } finally {
    fs.rmSync(engineOut, { force: true })
    fs.rmSync(childOut, { force: true })
    fs.rmSync(scratch, { recursive: true, force: true })
  }
} else {
  const scratch = process.env.CODEGRAPH_WINPATH_TEST_CHILD
  const { Engine, toPosixPath } = require(process.env.CODEGRAPH_WINPATH_ENGINE)
  const { indexChildSpawn } = require(process.env.CODEGRAPH_WINPATH_INDEX_CHILD)
  const BetterSqlite3 = require('better-sqlite3')

  // ── 1. Normalizer: win32 simulation + POSIX invariance ──────────────────────
  assert.equal(toPosixPath('src\\lib\\a.ts', '\\'), 'src/lib/a.ts')
  assert.equal(toPosixPath('a.ts', '\\'), 'a.ts')
  for (const p of ['src/lib/a.ts', 'weird\\name.ts', 'dir/back\\slash/x.ts', '', '../up/x.ts']) {
    assert.equal(toPosixPath(p, '/'), p, `POSIX identity for ${JSON.stringify(p)}`)
  }
  if (path.sep === '/') assert.equal(toPosixPath('keep\\me.ts'), 'keep\\me.ts')
  console.log('  PASS  toPosixPath (win32 simulation + POSIX invariance)')

  // ── 2. Bug 1: index-child command selection ─────────────────────────────────
  const base = { execPath: 'BIN', selfEntry: 'ENTRY', cwd: 'C:\\proj', force: false }
  assert.deepEqual(indexChildSpawn({ ...base, platform: 'win32', pkg: true }),
    { command: 'BIN', args: ['codegraph', 'index', '--cwd', 'C:\\proj'], env: { PKG_EXECPATH: '' } })
  assert.deepEqual(indexChildSpawn({ ...base, platform: 'win32', pkg: true, force: true }).args,
    ['codegraph', 'index', '--cwd', 'C:\\proj', '--force'])
  // POSIX pkg + dev: unchanged from the pre-fix inline logic.
  for (const platform of ['darwin', 'linux']) {
    assert.deepEqual(indexChildSpawn({ ...base, cwd: '/p', platform, pkg: true }),
      { command: '/bin/sh', args: ['-c', 'unset PKG_EXECPATH; exec "$0" "$@"', 'BIN', 'codegraph', 'index', '--cwd', '/p'], env: {} })
  }
  for (const platform of ['darwin', 'linux', 'win32']) {
    assert.deepEqual(indexChildSpawn({ ...base, platform, pkg: false, force: true }),
      { command: 'BIN', args: ['ENTRY', 'index', '--cwd', 'C:\\proj', '--force'], env: {} })
  }
  console.log('  PASS  indexChildSpawn (win32 pkg → `codegraph index` + empty PKG_EXECPATH; POSIX/dev unchanged)')

  // ── 3. Real engine: each file exactly once, re-index succeeds ──────────────
  const dir = path.join(scratch, 'project')
  fs.mkdirSync(path.join(dir, 'src', 'lib'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'sub', 'dist'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src/lib/a.ts'), 'export function alpha() { return beta() }\nexport function beta() { return 1 }\n')
  fs.writeFileSync(path.join(dir, 'src/lib/index.ts'), "export { alpha } from './a'\nexport * from './a'\n")
  fs.writeFileSync(path.join(dir, 'src/main.ts'), "import { alpha } from './lib'\nexport function main() { return alpha() }\n")
  fs.writeFileSync(path.join(dir, 'sub/dist/built.ts'), 'export const junk = 1\n') // nested dist: must be ignored
  if (path.sep === '/') fs.writeFileSync(path.join(dir, 'weird\\name.ts'), 'export const odd = 1\n')
  const git = (...a) => cp.execFileSync('git', a, { cwd: dir, stdio: 'ignore' })
  git('init', '-q'); git('add', '-A'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init')

  const engine = new Engine()
  const project = await engine.getProject(dir)
  project.index(true)
  // Untracked re-exporting file → discovered by git (forward slashes) on a fresh query.
  fs.writeFileSync(path.join(dir, 'src/new.ts'), 'export const gamma = 3\n')
  fs.writeFileSync(path.join(dir, 'src/re.ts'), "export { gamma } from './new'\nexport function delta() { return 4 }\n")
  await engine.withFreshSnapshot(dir, p => p.findSymbol('delta'))
  const r1 = project.index(false) // pre-fix: FOREIGN KEY constraint failed
  const r2 = project.index(false)
  assert.equal(r1.status, 'indexed'); assert.equal(r2.status, 'indexed')
  await engine.withFreshSnapshot(dir, p => p.findSymbol('delta'))

  const expected = ['src/lib/a.ts', 'src/lib/index.ts', 'src/main.ts', 'src/new.ts', 'src/re.ts']
  if (path.sep === '/') expected.push('weird\\name.ts')
  const dbFile = fs.readdirSync(path.join(scratch, '.jerico', 'codegraph')).find(f => f.endsWith('.db'))
  const db = new BetterSqlite3(path.join(scratch, '.jerico', 'codegraph', dbFile), { readonly: true })
  const rows = db.prepare('SELECT path FROM file ORDER BY path').all().map(r => r.path)
  assert.deepEqual(rows, [...expected].sort(), 'each file stored exactly once, POSIX keys')
  if (path.sep === '\\') assert.ok(rows.every(p => !p.includes('\\')), 'no backslash keys on win32')
  const qn = db.prepare("SELECT qualified_name, file_path FROM symbol WHERE name = 'alpha'").all()
  assert.deepEqual(qn, [{ qualified_name: 'src/lib/a.alpha', file_path: 'src/lib/a.ts' }], 'no duplicate symbol')
  db.close()

  const st = project.status()
  assert.equal(st.indexed, st.total, `indexed (${st.indexed}) == total (${st.total})`)
  assert.equal(st.indexed, expected.length)
  const outline = project.fileOutline(path.sep === '\\' ? 'src\\lib\\a.ts' : 'src/lib/a.ts')
  assert.equal(outline.results.length, 2, 'native-separator relative input resolves')
  console.log(`  PASS  engine re-index: ${rows.length} files once each, indexed == total == ${st.total}, no FK error`)
  // Deleting a re-exporting file: its reexport rows reference file(path) and must go first (all platforms).
  fs.unlinkSync(path.join(dir, 'src/re.ts'))
  const r3 = project.index(false)
  const r4 = project.index(false)
  assert.equal(r3.status, 'indexed'); assert.equal(r4.status, 'indexed')
  console.log('  PASS  deleting a re-exporting file does not abort the next index (reexport rows cleared)')
  project.close()
}
