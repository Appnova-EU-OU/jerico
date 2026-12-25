/**
 * Strict in-process fake for `/usr/bin/security` used via `setKeychainExecForTest`
 * (SPEC-OPUS 6.1). Never spawns any process or touches the real macOS Keychain.
 */

import { KEYCHAIN_SERVICE, type KeychainExecFn, type KeychainExecResult } from '../keychain-cli.js'

export class SimulatedCrashError extends Error {
  constructor(readonly phase: 'before' | 'after', readonly opIndex: number) {
    super(`simulated crash ${phase} op ${opIndex}`)
    this.name = 'SimulatedCrashError'
  }
}

export type CallFault =
  | { kind: 'fail'; exitCode?: number }
  | { kind: 'exit45' }
  | { kind: 'false_44' }
  | { kind: 'timeout_no_effect' }
  | { kind: 'timeout_with_effect' }
  | { kind: 'late'; exitCode?: number }
  | { kind: 'crash_before' }
  | { kind: 'crash_after' }

export interface RecordedCall {
  index: number
  /** The command that security executes: parsed from standard input for `-i`. */
  args: string[]
  /** What another process can see in the process list. */
  argv: string[]
  timeoutMs: number
}

/** Split one `security -i` command line: whitespace separates arguments, single
 * and double quotes group them, and a backslash makes the next character literal. */
export function splitSecurityLine(line: string): string[] {
  const out: string[] = []
  let current: string | null = null
  let quote: string | null = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (ch === '\\') {
      current = (current ?? '') + (line[++i] ?? '')
    } else if (quote) {
      if (ch === quote) quote = null
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      current ??= ''
    } else if (/\s/.test(ch)) {
      if (current !== null) out.push(current)
      current = null
    } else {
      current = (current ?? '') + ch
    }
  }
  if (quote) throw new Error('FakeKeychain: unterminated quote on standard input')
  if (current !== null) out.push(current)
  return out
}

/** The single command of a `security -i` call. */
export function parseSecurityInput(input: string | undefined): string[] {
  if (!input?.endsWith('\n') || input.indexOf('\n') !== input.length - 1) {
    throw new Error('FakeKeychain: -i needs exactly one complete line on standard input')
  }
  if (Buffer.byteLength(input) >= 4096) throw new Error('FakeKeychain: line is longer than the security buffer')
  return splitSecurityLine(input)
}

/** The secret of an add command, from `-X <hex>`. */
export function secretFromArgs(args: string[]): string {
  const hex = args[args.indexOf('-X') + 1]
  if (!args.includes('-X') || hex === undefined || !/^([0-9a-f]{2})*$/.test(hex)) {
    throw new Error('FakeKeychain: add-generic-password needs -X with hexadecimal data')
  }
  return Buffer.from(hex, 'hex').toString('utf8')
}

export class FakeKeychain {
  readonly entries = new Map<string, string>()
  readonly readDenied = new Set<string>()
  readonly writeDenied = new Set<string>()
  readonly deleteDenied = new Set<string>()
  locked = false
  readonly calls: RecordedCall[] = []
  faultPlan: ((callIndex: number, args: string[]) => CallFault | null) | null = null
  private nextCallIndex = 0

  constructor(initial?: Record<string, string>) {
    if (initial) {
      for (const [k, v] of Object.entries(initial)) {
        this.entries.set(k, v)
      }
    }
  }

  clone(): FakeKeychain {
    const copy = new FakeKeychain()
    for (const [k, v] of this.entries) copy.entries.set(k, v)
    for (const k of this.readDenied) copy.readDenied.add(k)
    for (const k of this.writeDenied) copy.writeDenied.add(k)
    for (const k of this.deleteDenied) copy.deleteDenied.add(k)
    copy.locked = this.locked
    return copy
  }

  resetCalls(): void {
    this.calls.length = 0
    this.nextCallIndex = 0
  }

  exec: KeychainExecFn = (argv: string[], timeoutMs: number, input?: string): KeychainExecResult => {
    const index = this.nextCallIndex++
    const interactive = argv.length === 1 && argv[0] === '-i'
    const args = interactive ? parseSecurityInput(input) : [...argv]
    this.calls.push({ index, args, argv: [...argv], timeoutMs })
    if (!interactive && args[0] === 'add-generic-password') {
      throw new Error('FakeKeychain: a secret must never be a process argument')
    }

    const cmd = args[0] ?? ''
    const serviceIdx = args.indexOf('-s')
    const service = serviceIdx >= 0 ? args[serviceIdx + 1] : undefined
    if (service !== KEYCHAIN_SERVICE) {
      throw new Error(`FakeKeychain: unexpected service ${String(service)} in ${JSON.stringify(args)}`)
    }

    // K4 invariant lock-in: `-U` combined with `-T` MUST throw a test error.
    if (cmd === 'add-generic-password' && args.includes('-U') && args.includes('-T')) {
      throw new Error('K4 violation: add-generic-password must never combine -U with -T')
    }

    const fault = this.faultPlan ? this.faultPlan(index, args) : null
    if (fault?.kind === 'crash_before') {
      throw new SimulatedCrashError('before', index)
    }
    if (fault?.kind === 'fail') {
      return { stdout: '', stderr: 'injected failure', exitCode: fault.exitCode ?? 36 }
    }
    if (fault?.kind === 'exit45') {
      return { stdout: '', stderr: 'injected duplicate', exitCode: 45 }
    }
    if (fault?.kind === 'false_44') {
      return { stdout: '', stderr: 'injected false 44', exitCode: 44 }
    }
    if (fault?.kind === 'timeout_no_effect') {
      return { stdout: '', stderr: 'injected timeout', exitCode: null }
    }

    const result = this.applyReal(cmd, args)

    if (fault?.kind === 'crash_after') {
      throw new SimulatedCrashError('after', index)
    }
    if (fault?.kind === 'timeout_with_effect') {
      return { stdout: '', stderr: 'injected timeout after effect', exitCode: null }
    }
    if (fault?.kind === 'late') {
      return { stdout: '', stderr: 'injected late error', exitCode: fault.exitCode ?? 1 }
    }
    // Interactive mode can exit 0 after a failed command; only stderr tells.
    if (interactive && result.exitCode !== null) return { ...result, exitCode: 0 }
    return result
  }

  private applyReal(cmd: string, args: string[]): KeychainExecResult {
    const acctIdx = args.indexOf('-a')
    const account = acctIdx >= 0 ? args[acctIdx + 1] : undefined

    if (cmd === 'find-generic-password') {
      const wantsSecret = args.includes('-w')
      if (account === undefined) {
        // K8: find without -a matches first entry of the service.
        const firstKey = this.entries.keys().next().value
        if (firstKey === undefined) return { stdout: '', stderr: 'not found', exitCode: 44 }
        if (this.locked && wantsSecret) return { stdout: '', stderr: 'locked timeout', exitCode: null }
        if (wantsSecret && this.readDenied.has(firstKey)) return { stdout: '', stderr: 'denied', exitCode: 51 }
        return { stdout: wantsSecret ? this.entries.get(firstKey)! : 'keychain-item', stderr: '', exitCode: 0 }
      }
      if (!this.entries.has(account)) {
        return { stdout: '', stderr: 'not found', exitCode: 44 }
      }
      if (this.locked) {
        // CONVERGED-SPEC point 4: read from a locked keychain waits until timeout -> unknown (null).
        return { stdout: '', stderr: 'locked timeout', exitCode: null }
      }
      if (this.readDenied.has(account)) {
        return { stdout: '', stderr: 'denied', exitCode: 51 }
      }
      return { stdout: wantsSecret ? this.entries.get(account)! : 'keychain-item', stderr: '', exitCode: 0 }
    }

    if (cmd === 'add-generic-password') {
      if (!account) throw new Error('FakeKeychain: add-generic-password missing -a')
      const token = secretFromArgs(args)
      const update = args.includes('-U')
      if (this.locked) {
        return { stdout: '', stderr: 'interaction not allowed', exitCode: 36 }
      }
      if (this.writeDenied.has(account)) {
        return { stdout: '', stderr: 'write denied', exitCode: 51 }
      }
      if (!update && this.entries.has(account)) {
        // K1: add without -U on existing entry returns exit 45.
        return { stdout: '', stderr: 'duplicate item', exitCode: 45 }
      }
      this.entries.set(account, token)
      return { stdout: '', stderr: '', exitCode: 0 }
    }

    if (cmd === 'delete-generic-password') {
      if (account === undefined) {
        // K8: delete without -a removes first entry of the service.
        const firstKey = this.entries.keys().next().value
        if (firstKey === undefined) return { stdout: '', stderr: 'not found', exitCode: 44 }
        if (this.deleteDenied.has(firstKey)) return { stdout: '', stderr: 'delete denied', exitCode: 51 }
        this.entries.delete(firstKey)
        return { stdout: '', stderr: '', exitCode: 0 }
      }
      if (!this.entries.has(account)) {
        return { stdout: '', stderr: 'not found', exitCode: 44 }
      }
      if (this.deleteDenied.has(account)) {
        return { stdout: '', stderr: 'delete denied', exitCode: 51 }
      }
      this.entries.delete(account)
      return { stdout: '', stderr: '', exitCode: 0 }
    }

    throw new Error(`FakeKeychain: unsupported security command ${cmd}`)
  }
}
