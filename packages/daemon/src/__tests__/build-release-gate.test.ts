import { afterAll, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { findBuildProblems } from '../../scripts/check-build-freshness.mjs'

const daemonDir = path.resolve(import.meta.dir, '..', '..')
// JERICO_DAEMON_BUILD_OUT resolves against scripts/, so the build output stays out of the real dist.
const root = mkdtempSync(path.join(daemonDir, '.build-gate-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const STARTED = Date.now()
const FILES = ['index.js', 'bridge-mcp.cjs']

function outputs(name: string, ageMs: Record<string, number>): string {
  const dir = path.join(root, name)
  mkdirSync(dir)
  for (const file of FILES) {
    if (!(file in ageMs)) continue
    const target = path.join(dir, file)
    writeFileSync(target, 'x')
    const at = new Date(STARTED - ageMs[file]!)
    utimesSync(target, at, at)
  }
  return dir
}

test('outputs written during this build pass', () => {
  expect(findBuildProblems(outputs('fresh', { 'index.js': 0, 'bridge-mcp.cjs': 0 }), STARTED, FILES)).toEqual([])
})

test('a stale committed output fails the gate', () => {
  const problems = findBuildProblems(outputs('stale', { 'index.js': 0, 'bridge-mcp.cjs': 86_400_000 }), STARTED, FILES)
  expect(problems).toHaveLength(1)
  expect(problems[0]).toContain('bridge-mcp.cjs: older than this build')
})

test('a missing output fails the gate', () => {
  expect(findBuildProblems(outputs('missing', { 'index.js': 0 }), STARTED, FILES)).toEqual(['bridge-mcp.cjs: missing'])
})

test('an empty output fails the gate', () => {
  const dir = outputs('empty', { 'index.js': 0, 'bridge-mcp.cjs': 0 })
  writeFileSync(path.join(dir, 'bridge-mcp.cjs'), '')
  expect(findBuildProblems(dir, Date.now(), FILES)).toContain('bridge-mcp.cjs: empty')
})

test('no build stamp fails the gate rather than passing everything', () => {
  expect(findBuildProblems(outputs('nostamp', { 'index.js': 0, 'bridge-mcp.cjs': 0 }), Number(undefined), FILES)[0]).toContain('JERICO_BUILD_START_MS')
})

// A directory where the MCP bundle should land makes that one esbuild step fail for real.
function buildWithBrokenMcp(env: Record<string, string>) {
  const out = path.join(root, `broken-${Object.keys(env).length}`)
  mkdirSync(path.join(out, 'bridge-mcp.cjs'), { recursive: true })
  return spawnSync('node', ['scripts/build.mjs'], {
    cwd: daemonDir, encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, JERICO_DAEMON_BUILD_OUT: path.relative(daemonDir, out), ...env },
  })
}

test('an MCP build failure fails a release build', () => {
  const result = buildWithBrokenMcp({ JERICO_REQUIRE_MCP: '1' })
  expect(result.stderr).toContain('[build] bridge-mcp failed')
  expect(result.status).toBe(1)
}, 120_000)

// A local build that silently keeps an older bridge-mcp.cjs ships stale MCP tools
// to the daemon, so the failure is fatal everywhere, not only in release jobs.
test('an MCP build failure also fails a local build', () => {
  const result = buildWithBrokenMcp({})
  expect(result.stderr).toContain('[build] bridge-mcp failed')
  expect(result.status).toBe(1)
}, 120_000)

// Defaults (no `required` override): every file build.mjs writes and pkg embeds is gated, not only the first three.
test('the default gate covers the duty bundles too', () => {
  const dir = path.join(root, 'defaults')
  mkdirSync(dir)
  const put = (name: string, ageMs: number) => {
    const target = path.join(dir, name)
    writeFileSync(target, 'x')
    const at = new Date(STARTED - ageMs)
    utimesSync(target, at, at)
  }
  for (const name of ['index.js', 'bridge-mcp.cjs', 'opencode-worker.js', 'store-lock.cjs', 'pi-governed-supervisor.cjs', 'pi-governed-session.cjs']) put(name, 0)
  put('duty-rewake-waiter.cjs', 86_400_000)
  expect(findBuildProblems(dir, STARTED)).toEqual([
    'duty-channel.cjs: missing',
    expect.stringContaining('duty-rewake-waiter.cjs: older than this build'),
    'pi-governed-files.cjs: missing',
  ])
  put('pi-governed-files.cjs', 0)
  put('duty-channel.cjs', 0)
  put('duty-rewake-waiter.cjs', 0)
  expect(findBuildProblems(dir, STARTED)).toEqual([])
})
