// stop-install-daemons.ps1: fixture runs of the selection logic, plus one real run against processes
// this test starts from its own temp directory. No other process is ever a candidate: the script is
// only pointed at those temp paths.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const buildDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'build')
const SCRIPT = path.join(buildDir, 'stop-install-daemons.ps1')
const EXE = 'C:\\Users\\user\\AppData\\Local\\Programs\\jerico\\resources\\bridge-agent.exe'
const OTHER = 'D:\\Other Install\\resources\\bridge-agent.exe'
const T1 = '2026-11-06T10:00:00.0000000Z'
const T2 = '2026-11-06T10:05:00.0000000Z'

const scratch = mkdtempSync(path.join(tmpdir(), 'jerico-installer-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const daemon = (pid: number, over: Record<string, unknown> = {}) => ({
  pid, path: EXE, commandLine: `"${EXE}" start`, creation: T1, ...over,
})

function runScript(exePath: string, extra: string[] = []) {
  const result = spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-ExePath', exePath, ...extra,
  ], { encoding: 'utf8', timeout: 60_000, windowsHide: true })
  const lines = result.stdout.split(/\r?\n/).filter(Boolean)
  return {
    code: result.status,
    actions: lines.filter((line) => line.startsWith('ACTION ')).map((line) => line.slice(7)),
    reason: lines.filter((line) => !line.startsWith('ACTION ')).pop() ?? '',
    stderr: result.stderr,
  }
}

let fixtureCount = 0
function runFixture(fixture: Record<string, unknown>) {
  const file = path.join(scratch, `fixture-${++fixtureCount}.json`)
  writeFileSync(file, JSON.stringify({ initial: [], afterStop: [], verify: [], afterKill: [], imageLocked: false, ...fixture }))
  return runScript(EXE, ['-FixtureFile', file])
}

test('nothing running: continues without acting', () => {
  const run = runFixture({})
  assert.equal(run.code, 0)
  assert.deepEqual(run.actions, [])
})

test('another install survives: its same-named daemon is never a candidate', () => {
  const run = runFixture({ initial: [daemon(200, { path: OTHER })], verify: [daemon(200, { path: OTHER })] })
  assert.equal(run.code, 0, run.reason)
  assert.deepEqual(run.actions, [])
})

test('graceful success: the CLI stop is enough and nothing is killed', () => {
  const run = runFixture({ initial: [daemon(100)] })
  assert.equal(run.code, 0, run.reason)
  assert.deepEqual(run.actions, ['stop profile=default'])
})

test('path comparison ignores case, as NTFS does', () => {
  const run = runFixture({ initial: [daemon(100, { path: EXE.toUpperCase() })] })
  assert.deepEqual(run.actions, ['stop profile=default'])
})

test('every profile on this exe is stopped; the other install is not', () => {
  const run = runFixture({
    initial: [
      daemon(100),
      daemon(101, { commandLine: `"${EXE}" --profile dev start` }),
      daemon(200, { path: OTHER, commandLine: `"${OTHER}" --profile dev start` }),
    ],
    afterStop: [daemon(200, { path: OTHER })],
  })
  assert.equal(run.code, 0, run.reason)
  assert.deepEqual(run.actions.sort(), ['stop profile=default', 'stop profile=dev'])
})

test('an orphaned codegraph child gets no CLI stop, which could reach another install through the shared lock', () => {
  const child = daemon(150, { commandLine: `"${EXE}" codegraph` })
  const run = runFixture({ initial: [child], afterStop: [child], verify: [child] })
  assert.equal(run.code, 0, run.reason)
  assert.deepEqual(run.actions, ['kill pid=150'])
})

test('hung process: force-killed after re-verifying identity', () => {
  const run = runFixture({ initial: [daemon(100)], afterStop: [daemon(100)], verify: [daemon(100)] })
  assert.equal(run.code, 0, run.reason)
  assert.deepEqual(run.actions, ['stop profile=default', 'kill pid=100'])
})

test('hung process that survives the kill aborts with its PID', () => {
  const run = runFixture({ initial: [daemon(100)], afterStop: [daemon(100)], verify: [daemon(100)], afterKill: [daemon(100)] })
  assert.equal(run.code, 3)
  assert.deepEqual(run.actions, ['stop profile=default', 'kill pid=100'])
  assert.match(run.reason, /PID 100/)
})

test('PID reuse by another image: not killed, and the install may continue', () => {
  const reused = daemon(100, { path: 'C:\\Windows\\System32\\notepad.exe', creation: T2 })
  const run = runFixture({ initial: [daemon(100)], afterStop: [daemon(100)], verify: [reused] })
  assert.equal(run.code, 0, run.reason)
  assert.deepEqual(run.actions, ['stop profile=default'])
})

test('same PID and path but a new creation time: a different process, so not killed, and it aborts', () => {
  const respawned = daemon(100, { creation: T2 })
  const run = runFixture({ initial: [daemon(100)], afterStop: [respawned], verify: [respawned], afterKill: [respawned] })
  assert.equal(run.code, 3)
  assert.deepEqual(run.actions, ['stop profile=default'])
})

test('unknown creation time is not an identity: never force-killed', () => {
  const unknown = daemon(100, { creation: null })
  const run = runFixture({ initial: [unknown], afterStop: [unknown], verify: [unknown], afterKill: [unknown] })
  assert.equal(run.code, 3)
  assert.deepEqual(run.actions, ['stop profile=default'])
})

test('unreadable ownership with the image in use: aborts and touches nothing', () => {
  const unreadable = daemon(300, { path: null, commandLine: null })
  const run = runFixture({ initial: [unreadable], verify: [unreadable], imageLocked: true })
  assert.equal(run.code, 2)
  assert.deepEqual(run.actions, [])
  assert.match(run.reason, /cannot identify/)
})

test('unreadable process with the image free: it cannot be ours, so it is left alone', () => {
  const run = runFixture({ initial: [daemon(300, { path: null, commandLine: null })], imageLocked: false })
  assert.equal(run.code, 0, run.reason)
  assert.deepEqual(run.actions, [])
})

test('no owned process but the image still locked: aborts', () => {
  const run = runFixture({ imageLocked: true })
  assert.equal(run.code, 2)
})

test('an unreadable process list aborts without acting', () => {
  const run = runFixture({ inventoryError: 'Access denied' })
  assert.equal(run.code, 2)
  assert.deepEqual(run.actions, [])
  assert.match(run.reason, /Access denied/)
})

test('real processes: this install is force-stopped, the same-named one in another directory lives', async () => {
  const seed = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'PING.EXE')
  const exeFor = (install: string) => {
    const dir = path.join(scratch, install, 'resources')
    mkdirSync(dir, { recursive: true })
    const exe = path.join(dir, 'bridge-agent.exe')
    copyFileSync(seed, exe)
    return exe
  }
  const mine = exeFor('install A')
  const other = exeFor('install B')
  const start = (exe: string) => spawn(exe, ['-n', '120', '127.0.0.1'], { stdio: 'ignore', windowsHide: true })
  const exited = (child: ReturnType<typeof start>) => new Promise<void>((resolve) => child.once('exit', () => resolve()))
  const a = start(mine)
  const b = start(other)
  const aGone = exited(a)
  const bGone = exited(b)
  try {
    await new Promise((resolve) => setTimeout(resolve, 500))
    const run = runScript(mine, ['-GraceSeconds', '1', '-ForceSeconds', '5'])
    assert.equal(run.code, 0, `${run.reason} ${run.stderr}`)
    await aGone
    assert.equal(b.exitCode, null, 'the other install must still be running')
    assert.equal(b.signalCode, null, 'the other install must still be running')

    // The lock proof against a real running image, with the inventory scripted to see nothing.
    const lockFixture = path.join(scratch, 'real-lock.json')
    writeFileSync(lockFixture, JSON.stringify({ initial: [], realLock: true }))
    const held = runScript(other, ['-FixtureFile', lockFixture, '-LockSeconds', '0'])
    assert.equal(held.code, 2, held.reason)
    b.kill()
    await bGone
    await new Promise((resolve) => setTimeout(resolve, 500))
    const free = runScript(other, ['-FixtureFile', lockFixture, '-LockSeconds', '3'])
    assert.equal(free.code, 0, free.reason)
  } finally {
    a.kill()
    b.kill()
    await Promise.all([aGone, bGone])
  }
})

test('Constrained Language: the real helper exits 4 before any method call, and touches nothing', () => {
  const dir = path.join(scratch, 'constrained', 'resources')
  mkdirSync(dir, { recursive: true })
  const exe = path.join(dir, 'bridge-agent.exe')
  writeFileSync(exe, 'not running')
  const quoted = (value: string) => `'${value.replace(/'/g, "''")}'`
  const result = spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    `$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'; & ${quoted(SCRIPT)} -ExePath ${quoted(exe)}; exit $LASTEXITCODE`,
  ], { encoding: 'utf8', timeout: 60_000, windowsHide: true })
  assert.equal(result.status, 4, `stdout: ${result.stdout} stderr: ${result.stderr}`)
  assert.equal(readFileSync(exe, 'utf8'), 'not running')
})
