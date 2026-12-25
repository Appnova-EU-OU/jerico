// The daemon package must not carry an old codegraph server. Runs the real package
// script in a copy of the tree, with no package tools on PATH, so it stops early.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const packages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'package-freshness-')))
const copy = (...entries) => { for (const entry of entries) fs.cpSync(path.join(packages, entry), path.join(scratch, 'packages', entry), { recursive: true }) }
const run = (cwd, script, ...args) => spawnSync(process.execPath, [path.join(scratch, 'packages', script), ...args], {
  cwd: path.join(scratch, 'packages', cwd), encoding: 'utf8', env: { PATH: '', HOME: scratch, TMPDIR: scratch, TEMP: scratch, SystemRoot: process.env.SystemRoot ?? '' },
})
const packageBuild = () => { const r = run('daemon', 'daemon/scripts/pkg-build.mjs', '--dry-run', '--target=linux-x64'); return r.stdout + r.stderr }
const STALE = /codegraph\/dist\/index\.cjs is not built from the current source/
const PAST_THE_CHECKS = /\[pkg-build\] targets: linux-x64/

try {
  copy('codegraph/src', 'codegraph/scripts', 'codegraph/package.json', 'codegraph/tsconfig.json', 'shared/src', 'shared/package.json', 'daemon/scripts', 'daemon/package.json')
  // The links of pnpm, so that the copy finds the same packages. Shared comes from the copy.
  for (const name of ['codegraph', 'shared']) {
    const from = path.join(packages, name, 'node_modules')
    if (fs.existsSync(from)) fs.symlinkSync(from, path.join(scratch, 'packages', name, 'node_modules'), 'junction')
  }
  fs.mkdirSync(path.join(scratch, 'packages/daemon/dist'))
  fs.writeFileSync(path.join(scratch, 'packages/daemon/dist/index.js'), '')
  const build = () => { const r = run('codegraph', 'codegraph/scripts/build.mjs'); assert.equal(r.status, 0, r.stderr) }

  build()
  let out = packageBuild()
  assert.match(out, PAST_THE_CHECKS); assert.doesNotMatch(out, STALE)
  console.log('PASS a current build is accepted')

  // The change is older than the build, as after a checkout of another commit.
  for (const file of ['codegraph/src/index.ts', 'shared/src/endpoint.ts']) {
    const source = path.join(scratch, 'packages', file)
    const before = fs.readFileSync(source, 'utf8')
    fs.writeFileSync(source, before.replace(/127\.0\.0\.1/g, '127.0.0.2'))
    assert.notEqual(fs.readFileSync(source, 'utf8'), before)
    fs.utimesSync(source, new Date(0), new Date(0))
    out = packageBuild()
    assert.match(out, STALE, file); assert.doesNotMatch(out, PAST_THE_CHECKS)
    build()
    assert.match(packageBuild(), PAST_THE_CHECKS)
    console.log(`PASS a build from before a change in ${file} is refused, and a new build is accepted`)
  }
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}
