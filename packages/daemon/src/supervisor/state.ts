import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Decision, DesiredState } from './decision.js'

export interface SupervisorIdentity {
  pid: number
  startedAt: number
  nonce: string
}

export interface SupervisorState extends SupervisorIdentity {
  childPid: number | null
  desired: DesiredState
  lastDecision: Decision | null
  /** The last child exit, written only once one has happened. Additive: older readers ignore it. */
  lastExit?: { code: number | null; signal: string | null }
  /** Exit codes inside the crash window (bounded, oldest first). Additive: older readers ignore it. */
  exitCodes?: (number | null)[]
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function readSupervisorState(file: string): SupervisorState | null {
  try {
    const state = JSON.parse(readFileSync(file, 'utf8')) as SupervisorState
    if (!state || !Number.isSafeInteger(state.pid) || state.pid <= 0 ||
        !Number.isSafeInteger(state.startedAt) || state.startedAt <= 0 ||
        typeof state.nonce !== 'string' || !UUID.test(state.nonce) ||
        (state.desired !== 'running' && state.desired !== 'stopping')) return null
    // A truncated or hand-edited file must not hand callers an undefined/non-object decision.
    const decision = (state as { lastDecision?: unknown }).lastDecision
    if (decision === null || typeof decision !== 'object' || typeof (decision as { kind?: unknown }).kind !== 'string') state.lastDecision = null
    return state
  } catch (err) {
    if (err instanceof SyntaxError || (err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

export function atomicWrite(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, content, { mode: 0o600, flag: 'wx' })
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}

export function readStopMarker(file: string, nonce: string): { purge: boolean } | null {
  try {
    const [requested, option] = readFileSync(file, 'utf8').trim().split(/\r?\n/)
    return requested === nonce ? { purge: option === 'purge=1' } : null
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/**
 * The state a stopped supervisor leaves behind when no live supervisor could receive the stop marker: the
 * identity of the dead one is kept, the intent is `stopping` with a requested-stop verdict and no child.
 */
export function writeStopTombstone(file: string, previous: SupervisorState): void {
  const tombstone: SupervisorState = { ...previous, childPid: null, desired: 'stopping', lastDecision: { kind: 'stop', reason: 'requested' } }
  atomicWrite(file, JSON.stringify(tombstone) + '\n')
}
