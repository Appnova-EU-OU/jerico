import { existsSync, readFileSync, rmSync } from 'node:fs'
import { logLifecycle } from '../lifecycle-log.js'
import { getAuthFailedFlagPath, getHealthPort, getLockPath, getSupervisorStatePath, getSupervisorStopPath } from '../profile.js'
import { atomicWrite, readStopMarker, type SupervisorIdentity } from './state.js'
import { CRASH_WINDOW_MS, MAX_EXIT_CODES, decide, type Decision, type DesiredState } from './decision.js'

export interface SupervisorChild {
  pid: number
  onExit(callback: (code: number | null, signal: NodeJS.Signals | null) => void): void
}
export interface SupervisorClock {
  now(): number
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}
const realClock: SupervisorClock = {
  now: Date.now,
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
}
export interface SupervisorOptions {
  identity: SupervisorIdentity
  spawnChild(): SupervisorChild
  shutdownChild?: (pid: number, purge: boolean) => Promise<void>
  clock?: SupervisorClock
  statePath?: string
  stopPath?: string
  authFailedPath?: string
  pollMs?: number
}

type ShutdownFailureCause =
  | 'lock_missing' | 'lock_unreadable' | 'lock_invalid' | 'token_unavailable'
  | 'rpc_timeout' | 'rpc_unreachable' | `rpc_http_${number}`

class ShutdownFailure extends Error {
  constructor(readonly code: ShutdownFailureCause) {
    super(code)
  }
}

/** Send the existing shutdown-token RPC only when the lock identifies our child. */
async function shutdownChild(pid: number, purge: boolean): Promise<void> {
  let raw: string
  try {
    raw = readFileSync(getLockPath(), 'utf8')
  } catch (error) {
    throw new ShutdownFailure((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'lock_missing' : 'lock_unreadable')
  }
  let lock: { pid?: number; shutdownToken?: string } | null
  try {
    lock = JSON.parse(raw)
  } catch {
    throw new ShutdownFailure('lock_invalid')
  }
  if (lock?.pid !== pid || typeof lock.shutdownToken !== 'string' || !lock.shutdownToken) {
    throw new ShutdownFailure('token_unavailable')
  }
  const url = `http://127.0.0.1:${getHealthPort()}/shutdown?token=${encodeURIComponent(lock.shutdownToken)}${purge ? '&purge=1' : ''}`
  const signal = AbortSignal.timeout(5000)
  let response: Response
  try {
    response = await fetch(url, { method: 'POST', signal })
  } catch {
    throw new ShutdownFailure(signal.aborted ? 'rpc_timeout' : 'rpc_unreachable')
  }
  if (!response.ok) throw new ShutdownFailure(`rpc_http_${response.status}`)
}

export function runSupervisor(options: SupervisorOptions): { done: Promise<void> } {
  const { identity } = options
  const clock = options.clock ?? realClock
  const statePath = options.statePath ?? getSupervisorStatePath()
  const stopPath = options.stopPath ?? getSupervisorStopPath()
  const authPath = options.authFailedPath ?? getAuthFailedFlagPath()
  let desired: DesiredState = 'running'
  let lastDecision: Decision | null = null
  let lastExit: { code: number | null; signal: string | null } | undefined
  let child: SupervisorChild | null = null
  let timer: unknown
  let finished = false
  let shutdownRequested = false
  let lastShutdownFailure: ShutdownFailureCause | 'unexpected' | null = null
  let purge = false
  let exits: Array<{ t: number; code: number | null }> = []
  let resolveDone!: () => void, rejectDone!: (error: unknown) => void
  const done = new Promise<void>((resolve, reject) => { resolveDone = resolve; rejectDone = reject })
  const persist = () => {
    atomicWrite(statePath, JSON.stringify({ ...identity, childPid: child?.pid ?? null, desired, lastDecision, lastExit, exitCodes: exits.length ? exits.map(e => e.code) : undefined }) + '\n')
  }
  const finish = (error?: unknown) => {
    if (finished) return
    finished = true
    if (timer !== undefined) clock.clearTimeout(timer)
    try {
      if (desired === 'stopping' && !child && readStopMarker(stopPath, identity.nonce)) rmSync(stopPath, { force: true })
    } catch (err) {
      rejectDone(err)
      return
    }
    if (error !== undefined) rejectDone(error); else resolveDone()
  }
  const requestStop = () => {
    const marker = readStopMarker(stopPath, identity.nonce)
    if (desired === 'running') {
      if (!marker) return false
      desired = 'stopping'
      purge = marker.purge
      persist()
    }
    if (child && !shutdownRequested) {
      shutdownRequested = true
      const pid = child.pid
      // During child startup its shutdown token may not be published yet. Keep
      // stopping latched and retry the RPC until the child exits or the CLI fallback acts.
      Promise.resolve().then(() => (options.shutdownChild ?? shutdownChild)(pid, purge)).catch(error => {
        if (finished) return
        shutdownRequested = false
        const cause = error instanceof ShutdownFailure ? error.code : 'unexpected'
        if (cause !== lastShutdownFailure) {
          logLifecycle('lifecycle.supervisor.shutdown_failed', { childPid: pid, cause })
          lastShutdownFailure = cause
        }
      })
    }
    return true
  }
  const schedule = (callback: () => void, ms: number) => { timer = clock.setTimeout(() => { timer = undefined; try { callback() } catch (err) { finish(err) } }, ms) }
  const poll = () => {
    requestStop()
    schedule(poll, options.pollMs ?? 250)
  }
  const spawn = () => {
    if (requestStop()) { lastDecision = { kind: 'stop', reason: 'requested' }; persist(); finish(); return }
    child = options.spawnChild()
    persist()
    child.onExit((code, signal) => {
      try {
        if (finished) return
        child = null
        lastExit = { code, signal }
        requestStop()
        const now = clock.now()
        // One timestamped record feeds both the give-up count (earlier exits in the window) and the
        // "every exit was 75" test, so the two always prune together.
        const earlier = exits.filter(e => e.t <= now && e.t > now - CRASH_WINDOW_MS)
        exits = [...earlier, { t: now, code }].slice(-MAX_EXIT_CODES)
        const history = exits.slice(0, -1).map(e => e.t)
        lastDecision = decide({ code, signal, desired, authFailed: existsSync(authPath), history, exitCodes: exits.map(e => e.code), now })
        persist()
        if (timer !== undefined) clock.clearTimeout(timer)
        if (lastDecision.kind !== 'restart') { finish(); return }
        const deadline = now + lastDecision.delayMs
        const waitForRestart = () => {
          if (requestStop() || existsSync(authPath)) {
            lastDecision = { kind: 'stop', reason: desired === 'stopping' ? 'requested' : 'auth_failed' }
            persist(); finish(); return
          }
          const remaining = deadline - clock.now()
          if (remaining > 0) { schedule(waitForRestart, Math.min(remaining, options.pollMs ?? 250)); return }
          spawn()
          if (!finished) schedule(poll, options.pollMs ?? 250)
        }
        schedule(waitForRestart, Math.min(lastDecision.delayMs, options.pollMs ?? 250))
      } catch (err) { finish(err) }
    })
  }
  try {
    persist()
    spawn()
    if (!finished) schedule(poll, options.pollMs ?? 250)
  } catch (err) { finish(err) }
  return { done }
}
