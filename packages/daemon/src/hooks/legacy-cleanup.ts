import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { getLockPath } from '../profile.js'
import { getTargetFile } from './install.js'
import { HOOK_TARGETS } from './targets.js'

/** A missing/stale sibling is safe; an unreadable or unprobeable lock is not. */
export function hasOtherLiveDaemonLock(): boolean {
  const own = getLockPath()
  let names: string[]
  try { names = readdirSync(path.dirname(own)) } catch (error: any) { return error.code !== 'ENOENT' }
  for (const name of names) {
    if (name !== 'daemon.lock' && !name.endsWith('.daemon.lock')) continue
    const file = path.join(path.dirname(own), name)
    if (file === own) continue
    try {
      const { pid } = JSON.parse(readFileSync(file, 'utf8'))
      if (!Number.isSafeInteger(pid) || pid <= 0) return true
      try { process.kill(pid, 0); return true } catch (error: any) { if (error.code !== 'ESRCH') return true }
    } catch (error: any) { if (error.code !== 'ENOENT') return true }
  }
  return false
}

/** Conservative on parse/read errors and foreign references as well as our blocks. */
export function sharedHelperIsReferenced(script: string): boolean {
  for (const target of HOOK_TARGETS) {
    try {
      if (readFileSync(getTargetFile(target), 'utf8').includes(path.basename(script))) return true
    } catch (error: any) { if (error.code !== 'ENOENT') return true }
  }
  return false
}
