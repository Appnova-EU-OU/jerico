import { afterAll, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { verifyOwnedRunnerHome } from './runner-isolation-guard.mts'

// Snapshot of the parent's function references at this file's load (the
// namespace object itself is live and would not prove anything). Covers every
// child_process name the cold boundary measures plus the fs, os, http and net
// neighbors the spill reproducer checks, each through the named and default form.
const SNAPSHOT_SPECS: Record<string, readonly string[]> = {
  'node:child_process': ['exec', 'execFile', 'execFileSync', 'execSync', 'fork', 'spawn', 'spawnSync'],
  'node:fs': ['renameSync'],
  'node:os': ['homedir'],
  'node:http': ['request', 'get'],
  'node:net': ['connect', 'createConnection'],
}
type SnapshotMap = Record<string, Record<string, { named: unknown; default: unknown }>>
async function snapshotBindings(): Promise<SnapshotMap> {
  const map: SnapshotMap = {}
  for (const [specifier, names] of Object.entries(SNAPSHOT_SPECS)) {
    const ns = (await import(specifier)) as unknown as Record<string, unknown>
    const defaultObj = (ns['default'] ?? {}) as Record<string, unknown>
    map[specifier] = {}
    for (const name of names) map[specifier]![name] = { named: ns[name], default: defaultObj[name] }
  }
  return map
}
const parentBindingsAtLoad = await snapshotBindings()

const packageRoot = path.resolve(import.meta.dir, '../../../..')
const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-runner-isolation-')))
const realHostHome = fs.realpathSync(os.homedir())
fs.chmodSync(tempRoot, 0o700)

type Fixture = 'desktop' | 'migration' | 'safe' | 'config-redaction' | 'config-redaction-throw' | 'array-config' | 'token-diagnostics'
const fixturePaths: Record<Fixture, string> = {
  desktop: path.join(import.meta.dir, 'desktop-ipc-hardening.fixture.mts'),
  migration: path.join(import.meta.dir, 'ipc-migration-failures.fixture.mts'),
  safe: path.join(import.meta.dir, 'env-filter.test.ts'),
  'config-redaction': path.join(import.meta.dir, 'config-redaction.fixture.mts'),
  'config-redaction-throw': path.join(import.meta.dir, 'config-redaction-throw.fixture.mts'),
  'array-config': path.join(import.meta.dir, 'load-config-array.fixture.mts'),
  'token-diagnostics': path.join(import.meta.dir, 'token-store-selected-diagnostics.fixture.mts'),
}

// Explicit completed-test count per fixture. Each value equals the number of
// registered tests in that fixture; a positive count alone is not accepted.
const expectedCompletedTests: Record<Fixture, number> = {
  safe: 0,
  desktop: 1,
  migration: 2,
  'config-redaction': 13,
  'config-redaction-throw': 8,
  'array-config': 1,
  'token-diagnostics': 2,
}

const scenarios: { name: string; fixtures: Fixture[] }[] = [
  { name: 'desktop-first', fixtures: ['desktop', 'migration'] },
  { name: 'migration-first', fixtures: ['migration', 'desktop'] },
  { name: 'safe-first', fixtures: ['safe', 'desktop', 'migration'] },
  { name: 'safe-middle', fixtures: ['desktop', 'safe', 'migration'] },
  { name: 'safe-last', fixtures: ['desktop', 'migration', 'safe'] },
  { name: 'config-redaction-first', fixtures: ['config-redaction', 'config-redaction-throw', 'desktop', 'migration'] },
  { name: 'config-redaction-throw-first', fixtures: ['config-redaction-throw', 'safe', 'config-redaction'] },
  { name: 'desktop-then-redaction', fixtures: ['desktop', 'config-redaction', 'migration', 'config-redaction-throw'] },
  { name: 'array-config-first', fixtures: ['array-config', 'desktop', 'migration', 'safe'] },
  { name: 'array-config-last', fixtures: ['desktop', 'safe', 'migration', 'array-config'] },
  { name: 'token-diagnostics-first', fixtures: ['token-diagnostics', 'config-redaction', 'safe', 'migration'] },
  { name: 'token-diagnostics-last', fixtures: ['config-redaction-throw', 'desktop', 'migration', 'token-diagnostics'] },
  { name: 'array-token-redaction-safe', fixtures: ['array-config', 'token-diagnostics', 'config-redaction', 'desktop', 'safe'] },
]

afterAll(() => {
  // Child fixture HOME cleanup is allowed only after independent marker
  // verification in the parent; never sweep an unverified tree recursively.
  if (fs.readdirSync(tempRoot).length === 0) fs.rmdirSync(tempRoot)
})

test('Bun IPC fixtures stay contained across combined orders and discovery', () => {
  if (!process.versions.bun) throw new Error('runner isolation parent must execute under Bun')
  const executable = fs.realpathSync(process.execPath)
  if (!fs.statSync(executable).isFile() || !path.basename(executable).toLowerCase().includes('bun')) {
    throw new Error(`unexpected Bun test executable: ${executable}`)
  }

  expect(() => verifyOwnedRunnerHome({})).toThrow('runner fixture ownership proof missing or invalid')
  const probeRoot = fs.mkdtempSync(path.join(tempRoot, 'guard-probe-'))
  fs.chmodSync(probeRoot, 0o700)
  const probeHome = path.join(probeRoot, 'home-0')
  const probeMarker = path.join(probeRoot, 'marker-0')
  fs.mkdirSync(probeHome, { mode: 0o700 })
  fs.writeFileSync(probeMarker, JSON.stringify({ home: probeHome, token: 'correct-probe-token' }), { mode: 0o600, flag: 'wx' })
  expect(() => verifyOwnedRunnerHome({
    HOME: probeHome,
    JERICO_RUNNER_OWNED_ROOT: probeRoot,
    JERICO_RUNNER_HOME_MARKER: probeMarker,
    JERICO_RUNNER_HOME_TOKEN: 'wrong-probe-token',
  })).toThrow('runner fixture ownership proof missing or invalid')
  fs.unlinkSync(probeMarker)
  fs.rmdirSync(probeHome)
  fs.rmdirSync(probeRoot)

  // Direct/manual invocation with the real HOME is guard-only. The fixture
  // must reject before any app import and has no code that deletes HOME.
  const realHomeEnv = { ...process.env, HOME: realHostHome, BRIDGE_PROFILE: '' }
  delete realHomeEnv['JERICO_RUNNER_OWNED_ROOT']
  delete realHomeEnv['JERICO_RUNNER_HOME_MARKER']
  delete realHomeEnv['JERICO_RUNNER_HOME_TOKEN']
  delete realHomeEnv['JERICO_RUNNER_NONCE']
  delete realHomeEnv['JERICO_RUNNER_RECEIPT']
  const realHomeProbe = Bun.spawnSync([executable, 'test', fixturePaths.desktop], {
    cwd: packageRoot,
    timeout: 15_000,
    maxBuffer: 1_000_000,
    env: realHomeEnv,
  })
  const realHomeOutput = `${realHomeProbe.stdout?.toString() ?? ''}${realHomeProbe.stderr?.toString() ?? ''}`
  expect(realHomeProbe.success).toBe(false)
  expect(realHomeProbe.exitedDueToTimeout).toBe(false)
  expect(realHomeProbe.exitCode).not.toBe(0)
  expect(realHomeOutput).toContain('runner fixture ownership proof missing or invalid')
  expect(realHomeOutput).not.toContain('registerIpcHandlers')

  let childIndex = 0
  for (const scenario of scenarios) {
    for (const fixture of scenario.fixtures) {
      const ownedHome = path.join(tempRoot, `home-${childIndex++}`)
      fs.mkdirSync(ownedHome, { mode: 0o700 })
      const testArgs = [executable, 'test', '--no-orphans', fixturePaths[fixture]]
      const env = { ...process.env, HOME: ownedHome, BRIDGE_PROFILE: '' }
      let markerPath = ''
      let receiptPath = ''
      let token = ''
      let nonce = ''
      if (fixture !== 'safe') {
        const childNumber = childIndex - 1
        markerPath = path.join(tempRoot, `marker-${childNumber}`)
        receiptPath = path.join(tempRoot, `receipt-${childNumber}.json`)
        token = crypto.randomBytes(32).toString('hex')
        nonce = crypto.randomBytes(32).toString('hex')
        fs.writeFileSync(markerPath, JSON.stringify({ home: ownedHome, nonce, token }), { mode: 0o600, flag: 'wx' })
        env['JERICO_RUNNER_OWNED_ROOT'] = tempRoot
        env['JERICO_RUNNER_HOME_MARKER'] = markerPath
        env['JERICO_RUNNER_HOME_TOKEN'] = token
        env['JERICO_RUNNER_NONCE'] = nonce
        env['JERICO_RUNNER_RECEIPT'] = receiptPath
      }
      const result = Bun.spawnSync(testArgs, {
        cwd: packageRoot,
        timeout: 30_000,
        maxBuffer: 2_000_000,
        env,
      })
      const output = `${result.stdout?.toString() ?? ''}${result.stderr?.toString() ?? ''}`
      let validChildReceipt = fixture === 'safe'
      if (fixture === 'safe') {
        // This child has no HOME deletion responsibility; clean only the
        // parent-created, uniquely named empty directory.
        fs.rmdirSync(ownedHome)
      } else {
        const markerValid = verifyParentOwnedChild(ownedHome, markerPath, token, nonce)
        const receiptValid = verifyChildReceipt({
          receiptPath, home: ownedHome, fixture, nonce, childPid: result.pid,
        })
        validChildReceipt = markerValid && receiptValid
        if (markerValid) {
          fs.rmSync(ownedHome, { recursive: true, force: true })
          fs.unlinkSync(markerPath)
          if (receiptValid) fs.unlinkSync(receiptPath)
        }
      }
      expect(result.success, `${scenario.name}/${fixture}: ${output}`).toBe(true)
      expect(result.exitedDueToTimeout, `${scenario.name}/${fixture}: ${output}`).toBe(false)
      expect(result.exitCode, `${scenario.name}/${fixture}: ${output}`).toBe(0)
      expect(result.pid).toBeGreaterThan(0)
      expect(validChildReceipt, `${scenario.name}/${fixture}: nonce-bound child receipt invalid`).toBe(true)
      expect(fs.existsSync(ownedHome), `${scenario.name}/${fixture}: parent did not clean its verified HOME`).toBe(false)
    }
  }
}, 300_000)

function verifyParentOwnedChild(home: string, markerPath: string, token: string, nonce: string): boolean {
  try {
    const root = fs.realpathSync(tempRoot)
    const canonicalHome = fs.realpathSync(home)
    const canonicalMarker = fs.realpathSync(markerPath)
    const homeMatch = /^home-(\d+)$/.exec(path.basename(canonicalHome))
    const rootInfo = fs.statSync(root)
    const homeInfo = fs.statSync(canonicalHome)
    const markerInfo = fs.lstatSync(canonicalMarker)
    const proof = JSON.parse(fs.readFileSync(canonicalMarker, 'utf8')) as { home?: unknown; nonce?: unknown; token?: unknown }
    return root === tempRoot && canonicalHome === home && canonicalMarker === markerPath &&
      path.dirname(canonicalHome) === root && path.dirname(canonicalMarker) === root &&
      !!homeMatch && path.basename(canonicalMarker) === `marker-${homeMatch[1]}` &&
      rootInfo.isDirectory() && homeInfo.isDirectory() && markerInfo.isFile() &&
      (typeof process.getuid !== 'function' || (rootInfo.uid === process.getuid() && homeInfo.uid === process.getuid() && markerInfo.uid === process.getuid())) &&
      (rootInfo.mode & 0o777) === 0o700 && (homeInfo.mode & 0o777) === 0o700 && (markerInfo.mode & 0o777) === 0o600 &&
      proof.home === canonicalHome && proof.token === token && proof.nonce === nonce
  } catch {
    return false
  }
}

function verifyChildReceipt(input: {
  receiptPath: string
  home: string
  fixture: Fixture
  nonce: string
  childPid: number
}): boolean {
  try {
    const canonicalPath = fs.realpathSync(input.receiptPath)
    const home = fs.realpathSync(input.home)
    const root = fs.realpathSync(tempRoot)
    const stat = fs.lstatSync(canonicalPath)
    const receipt = JSON.parse(fs.readFileSync(canonicalPath, 'utf8')) as {
      schema?: unknown; nonce?: unknown; home?: unknown; fixture?: unknown; childPid?: unknown; bunVersion?: unknown
      completedTests?: unknown; deniedSubprocessProbes?: unknown; deniedNetworkProbes?: unknown
      handlerSubprocessCalls?: unknown; handlerNetworkCalls?: unknown; configPaths?: unknown
      inertBoundaryEvents?: unknown; inertProbeEvents?: unknown
    }
    const expectedTests = expectedCompletedTests[input.fixture]
    const configPaths = receipt.configPaths
    return canonicalPath === input.receiptPath && path.dirname(canonicalPath) === root &&
      path.basename(canonicalPath) === path.basename(input.home).replace('home-', 'receipt-') + '.json' &&
      stat.isFile() && (typeof process.getuid !== 'function' || stat.uid === process.getuid()) &&
      (stat.mode & 0o777) === 0o600 && receipt.schema === 'jerico-runner-child-receipt-v1' &&
      receipt.nonce === input.nonce && receipt.home === home && receipt.fixture === input.fixture &&
      receipt.childPid === input.childPid && receipt.bunVersion === process.versions.bun &&
      receipt.completedTests === expectedTests && Number(receipt.deniedSubprocessProbes) > 0 &&
      Number(receipt.deniedNetworkProbes) > 0 && receipt.handlerSubprocessCalls === 0 &&
      receipt.handlerNetworkCalls === 0 && inertBoundaryEventsValid(input.fixture, receipt) &&
      Array.isArray(configPaths) && configPaths.length > 0 &&
      configPaths.every((configPath) => typeof configPath === 'string' &&
        !path.relative(home, configPath).startsWith('..') && !path.isAbsolute(path.relative(home, configPath)))
  } catch {
    return false
  }
}

// Static discovery oracle: the two process-global leakers must not exist as
// default-discovered suites, and every fixture must stay outside Bun's default
// discovery (so the parent is the only path that executes them).
test('legacy same-process leakers are gone and fixtures stay outside default discovery', async () => {
  const { isBunTestFile } = await import('../../../../scripts/test-discovery.mjs')
  for (const legacy of ['load-config-array.test.ts', 'token-store-selected-diagnostics.test.ts']) {
    expect(fs.existsSync(path.join(import.meta.dir, legacy)), `${legacy} must not be default-discovered`).toBe(false)
  }
  for (const fixture of Object.keys(fixturePaths) as Fixture[]) {
    if (fixture === 'safe') continue
    expect(isBunTestFile(fixturePaths[fixture]), `${fixture} must not be default-discovered`).toBe(false)
  }
})

// Same-process spill reproducer, built from the exact old mock preambles
// (runner-legacy-mock-preambles.fixture.txt, extracted from base 98c924fb). The
// old test bodies are NOT included; each preamble runs only in its own owned
// child, and the probe checks original references captured before any mock.
test('old process-global mock preambles cannot spill into neighbor bindings; new children leave the parent intact', async () => {
  const spillDir = fs.mkdtempSync(path.join(tempRoot, 'spill-'))
  fs.chmodSync(spillDir, 0o700)
  try {
    const snapshot = fs.readFileSync(path.join(import.meta.dir, 'runner-legacy-mock-preambles.fixture.txt'), 'utf8')
    const arrayStart = snapshot.indexOf('=== ARRAY ===')
    const tokenStart = snapshot.indexOf('=== TOKEN ===')
    expect(arrayStart).toBeGreaterThanOrEqual(0)
    expect(tokenStart).toBeGreaterThan(arrayStart)
    const spillHome = path.join(spillDir, 'home')
    fs.mkdirSync(spillHome, { mode: 0o700 })
    const arrayPreamble = snapshot.slice(arrayStart + '=== ARRAY ===\n'.length, tokenStart)
    const tokenPreamble = snapshot.slice(tokenStart + '=== TOKEN ===\n'.length).replace("'__FIXTURE_HOME__'", `'${spillHome}'`)
    const testBody = "test('instrumented old preamble installed its mocks', () => { expect(true).toBe(true) })\n"
    const arrayLeak = path.join(spillDir, 'old-array-preamble.leak.ts')
    const tokenLeak = path.join(spillDir, 'old-token-preamble.leak.ts')
    fs.writeFileSync(arrayLeak, arrayPreamble.replace("import { afterAll, expect, mock, test } from 'bun:test'", "import { expect, mock, test } from 'bun:test'") + testBody)
    fs.writeFileSync(tokenLeak, tokenPreamble.replace("import { afterAll, beforeEach, expect, mock, test } from 'bun:test'", "import { expect, mock, test } from 'bun:test'") + testBody)
    // Original references captured before any preamble is evaluated.
    const capture = path.join(spillDir, 'capture-originals.test.ts')
    fs.writeFileSync(capture, [
      "import * as cp from 'node:child_process'",
      "import * as fsns from 'node:fs'",
      "import * as osns from 'node:os'",
      "import * as http from 'node:http'",
      "const g = globalThis as unknown as Record<string, unknown>",
      "g['__originals'] = { execFileSync: cp.execFileSync, spawnSync: cp.spawnSync, renameSync: fsns.renameSync, homedir: osns.homedir, httpRequest: http.request }",
      "",
    ].join('\n'))
    const probe = path.join(spillDir, 'neighbor-probe.test.ts')
    fs.writeFileSync(probe, [
      "import * as cp from 'node:child_process'",
      "import * as fsns from 'node:fs'",
      "import * as osns from 'node:os'",
      "import * as http from 'node:http'",
      "import { expect, test } from 'bun:test'",
      "const o = (globalThis as unknown as Record<string, Record<string, unknown>>)['__originals']!",
      "test('neighbor bindings are the original references', () => {",
      "  expect(cp.execFileSync).toBe(o['execFileSync'] as never)",
      "  expect(cp.spawnSync).toBe(o['spawnSync'] as never)",
      "  expect(fsns.renameSync).toBe(o['renameSync'] as never)",
      "  expect(osns.homedir).toBe(o['homedir'] as never)",
      "  expect(http.request).toBe(o['httpRequest'] as never)",
      "})",
      "",
    ].join('\n'))
    const env = { ...process.env, HOME: spillHome, BRIDGE_PROFILE: '' }
    const bun = fs.realpathSync(process.execPath)
    const run = (files: string[]) => Bun.spawnSync([bun, 'test', ...files], { cwd: packageRoot, timeout: 60_000, maxBuffer: 4_000_000, env })
    const text = (r: ReturnType<typeof run>) => `${r.stdout?.toString() ?? ''}${r.stderr?.toString() ?? ''}`
    // OLD oracle (intended red): the leaking preambles in the same process as the probe.
    const oldOrder = run([capture, arrayLeak, tokenLeak, probe])
    expect(oldOrder.exitCode, 'old same-process order must reproduce the spill').not.toBe(0)
    expect(text(oldOrder), 'the failure must be the neighbor binding check').toContain('(fail) neighbor bindings are the original references')
    // NEW: each preamble runs only in its own child; the probe stays green in-process.
    for (const leak of [arrayLeak, tokenLeak]) {
      const child = run([leak])
      expect(child.exitCode, `${path.basename(leak)} must pass in its own child`).toBe(0)
    }
    const newOrder = run([capture, probe])
    expect(newOrder.exitCode, `neighbor probe must stay green: ${text(newOrder)}`).toBe(0)
    // Parent bindings captured at this file's load are unchanged after the real children ran.
    // Bounded evidence: only the names in SNAPSHOT_SPECS, not every binding.
    const parentBindingsNow = await snapshotBindings()
    for (const [specifier, names] of Object.entries(parentBindingsAtLoad)) {
      for (const [name, before] of Object.entries(names)) {
        expect(parentBindingsNow[specifier]![name]!.named, `${specifier} ${name} named binding changed`).toBe(before.named)
        expect(parentBindingsNow[specifier]![name]!.default, `${specifier} ${name} default binding changed`).toBe(before.default)
      }
    }
  } finally {
    // spillDir is this test's own mkdtemp directory under the parent-owned root.
    fs.rmSync(spillDir, { recursive: true, force: true })
  }
})

// Inert boundary evidence. Runtime events are permitted in-memory keychain
// commands that app code executed; probe events are the child's positive
// binding probe. The token fixture must show exactly its two probe events and a
// positive runtime count; every other fixture must report neither. Illegal
// subprocess calls never appear here (they are handler calls, required zero above).
// Exact counts for the token child (two tests): 7 permitted runtime keychain
// commands and 2 positive probe events. The write test runs update, read-back and
// staging delete (3); the delete test runs two deletes and two confirming reads (4).
const TOKEN_INERT_RUNTIME_EVENTS = 7
const TOKEN_INERT_PROBE_EVENTS = 2
function inertBoundaryEventsValid(fixture: Fixture, receipt: { inertBoundaryEvents?: unknown; inertProbeEvents?: unknown }): boolean {
  const runtime = receipt.inertBoundaryEvents
  const probe = receipt.inertProbeEvents
  if (fixture === 'token-diagnostics') {
    return probe === TOKEN_INERT_PROBE_EVENTS && runtime === TOKEN_INERT_RUNTIME_EVENTS
  }
  return (runtime === undefined || runtime === 0) && (probe === undefined || probe === 0)
}
