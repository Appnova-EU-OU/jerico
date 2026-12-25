import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

interface GateClock {
  isAlive(pid: number): boolean
  creationTime(pid: number, timeoutMs?: number): number | null
  now(): number
  sleep(ms: number): void
}

const OWNER = /^(\d+)-(\d+)-[A-Za-z0-9]+$/

function readEntries(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
}

function removeEmptyGate(dir: string): void {
  try {
    rmdirSync(dir)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') throw err
  }
}

export function withSupervisorGate<T>(
  dir: string,
  clock: GateClock,
  run: (owner: string) => T,
): T | undefined {
  // A launcher lock's age only detects reuse. The supervisor identity itself
  // is recorded using the exact CIM creation time.
  const claimedAt = clock.now()
  mkdirSync(path.dirname(dir), { recursive: true })
  const candidate = mkdtempSync(dir + '.')
  const owner = `${process.pid}-${claimedAt}-${path.basename(candidate).split('.').at(-1)}`
  try {
    writeFileSync(path.join(candidate, owner), '')
    const deadline = clock.now() + 15_000
    let probedOwner: string | undefined
    do {
      try {
        // Publish a nonempty directory, so contenders cannot replace an owned gate.
        renameSync(candidate, dir)
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'EPERM' && code !== 'EACCES') throw err
        const entries = readEntries(dir)
        if (entries?.length === 1) {
          const entry = entries[0]!
          const match = OWNER.exec(entry)
          if (match) {
            const pid = Number(match[1])
            let actual: number | null = null
            if (entry !== probedOwner && clock.isAlive(pid)) {
              actual = clock.creationTime(pid, Math.min(8000, Math.max(1, deadline - clock.now())))
              probedOwner = entry
            }
            if (!clock.isAlive(pid) || (actual !== null && actual > Number(match[2]))) {
              rmSync(path.join(dir, entry), { force: true })
            }
          }
        }
        // A stale remover can only remove its observed owner. This rmdir can
        // never delete a newer owner, even when cleanup and acquisition race.
        removeEmptyGate(dir)
        const remaining = deadline - clock.now()
        if (remaining <= 0) return undefined
        clock.sleep(Math.min(200, remaining))
        continue
      }
      try {
        return run(owner)
      } finally {
        releaseGate(dir, owner)
      }
    } while (clock.now() < deadline)
    return undefined
  } finally {
    rmSync(candidate, { recursive: true, force: true })
  }
}

function releaseGate(dir: string, owner: string): void {
  rmSync(path.join(dir, owner), { force: true })
  removeEmptyGate(dir)
}

/** Transfer the launcher's reservation before publishing the supervisor's state.
 * A child delayed past launcher exit cannot replace a newer CLI's reservation. */
export function claimSupervisorGate(dir: string, launcher: string | undefined): () => void {
  const match = launcher && OWNER.exec(launcher)
  if (!match) throw new Error('Windows supervisor launch reservation missing')
  const owner = `${process.pid}-${Date.now()}-${launcher.split('-').at(-1)}`
  renameSync(path.join(dir, launcher), path.join(dir, owner))
  return () => releaseGate(dir, owner)
}
