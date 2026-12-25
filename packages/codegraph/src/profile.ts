import { checkProfileAdmission } from './profile-admission.js'
import { homedir } from 'node:os'
import path from 'node:path'

export function currentHome(): string { return process.platform === 'win32' ? homedir() : (process.env.HOME || homedir()) }

const SAFE_PROFILE_RE = /^[a-zA-Z0-9-]+$/

export function activeProfile(): string | undefined {
  const p = process.env['BRIDGE_PROFILE'] || undefined
  if (p !== undefined && !SAFE_PROFILE_RE.test(p)) {
    console.error(`[codegraph] profile.invalid — BRIDGE_PROFILE "${p}" contains unsafe characters (allowed: a-z A-Z 0-9 -)`)
    process.exit(1)
  }
  try { return checkProfileAdmission(p, currentHome()) }
  catch (err) { console.error(err instanceof Error ? err.message : String(err)); process.exit(1) }
}


export function getCodegraphDir(): string {
  const p = activeProfile()
  if (!p) return path.join(path.join(currentHome(), '.jerico'), 'codegraph')
  return path.join(path.join(currentHome(), '.jerico'), 'profiles', p, 'codegraph')
}

export function getCodegraphLockPath(): string {
  const p = activeProfile()
  const filename = p ? `${p}.codegraph.lock` : 'codegraph.lock'
  return path.join(path.join(currentHome(), '.bridge'), filename)
}
