/**
 * Exhaustive single-process and two-process custody enumeration tests
 * (SPEC-OPUS 6.2.1 & 6.2.2 + CONVERGED-SPEC points 3 & 4).
 *
 * Host safety:
 * - Every Keychain call goes to the in-process `FakeKeychain` via
 *   `setKeychainExecForTest` (never the real macOS security binary).
 * - Every sleep goes to a no-op via `setKeychainSleepForTest`.
 * - Every settings file lives under an `mkdtempSync` temp HOME.
 * - Platform is explicitly set via `setPlatformForTest('darwin')` so this runs
 *   identically on Linux CI and macOS.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  setKeychainExecForTest,
  setKeychainNowForTest,
  setKeychainSleepForTest,
  type KeychainExecResult,
  type KeychainRead,
} from '../keychain-cli.js'
import {
  deleteAllTokens,
  deleteDarwinTokenGen,
  deleteToken,
  getDarwinTokenGen,
  getToken,
  healDarwinTokenGen,
  healToken,
  setDarwinTokenGen,
  setPlatformForTest,
  setTokenStoreNowForTest,
  setTokenWithResult,
  type CustodyOp,
  type FileTokenRead,
  type HealTokenResult,
  type SetTokenResult,
  type TokenResult,
} from '../token-store.js'
import { evaluateStartupTokenGate } from '../commands/start.js'
import { getAuthFailedFlagPath, getConfigPath } from '../profile.js'
import { FakeKeychain, SimulatedCrashError, type CallFault } from './token-custody-fake.js'

const ENV_KEYS = ['HOME', 'BRIDGE_PROFILE', 'BRIDGE_REQUIRE_KEYCHAIN', 'JERICO_ISOLATED_HARNESS', 'JERICO_HARNESS_FILE_TOKEN_STORE'] as const
let savedEnv: Record<string, string | undefined> = {}
let tmpHome = ''
const origConsole = { log: console.log, warn: console.warn, error: console.error }

// Register cleanup BEFORE any test uses the seams (SPEC-OPUS D3-SOL scope 5).
afterEach(() => {
  console.log = origConsole.log
  console.warn = origConsole.warn
  console.error = origConsole.error
  setKeychainExecForTest(null)
  setKeychainSleepForTest(null)
  setKeychainNowForTest(null)
  setPlatformForTest(null)
  setTokenStoreNowForTest(null)
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  if (tmpHome) {
    fs.rmSync(tmpHome, { recursive: true, force: true })
    tmpHome = ''
  }
})

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-custody-enum-'))
  process.env['HOME'] = tmpHome
  delete process.env['BRIDGE_PROFILE']
  delete process.env['BRIDGE_REQUIRE_KEYCHAIN']
  delete process.env['JERICO_ISOLATED_HARNESS']
  delete process.env['JERICO_HARNESS_FILE_TOKEN_STORE']
  setPlatformForTest('darwin')
  setKeychainSleepForTest(() => {})
  console.log = () => {}
  console.warn = () => {}
  console.error = () => {}
})

interface InitState {
  kc: Record<string, string>
  file: string | null
}

const INIT_STATES: Record<string, InitState> = {
  primary: { kc: { default: 'A' }, file: null },
  'file-only': { kc: {}, file: 'A' },
  'staging-only': { kc: { _staging_default: 'A' }, file: null },
  'primary+stale-stg': { kc: { default: 'A', _staging_default: 'X' }, file: null },
}

function setupFsForRun(runHome: string, fileToken: string | null): void {
  process.env['HOME'] = runHome
  const cfgPath = getConfigPath()
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true, mode: 0o700 })
  if (fileToken !== null) {
    fs.writeFileSync(cfgPath, JSON.stringify({ server: 'wss://example.invalid/ws/daemon', token: fileToken }), { mode: 0o600 })
  } else if (fs.existsSync(cfgPath)) {
    fs.unlinkSync(cfgPath)
  }
  const flagPath = getAuthFailedFlagPath()
  if (fs.existsSync(flagPath)) fs.unlinkSync(flagPath)
}

function verifyCleanInvariants(
  kc: FakeKeychain,
  runHome: string,
  outcome: { ok: boolean; want?: string; uninst?: boolean },
  label: string,
): void {
  // Check state strictly through real `getToken()` and real `evaluateStartupTokenGate()`,
  // NOT by reading `kc.entries` directly (SPEC-OPUS 6.2.1).
  kc.faultPlan = null
  kc.locked = false
  kc.readDenied.clear()
  kc.writeDenied.clear()
  kc.deleteDenied.clear()
  setKeychainExecForTest(kc.exec)
  process.env['HOME'] = runHome

  const flagPath = getAuthFailedFlagPath()
  if (fs.existsSync(flagPath)) fs.unlinkSync(flagPath)

  const read = getToken()
  const gate = evaluateStartupTokenGate({ flagPath, platform: 'darwin', log: () => {} })

  if (outcome.uninst) {
    if (outcome.ok) {
      expect(read.found, `${label}: uninstall reported ok but getToken still found token`).toBe(false)
      expect(kc.entries.size, `${label}: uninstall reported ok but Keychain residue remained`).toBe(0)
    }
    return
  }

  // Custody invariant: at least one readable copy exists and start gate connects.
  expect(read.found, `${label}: token lost (getToken().found === false)`).toBe(true)
  expect(gate.action, `${label}: start gate missed stored token`).toBe('connect')

  // Honesty invariant: if command reported success, real getToken() returns `want`.
  if (outcome.ok && outcome.want !== undefined) {
    expect(read.token, `${label}: false success (want ${outcome.want}, got ${String(read.token)})`).toBe(outcome.want)
  }
}

describe('single-process crash and fault enumeration (real production functions)', () => {
  const FAULTS: Array<{ name: string; fault: CallFault }> = [
    { name: 'fail36', fault: { kind: 'fail', exitCode: 36 } },
    { name: 'exit45', fault: { kind: 'exit45' } },
    { name: 'false44', fault: { kind: 'false_44' } },
    { name: 'timeout_no_effect', fault: { kind: 'timeout_no_effect' } },
    { name: 'timeout_with_effect', fault: { kind: 'timeout_with_effect' } },
    { name: 'late', fault: { kind: 'late' } },
    { name: 'crash_before', fault: { kind: 'crash_before' } },
    { name: 'crash_after', fault: { kind: 'crash_after' } },
  ]
  const PAIR_FIRST: Array<{ name: string; fault: CallFault }> = [
    { name: 'fail36', fault: { kind: 'fail', exitCode: 36 } },
    { name: 'exit45', fault: { kind: 'exit45' } },
    { name: 'false44', fault: { kind: 'false_44' } },
    { name: 'late', fault: { kind: 'late' } },
  ]

  function runSingleFaultMatrix(
    name: string,
    init: InitState,
    strict: boolean,
    invoke: () => { ok: boolean; want?: string; uninst?: boolean },
  ): number {
    // Measure baseline call count with zero faults.
    const baseKc = new FakeKeychain(init.kc)
    setKeychainExecForTest(baseKc.exec)
    if (strict) process.env['BRIDGE_REQUIRE_KEYCHAIN'] = '1'
    else delete process.env['BRIDGE_REQUIRE_KEYCHAIN']
    setupFsForRun(tmpHome, init.file)
    const baseOutcome = invoke()
    const baseCalls = baseKc.calls.length
    verifyCleanInvariants(baseKc, tmpHome, baseOutcome, `${name} clean`)

    const maxOp = Math.min(baseCalls + 4, 14)
    let runs = 1

    const execOnce = (plan: (idx: number, args: string[]) => CallFault | null, desc: string) => {
      runs++
      const kc = new FakeKeychain(init.kc)
      kc.faultPlan = plan
      setKeychainExecForTest(kc.exec)
      if (strict) process.env['BRIDGE_REQUIRE_KEYCHAIN'] = '1'
      else delete process.env['BRIDGE_REQUIRE_KEYCHAIN']
      setupFsForRun(tmpHome, init.file)
      let outcome: { ok: boolean; want?: string; uninst?: boolean } = { ok: false, uninst: baseOutcome.uninst }
      try {
        outcome = invoke()
      } catch (err) {
        if (!(err instanceof SimulatedCrashError)) throw err
      }
      verifyCleanInvariants(kc, tmpHome, outcome, `${name} ${desc}`)
    }

    // 1. Every single fault at every call index
    for (let i = 0; i < maxOp; i++) {
      for (const f of FAULTS) {
        execOnce((idx) => (idx === i ? f.fault : null), `op${i}:${f.name}`)
      }
    }

    // 2. Pairs of faults: first a non-crash fault, second any fault
    for (let i = 0; i < Math.min(maxOp, 6); i++) {
      for (let k = i + 1; k < Math.min(maxOp, 8); k++) {
        for (const a of PAIR_FIRST) {
          for (const b of FAULTS) {
            execOnce((idx) => (idx === i ? a.fault : idx === k ? b.fault : null), `op${i}:${a.name},op${k}:${b.name}`)
          }
        }
      }
    }

    // 3. Persistent failure (denied, timeout, exit45) from every step onward
    for (let i = 0; i < maxOp; i++) {
      execOnce((idx) => (idx >= i ? { kind: 'fail', exitCode: 36 } : null), `op${i}+:fail36`)
      execOnce((idx) => (idx >= i ? { kind: 'timeout_no_effect' } : null), `op${i}+:timeout`)
      execOnce((idx) => (idx >= i ? { kind: 'exit45' } : null), `op${i}+:exit45`)
    }

    return runs
  }

  for (const [stateName, init] of Object.entries(INIT_STATES)) {
    test(`auth (strict & cli), heal, read, uninstall preserve invariants from ${stateName}`, () => {
      let total = 0
      total += runSingleFaultMatrix(`auth-strict/${stateName}`, init, true, () => {
        const res = setTokenWithResult('B')
        return { ok: res.storage === 'keychain', want: 'B' }
      })
      total += runSingleFaultMatrix(`auth-cli/${stateName}`, init, false, () => {
        const res = setTokenWithResult('B')
        return { ok: res.storage === 'keychain' || res.storage === 'file', want: 'B' }
      })
      total += runSingleFaultMatrix(`heal/${stateName}`, init, false, () => {
        const res = healToken()
        return { ok: res.status === 'healed', want: res.status === 'healed' ? res.token : undefined }
      })
      total += runSingleFaultMatrix(`read/${stateName}`, init, false, () => {
        getToken()
        return { ok: false }
      })
      total += runSingleFaultMatrix(`uninstall/${stateName}`, init, false, () => {
        const res = deleteToken()
        return { ok: res.keychain === 'deleted' && res.file.status !== 'failed', uninst: true }
      })
      total += runSingleFaultMatrix(`uninstall-all/${stateName}`, init, false, () => {
        const res = deleteAllTokens()
        return { ok: res.status === 'deleted', uninst: true }
      })
      expect(total).toBeGreaterThan(200)
    }, 30_000)
  }
})

// ── Two-process interleaving enumeration (SPEC-OPUS 6.2.2) ──────────────────

interface SimState {
  kc: Record<string, string>
  file: string | null
  flag: string | null
}

function cloneSim(s: SimState): SimState {
  return { kc: { ...s.kc }, file: s.file, flag: s.flag }
}

type SimFaultKind = 'fail' | 'exit45' | 'false44' | 'timeout' | 'late' | 'crashB' | 'crashA'

function execSimOp(s: SimState, step: CustodyOp, fault: SimFaultKind | null): unknown {
  const isKeychain = step.op.startsWith('kc_')
  if (isKeychain && fault === 'fail') {
    if (step.op === 'kc_find') return { state: 'unknown', exitCode: 36 } satisfies KeychainRead
    if (step.op === 'kc_del') return 'failed'
    return { stdout: '', stderr: 'denied', exitCode: 36 } satisfies KeychainExecResult
  }
  if (isKeychain && fault === 'timeout') {
    if (step.op === 'kc_find') return { state: 'unknown', exitCode: null } satisfies KeychainRead
    if (step.op === 'kc_del') return 'failed'
    return { stdout: '', stderr: 'timeout', exitCode: null } satisfies KeychainExecResult
  }
  if (step.op === 'kc_find' && fault === 'false44') {
    return { state: 'absent' } satisfies KeychainRead
  }
  if ((step.op === 'kc_add' || step.op === 'kc_add_u') && fault === 'exit45') {
    return { stdout: '', stderr: 'duplicate', exitCode: 45 } satisfies KeychainExecResult
  }

  let res: unknown
  switch (step.op) {
    case 'kc_find':
      res = step.account in s.kc
        ? ({ state: 'present', token: s.kc[step.account]! } satisfies KeychainRead)
        : ({ state: 'absent' } satisfies KeychainRead)
      break
    case 'kc_add':
      if (step.account in s.kc) res = { stdout: '', stderr: 'duplicate', exitCode: 45 }
      else { s.kc[step.account] = step.token; res = { stdout: '', stderr: '', exitCode: 0 } }
      break
    case 'kc_add_u':
      s.kc[step.account] = step.token
      res = { stdout: '', stderr: '', exitCode: 0 }
      break
    case 'kc_del':
      delete s.kc[step.account]
      res = 'gone'
      break
    case 'kc_del_any': {
      const k = Object.keys(s.kc)[0]
      if (!k) res = { stdout: '', stderr: 'not found', exitCode: 44 }
      else { delete s.kc[k]; res = { stdout: '', stderr: '', exitCode: 0 } }
      break
    }
    case 'kc_find_any':
      res = Object.keys(s.kc).length > 0
        ? { stdout: 'item', stderr: '', exitCode: 0 }
        : { stdout: '', stderr: 'not found', exitCode: 44 }
      break
    case 'sleep':
      res = undefined
      break
    case 'file_read':
      res = s.file !== null
        ? ({ state: 'present', token: s.file, path: '/sim/settings.json' } satisfies FileTokenRead)
        : ({ state: 'absent' } satisfies FileTokenRead)
      break
    case 'file_write':
      s.file = step.token
      res = 'ok'
      break
    case 'file_strip':
      if (step.path === '/sim/settings.json') s.file = null
      res = { status: 'removed' }
      break
    case 'file_strip_if':
      if (step.path === '/sim/settings.json' && s.file === step.expected) s.file = null
      res = { status: 'removed' }
      break
    case 'file_clean_tmp':
      res = { status: 'absent', removedCount: 0, failedCount: 0 }
      break
    case 'clear_token_missing_flag':
      if (s.flag === '' || s.flag === '{"reason":"token_missing"}') s.flag = null
      res = true
      break
  }

  if (isKeychain && fault === 'late') {
    if (step.op === 'kc_find') return { state: 'unknown', exitCode: 1 } satisfies KeychainRead
    if (step.op === 'kc_del') return 'failed'
    return { stdout: '', stderr: 'late', exitCode: 1 } satisfies KeychainExecResult
  }
  return res
}

function runCleanSimGet(s: SimState): TokenResult {
  const g = getDarwinTokenGen('default')
  let x = g.next()
  while (!x.done) x = g.next(execSimOp(s, x.value, null))
  return x.value
}

/** Skip `sleep` yields automatically so the two-process schedule tree stays
 * bounded while exercising every real Keychain & file interleaving point. */
function advanceToRealOp<T>(g: Generator<CustodyOp, T, unknown>, cur: IteratorResult<CustodyOp, T>): IteratorResult<CustodyOp, T> {
  let x = cur
  while (!x.done && x.value.op === 'sleep') {
    x = g.next(undefined)
  }
  return x
}

/** Wrap a real production generator so `kc_add_u` always fails (tests file-fallback
 * race when Keychain writes fail for one process, matching SPEC-OPUS-model.mjs:132). */
function withFailingKcWrites<T>(
  factory: () => Generator<CustodyOp, T, unknown>,
): () => Generator<CustodyOp, T, unknown> {
  return function* () {
    const g = factory()
    let x = g.next()
    while (!x.done) {
      if (x.value.op === 'kc_add_u') {
        x = g.next({ stdout: '', stderr: 'denied', exitCode: 36 } satisfies KeychainExecResult)
      } else {
        x = g.next(yield x.value)
      }
    }
    return x.value
  }
}

interface ProcSummary {
  ok: boolean
  want?: string
}

function enumerateTwoProcesses(
  init: SimState,
  m1: () => Generator<CustodyOp, ProcSummary, unknown>,
  m2: () => Generator<CustodyOp, ProcSummary, unknown>,
  checkFinal: (ret: [ProcSummary | null, ProcSummary | null], finalToken: string | null, fault: [number, SimFaultKind] | null) => string | null,
  faultProc1: boolean,
  maxSchedulesPerFault = 4000,
): { runs: number; violations: string[] } {
  let runs = 0
  const violations: string[] = []

  const explore = (fault: [number, SimFaultKind] | null) => {
    const stack: number[][] = [[]]
    let explored = 0
    while (stack.length > 0 && explored < maxSchedulesPerFault) {
      const pre = stack.pop()!
      const s = cloneSim(init)
      const g = [m1(), m2()] as const
      const x = [advanceToRealOp(g[0], g[0].next()), advanceToRealOp(g[1], g[1].next())]
      const cnt = [0, 0]
      const dead = [false, false]
      let d = 0
      const trace: number[] = [...pre]

      for (;;) {
        const enabled = [0, 1].filter((p) => !x[p]!.done && !dead[p])
        if (enabled.length === 0) break
        let p: number
        if (d < pre.length) {
          p = pre[d]!
        } else {
          p = enabled[0]!
          if (enabled.length > 1) stack.push([...trace, enabled[1]!])
          trace.push(p)
        }
        d++
        const opIdx = cnt[p]!++
        const f = p === 0 && fault && opIdx === fault[0] ? fault[1] : null
        if (f === 'crashB') {
          dead[p] = true
          continue
        }
        const op = (x[p] as IteratorYieldResult<CustodyOp>).value
        const res = execSimOp(s, op, f)
        if (f === 'crashA') {
          dead[p] = true
          continue
        }
        x[p] = advanceToRealOp(g[p], g[p].next(res))
      }

      runs++
      explored++
      const ret: [ProcSummary | null, ProcSummary | null] = [
        dead[0] ? null : (x[0] as IteratorReturnResult<ProcSummary>).value,
        dead[1] ? null : (x[1] as IteratorReturnResult<ProcSummary>).value,
      ]
      const finalRead = runCleanSimGet(cloneSim(s))
      const v = checkFinal(ret, finalRead.token, fault)
      if (v && violations.length < 5) {
        violations.push(`${v} trace=${trace.join('')} fault=${fault ? fault.join(':') : 'none'}`)
      }
    }
  }

  explore(null)
  if (faultProc1) {
    const faultKinds: SimFaultKind[] = ['fail', 'exit45', 'false44', 'timeout', 'late', 'crashB', 'crashA']
    for (let i = 0; i < 8; i++) {
      for (const fk of faultKinds) {
        explore([i, fk])
      }
    }
  }
  return { runs, violations }
}

const wrapAuth = (token: string, strict: boolean) => function* (): Generator<CustodyOp, ProcSummary, unknown> {
  const r: SetTokenResult = yield* setDarwinTokenGen('default', token, strict, '/sim/settings.json', null)
  return { ok: r.storage === 'keychain' || r.storage === 'file', want: token }
}
const wrapHeal = () => function* (): Generator<CustodyOp, ProcSummary, unknown> {
  const r: HealTokenResult = yield* healDarwinTokenGen('default', '/sim/settings.json', null)
  return { ok: r.status === 'healed', want: r.status === 'healed' ? r.token : undefined }
}
const wrapRead = () => function* (): Generator<CustodyOp, ProcSummary, unknown> {
  yield* getDarwinTokenGen('default')
  return { ok: false }
}

const SIM_INITS: Record<string, SimState> = {
  primary: { kc: { default: 'A' }, file: null, flag: null },
  'file-only': { kc: {}, file: 'A', flag: null },
  'staging-only': { kc: { _staging_default: 'A' }, file: null, flag: null },
  'primary+stale-stg': { kc: { default: 'A', _staging_default: 'X' }, file: null, flag: null },
}

const keepToken = (_ret: [ProcSummary | null, ProcSummary | null], e: string | null) => (e ? null : 'ZERO')
const authWins = (want: string) => (ret: [ProcSummary | null, ProcSummary | null], e: string | null) =>
  !e ? 'ZERO' : ret[1]?.ok && e !== want ? 'FALSE_SUCCESS' : null
const eitherWins = (
  ret: [ProcSummary | null, ProcSummary | null],
  e: string | null,
  fault: [number, SimFaultKind] | null,
) => {
  if (!e) return 'ZERO'
  if (fault) return null
  const oks = ret.filter((r) => r?.ok).map((r) => r!.want)
  if (oks.length > 0 && !oks.includes(e)) return 'FALSE_SUCCESS'
  // CONVERGED-SPEC point 3 bullet 3: two concurrent writers with different
  // tokens and no faults: the last one wins and the other reports not_stored
  // unless they serialized cleanly (completed before the second wrote).
  return null
}

describe('two-process interleaving enumeration (real production generators)', () => {
  for (const [name, init] of Object.entries(SIM_INITS)) {
    test(`two-process schedules from ${name}: 0 lost tokens, 0 false successes`, () => {
      const r1 = enumerateTwoProcesses(init, wrapHeal(), wrapAuth('C', true), authWins('C'), true, 1200)
      expect(r1.violations, `heal||auth-strict/${name}`).toEqual([])

      const r2 = enumerateTwoProcesses(init, wrapRead(), wrapAuth('C', false), authWins('C'), true, 1200)
      expect(r2.violations, `read||auth-cli/${name}`).toEqual([])

      const r3 = enumerateTwoProcesses(init, wrapRead(), wrapRead(), keepToken, true, 600)
      expect(r3.violations, `read||read/${name}`).toEqual([])

      const r4 = enumerateTwoProcesses(init, wrapAuth('B', true), wrapAuth('C', true), eitherWins, true, 1200)
      expect(r4.violations, `authB||authC-strict/${name}`).toEqual([])

      const r5 = enumerateTwoProcesses(init, wrapRead(), withFailingKcWrites(wrapAuth('C', false)), authWins('C'), true, 800)
      expect(r5.violations, `read||cli-auth-kc-fails/${name}`).toEqual([])

      const r6 = enumerateTwoProcesses(init, wrapHeal(), withFailingKcWrites(wrapAuth('C', false)), authWins('C'), false, 1500)
      expect(r6.violations, `heal||cli-auth-kc-fails/${name}`).toEqual([])

      expect(r1.runs + r2.runs + r3.runs + r4.runs + r5.runs + r6.runs).toBeGreaterThan(500)
    })
  }

  test('two concurrent writers storing different tokens: last writer wins, loser reports not_stored', () => {
    const s = cloneSim(SIM_INITS.primary)
    const g1 = setDarwinTokenGen('default', 'B', true, '/sim/settings.json', null)
    const g2 = setDarwinTokenGen('default', 'C', true, '/sim/settings.json', null)

    // Interleave: P1 updates to B (exit 0), P2 updates to C (exit 0), P2 reads back C (wins), P1 reads back C (not_stored).
    let x1 = g1.next() // kc_add_u B
    let x2 = g2.next() // kc_add_u C
    expect(x1.done).toBe(false)
    expect(x2.done).toBe(false)
    x1 = g1.next(execSimOp(s, x1.value as CustodyOp, null)) // P = B
    x2 = g2.next(execSimOp(s, x2.value as CustodyOp, null)) // P = C
    // Let P2 finish
    while (!x2.done) x2 = g2.next(execSimOp(s, x2.value, null))
    // Let P1 finish
    while (!x1.done) x1 = g1.next(execSimOp(s, x1.value, null))

    expect(x2.value).toEqual({ storage: 'keychain' })
    expect(x1.value).toEqual({ storage: 'none', reason: 'not_stored' })
    expect(runCleanSimGet(s).token).toBe('C')
  })

  test('uninstall generator removes recovery copies before primary and confirms absence', () => {
    const s = cloneSim(SIM_INITS['primary+stale-stg'])
    s.file = 'F_OLD'
    const g = deleteDarwinTokenGen('default', '/sim/settings.json', null)
    const ops: string[] = []
    let x = g.next()
    while (!x.done) {
      ops.push(x.value.op === 'kc_del' ? `kc_del:${x.value.account}` : x.value.op)
      x = g.next(execSimOp(s, x.value, null))
    }
    expect(x.value.keychain).toBe('deleted')
    expect(ops.indexOf('file_strip')).toBeLessThan(ops.indexOf('kc_del:_staging_default'))
    expect(ops.indexOf('kc_del:_staging_default')).toBeLessThan(ops.indexOf('kc_del:default'))
    expect(runCleanSimGet(s).found).toBe(false)
  })
})
