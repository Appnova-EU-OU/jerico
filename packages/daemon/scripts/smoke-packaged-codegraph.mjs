#!/usr/bin/env node
/**
 * Runs a packaged binary's bundled codegraph on a tiny fixture: `codegraph index`, then a
 * `codegraph structural` query. Everything lives in a throwaway HOME, so no real index is touched.
 *
 *   node smoke-packaged-codegraph.mjs <path-to-bridge-agent-binary>
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const SYMBOL = 'jericoSmokeSymbol'

const binary = process.argv[2] && path.resolve(process.argv[2])
if (!binary) {
  console.error('usage: smoke-packaged-codegraph.mjs <binary>')
  process.exit(2)
}

const root = mkdtempSync(path.join(tmpdir(), 'jerico-cg-smoke-'))
const home = path.join(root, 'home')
const project = path.join(root, 'fixture project')
mkdirSync(home)
mkdirSync(path.join(project, 'src'), { recursive: true })
writeFileSync(path.join(project, 'src', 'smoke.ts'), `export function ${SYMBOL}(): number {\n  return 1\n}\n`)
execFileSync('git', ['init', '-q'], { cwd: project })
execFileSync('git', ['add', '.'], { cwd: project })

// PKG_EXECPATH: '' is how the daemon starts its packaged children too (win-lifecycle.ts).
const env = { ...process.env, HOME: home, USERPROFILE: home, PKG_EXECPATH: '' }
delete env.BRIDGE_PROFILE
const run = (...args) => execFileSync(binary, args, { cwd: project, env, encoding: 'utf8', timeout: 120_000, windowsHide: true })
const lastJson = (output) => JSON.parse(output.trim().split(/\r?\n/).pop())

let failure = null
try {
  const indexed = run('codegraph', 'index', '--cwd', project)
  console.log('[cg-smoke] index:', indexed.trim())
  if (lastJson(indexed).ok !== true) failure = 'index reported failure'
  else {
    const found = run('codegraph', 'structural', '--pattern', SYMBOL, '--quiet', '--cwd', project)
    console.log('[cg-smoke] query:', found.trim().slice(0, 500))
    const result = lastJson(found)
    if (result.ok !== true || !JSON.stringify(result.results).includes(SYMBOL)) failure = 'query did not return the fixture symbol'
  }
} catch (err) {
  failure = String(err?.stderr || err?.message || err)
} finally {
  rmSync(root, { recursive: true, force: true })
}
if (failure) {
  console.error(`::error::[cg-smoke] ${failure}`)
  process.exit(1)
}
console.log('[cg-smoke] packaged codegraph OK')
