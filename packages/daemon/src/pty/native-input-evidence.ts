import { lstatSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { getConfigPath } from '../profile.js'

/** The health surface is confined to an owned private harness root. Markers
 * alone, a profile name alone, or a repo/model setting never enable it. */
export function nativeInputEvidenceEnabled(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd(), config?: string): boolean {
  if (env.JERICO_ISOLATED_HARNESS !== '1' || env.JERICO_SDV1_DESCENDANT_PROOF !== '1'
    || env.JERICO_HARNESS_FILE_TOKEN_STORE !== '1' || !/^sdv1-\d+-\d+$/.test(env.BRIDGE_PROFILE ?? '')) return false
  try {
    const root = realpathSync(cwd)
    if (!/^jerico-sdv1-isolated-[A-Za-z0-9]+$/.test(path.basename(root))) return false
    const uid = process.getuid?.()
    if (uid === undefined) return false
    const rootStat = lstatSync(root)
    if (!rootStat.isDirectory() || rootStat.uid !== uid || (rootStat.mode & 0o077) !== 0) return false
    const home = path.join(root, 'home'); const temp = path.join(root, 'tmp')
    const profileDir = path.join(home, '.jerico', 'profiles', env.BRIDGE_PROFILE!)
    const expectedConfig = path.join(profileDir, 'settings.json')
    if (!env.HOME || !env.TMPDIR || !env.SDV1_ACK_EVIDENCE_PATH
      || realpathSync(env.HOME) !== home || realpathSync(env.TMPDIR) !== temp
      || realpathSync(config ?? getConfigPath()) !== expectedConfig
      || path.basename(env.SDV1_ACK_EVIDENCE_PATH) !== 'receipt-ack.json'
      || realpathSync(path.dirname(env.SDV1_ACK_EVIDENCE_PATH)) !== root) return false
    for (const dir of [home, temp, path.join(home, '.jerico'), path.join(home, '.jerico', 'profiles'), profileDir]) {
      const stat = lstatSync(dir)
      if (!stat.isDirectory() || stat.uid !== uid || realpathSync(dir) !== dir) return false
    }
    const file = lstatSync(expectedConfig)
    return file.isFile() && file.uid === uid && (file.mode & 0o077) === 0 && realpathSync(expectedConfig) === expectedConfig
  } catch { return false }
}

export interface NativeInputCounters {
  attemptedCalls: number
  attemptedBytes: number
  successfulCalls: number
  successfulBytes: number
  failures: number
  available: boolean
}

export function newNativeInputCounters(): NativeInputCounters {
  return { attemptedCalls: 0, attemptedBytes: 0, successfulCalls: 0, successfulBytes: 0, failures: 0, available: true }
}

export function addNativeInputCounter(c: NativeInputCounters, key: Exclude<keyof NativeInputCounters, 'available'>, value: number): void {
  const next = c[key] + value
  if (!Number.isSafeInteger(next)) { c.available = false; return }
  c[key] = next
}
