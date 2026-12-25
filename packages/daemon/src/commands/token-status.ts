import fs from 'node:fs'
import type { Command } from 'commander'
import {
  describeSidecar,
  inspectSidecarLock,
  readSidecar,
  powerShellDpapiProvider,
  type DpapiProvider,
  type SidecarLockInspection,
  type WindowsTokenProfile,
} from '@jerico/shared/windows-token'
import { getActiveProfile, getConfigPath, getLegacyConfigPath } from '../profile.js'
import { EXIT_CONFIG_ERROR, EXIT_TEMPORARY_FAILURE } from '../supervisor/decision.js'

/**
 * `bridge-agent token status` (Windows): a READ-ONLY diagnostic for the token store.
 *
 * It is built on describeSidecar/inspectSidecarLock plus a plaintext presence check and never calls
 * getToken(), which migrates plaintext into the sidecar and strips settings files. By default it runs
 * no PowerShell; `--verify` performs exactly one real decrypt and discards the token. It never prints
 * the token, the ciphertext or the envelope.
 */
export const EXIT_TOKEN_MISSING = 2
const MAX_SETTINGS_BYTES = 1024 * 1024

export interface TokenStatusReport {
  schema: 1
  profile: string | null
  store: 'dpapi' | 'plaintext' | 'none'
  status: 'found' | 'missing' | 'corrupt' | 'unavailable' | 'io_error' | 'profileMismatch'
  sidecarPath: string
  lock: { state: SidecarLockInspection['state']; ageMs: number | null }
  plaintextPresent: boolean
  decrypt: 'not_checked' | 'ok' | 'unavailable'
  note?: string
}

export interface TokenStatusDeps {
  profile: WindowsTokenProfile
  /** The unnamed profile also honours the legacy ~/.bridge/config.json; null elsewhere. */
  legacyConfigPath: string | null
  verify: boolean
  provider?: DpapiProvider
  now?: number
}

/** Presence only: the value is tested and immediately dropped, never retained or returned. */
function hasPlaintextToken(file: string): boolean | 'unreadable' {
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SETTINGS_BYTES) return 'unreadable'
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const token = (value as Record<string, unknown>)['token']
    return typeof token === 'string' && token.length > 0
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? false : 'unreadable'
  }
}

export function collectTokenStatus(deps: TokenStatusDeps): TokenStatusReport {
  const { profile } = deps
  const sidecar = describeSidecar(profile)
  const lock = inspectSidecarLock(profile, deps.now)
  const files = [profile.configPath, ...(profile.name === null && deps.legacyConfigPath ? [deps.legacyConfigPath] : [])]
  let plaintextPresent = false
  let unreadable = false
  for (const file of files) {
    const found = hasPlaintextToken(file)
    if (found === 'unreadable') unreadable = true
    else if (found) plaintextPresent = true
  }

  const report: TokenStatusReport = {
    schema: 1,
    profile: profile.name,
    store: 'none',
    status: 'missing',
    sidecarPath: sidecar.path,
    lock: { state: lock.state, ageMs: lock.ageMs },
    plaintextPresent,
    decrypt: 'not_checked',
  }

  if (sidecar.status === 'found') {
    report.store = 'dpapi'
    report.status = 'found'
    if (deps.verify) {
      const read = readSidecar(profile, deps.provider ?? powerShellDpapiProvider)
      if (read.status === 'found') report.decrypt = 'ok'
      else if (read.status === 'unavailable') { report.status = 'unavailable'; report.decrypt = 'unavailable' }
      else report.status = read.status
    }
  } else if (sidecar.status === 'missing') {
    if (plaintextPresent) {
      report.store = 'plaintext'
      report.status = 'found'
      report.note = 'legacy plaintext token; it migrates to the Windows token store on the next daemon start'
    } else if (unreadable) {
      report.note = 'settings file unreadable'
    }
  } else if (sidecar.status === 'corrupt') {
    report.status = sidecar.profileMismatch ? 'profileMismatch' : 'corrupt'
  } else {
    report.status = 'io_error'
  }
  return report
}

/** 0 usable, 2 missing, 75 transient, 78 persistent, in that severity order (persistent wins). */
export function tokenStatusExitCode(report: TokenStatusReport): number {
  if (report.status === 'corrupt' || report.status === 'profileMismatch' || report.lock.state === 'invalid') return EXIT_CONFIG_ERROR
  if (report.status === 'io_error' || report.status === 'unavailable' || report.lock.state === 'fresh' || report.lock.state === 'unknown') return EXIT_TEMPORARY_FAILURE
  if (report.status === 'missing') return EXIT_TOKEN_MISSING
  return 0
}

function render(report: TokenStatusReport, code: number): string {
  const lines = [
    `profile:    ${report.profile ?? '(default)'}`,
    `store:      ${report.store}`,
    `status:     ${report.status}`,
    `sidecar:    ${report.sidecarPath}`,
    `lock:       ${report.lock.state}${report.lock.ageMs === null ? '' : ` (${Math.round(report.lock.ageMs / 1000)}s old)`}`,
    `plaintext:  ${report.plaintextPresent ? 'present' : 'absent'}`,
    `decrypt:    ${report.decrypt === 'not_checked' ? 'not checked (use --verify)' : report.decrypt}`,
  ]
  if (report.note) lines.push(`note:       ${report.note}`)
  // Mirror the tray's repair command: a named profile must be addressed explicitly or the hint repairs the wrong store.
  const auth = report.profile === null ? 'bridge-agent auth' : `bridge-agent --profile ${report.profile} auth`
  if (code === 2) lines.push(`hint:       no token is stored; run \`${auth}\``)
  else if (code === EXIT_TEMPORARY_FAILURE) lines.push('hint:       transient (storage busy or unavailable); retry shortly')
  else if (code === EXIT_CONFIG_ERROR) lines.push(`hint:       persistent; the token store needs repair (run \`${auth}\` to rewrite it)`)
  return `${lines.join('\n')}\n`
}

export interface TokenStatusIo {
  profile?: WindowsTokenProfile
  legacyConfigPath?: string | null
  out?: (text: string) => void
  setExitCode?: (code: number) => void
  provider?: DpapiProvider
}

export function runTokenStatus(opts: { json: boolean; verify: boolean }, io: TokenStatusIo = {}): void {
  const out = io.out ?? ((text: string) => { process.stdout.write(text) })
  const setExitCode = io.setExitCode ?? ((code: number) => { process.exitCode = code })
  try {
    const name = getActiveProfile()
    const profile = io.profile ?? { name, configPath: getConfigPath(name) }
    const legacyConfigPath = io.legacyConfigPath !== undefined ? io.legacyConfigPath : (name === null ? getLegacyConfigPath() : null)
    const report = collectTokenStatus({ profile, legacyConfigPath, verify: opts.verify, provider: io.provider })
    const code = tokenStatusExitCode(report)
    out(opts.json ? `${JSON.stringify(report)}\n` : render(report, code))
    setExitCode(code)
  } catch {
    // Never echo the error: it could carry a path or, in principle, store details.
    try { process.stderr.write('[bridge] token status failed unexpectedly\n') } catch { /* nothing left to do */ }
    setExitCode(1)
  }
}

/** Windows-only: called from the win32 block in index.ts so other platforms keep an identical command table. */
export function registerTokenStatusCommand(program: Command): void {
  const token = program.command('token').description('Inspect the stored daemon token (read-only)')
  token
    .command('status')
    .description('Report where the token is stored and whether it is usable, without printing it. Exits 0 usable, 2 missing, 75 transient, 78 persistent.')
    .option('--json', 'Print one JSON object')
    .option('--verify', 'Also perform one real Windows DPAPI decrypt (spawns PowerShell)')
    .action((opts: { json?: boolean; verify?: boolean }) => {
      runTokenStatus({ json: opts.json === true, verify: opts.verify === true })
    })
}
