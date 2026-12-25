import { expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setLifecycleLogFilePath } from '../lifecycle-log.js'
import { getLockPath } from '../profile.js'
import { runSupervisor } from './run.js'

const identity = { pid: 20, startedAt: 900, nonce: '69b1cb9a-666e-4da2-83d8-0b65465653f6' }

test('marker stops child and prevents restart after nonzero exit', async () => {
  const dir = mkdtempSync(path.join(process.cwd(), 'supervisor-test-'))
  try {
    let callback!: (code: number | null, signal: NodeJS.Signals | null) => void
    let jobs: Array<() => void> = []
    let spawned = 0
    const shutdowns: unknown[] = []
    const clock = { now: () => 1000, setTimeout: (f: () => void, _ms: number) => { jobs.push(f); return f }, clearTimeout: (f: () => void) => { jobs = jobs.filter(j => j !== f) } }
    const statePath = path.join(dir, 'supervisor.json')
    const stopPath = path.join(dir, 'supervisor.stop')
    const runner = runSupervisor({
      identity, statePath, stopPath, authFailedPath: path.join(dir, 'auth'), clock,
      spawnChild: () => {
        spawned++
        if (spawned === 1) {
          expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual({
            ...identity, childPid: null, desired: 'running', lastDecision: null,
          })
        }
        return { pid: 42, onExit: f => { callback = f } }
      },
      shutdownChild: async (...args) => {
        expect(JSON.parse(readFileSync(statePath, 'utf8')).desired).toBe('stopping')
        shutdowns.push(args)
      },
    })
    expect(JSON.parse(readFileSync(statePath, 'utf8')).childPid).toBe(42)
    writeFileSync(stopPath, identity.nonce + '\npurge=1\n')
    jobs.shift()!()
    await Promise.resolve()
    expect(shutdowns).toEqual([[42, true]])
    callback(1, null)
    await runner.done
    expect(spawned).toBe(1)
    const state = JSON.parse(readFileSync(statePath, 'utf8'))
    expect(state.desired).toBe('stopping')
    expect(state.lastDecision.kind).toBe('stop')
    expect(existsSync(stopPath)).toBe(false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('restarts with backoff, caps crash loops and records the final decision', async () => {
  const dir = mkdtempSync(path.join(process.cwd(), 'supervisor-test-'))
  try {
    let now = 1000, exit!: (code: number | null, signal: NodeJS.Signals | null) => void, spawned = 0
    let tasks: Array<{ at: number; f: () => void }> = []
    const clock = { now: () => now, setTimeout: (f: () => void, ms: number) => { const task = { at: now + ms, f }; tasks.push(task); return task }, clearTimeout: (task: unknown) => { tasks = tasks.filter(t => t !== task) } }
    const advance = (ms: number) => { const end = now + ms; while (true) { tasks.sort((a, b) => a.at - b.at); if (!tasks[0] || tasks[0].at > end) break; const task = tasks.shift()!; now = task.at; task.f() } now = end }
    const statePath = path.join(dir, 'supervisor.json')
    const runner = runSupervisor({ identity, statePath, stopPath: path.join(dir, 'stop'), authFailedPath: path.join(dir, 'auth'), clock, spawnChild: () => ({ pid: ++spawned, onExit: f => { exit = f } }) })
    for (let n = 0; n < 5; n++) {
      exit(1, null)
      advance(1000 * 2 ** n - 1)
      expect(spawned).toBe(n + 1)
      advance(1)
      expect(spawned).toBe(n + 2)
    }
    exit(1, null)
    await runner.done
    expect(JSON.parse(readFileSync(statePath, 'utf8')).lastDecision).toEqual({ kind: 'give_up', reason: 'crash_loop' })
    expect(tasks).toHaveLength(0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a config/token-store exit stops once with config_error and is not respawned', async () => {
  const dir = mkdtempSync(path.join(process.cwd(), 'supervisor-test-'))
  try {
    let exit!: (code: number | null, signal: NodeJS.Signals | null) => void, spawned = 0
    const clock = { now: () => 1000, setTimeout: (f: () => void) => f, clearTimeout: () => {} }
    const statePath = path.join(dir, 'supervisor.json')
    const runner = runSupervisor({ identity, statePath, stopPath: path.join(dir, 'stop'), authFailedPath: path.join(dir, 'auth'), clock, spawnChild: () => ({ pid: ++spawned, onExit: f => { exit = f } }) })
    exit(78, null)
    await runner.done
    expect(spawned).toBe(1)
    expect(JSON.parse(readFileSync(statePath, 'utf8')).lastDecision).toEqual({ kind: 'stop', reason: 'config_error' })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('stop marker during backoff terminates without spawning or sending shutdown', async () => {
  const dir = mkdtempSync(path.join(process.cwd(), 'supervisor-test-'))
  try {
    let exit!: (code: number | null, signal: NodeJS.Signals | null) => void, spawned = 0, shutdowns = 0
    let job: (() => void) | undefined
    const clock = { now: () => 1000, setTimeout: (f: () => void, _ms: number) => { job = f; return f }, clearTimeout: (_f: unknown) => { job = undefined } }
    const runner = runSupervisor({ identity, statePath: path.join(dir, 'state'), stopPath: path.join(dir, 'stop'), authFailedPath: path.join(dir, 'auth'), clock, spawnChild: () => ({ pid: ++spawned, onExit: f => { exit = f } }), shutdownChild: async () => { shutdowns++ } })
    writeFileSync(path.join(dir, 'stop'), '5be1540c-a073-4ebc-8073-b7407279c4d9')
    job!()
    expect(shutdowns).toBe(0)
    expect(JSON.parse(readFileSync(path.join(dir, 'state'), 'utf8')).desired).toBe('running')
    exit(1, null)
    writeFileSync(path.join(dir, 'stop'), identity.nonce)
    job!()
    await runner.done
    expect(spawned).toBe(1)
    expect(shutdowns).toBe(0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('shutdown retries log the first failure and each cause change without the token', async () => {
  const dir = mkdtempSync(path.join(process.cwd(), 'supervisor-test-'))
  const previousHome = process.env.HOME
  const logPath = path.join(dir, 'lifecycle.log')
  const stopPath = path.join(dir, 'stop')
  const token = 'secret-test-shutdown-token'
  let status = 503
  let nextPoll: (() => void) | undefined
  let exit!: (code: number | null, signal: NodeJS.Signals | null) => void
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(async () => {
    if (status === 0) throw new Error(`transport failed with request token ${token}`)
    return new Response(null, { status })
  })
  process.env.HOME = dir
  setLifecycleLogFilePath(logPath)
  try {
    const runner = runSupervisor({
      identity,
      statePath: path.join(dir, 'state'),
      stopPath,
      authFailedPath: path.join(dir, 'auth'),
      clock: {
        now: () => 1000,
        setTimeout: callback => { nextPoll = callback; return callback },
        clearTimeout: () => { nextPoll = undefined },
      },
      spawnChild: () => ({ pid: 42, onExit: callback => { exit = callback } }),
    })
    const pollTwice = async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        nextPoll!()
        await new Promise<void>(resolve => setImmediate(resolve))
      }
    }
    writeFileSync(stopPath, identity.nonce)
    await pollTwice()

    const lockPath = getLockPath()
    mkdirSync(path.dirname(lockPath), { recursive: true })
    writeFileSync(lockPath, '{')
    await pollTwice()
    writeFileSync(lockPath, JSON.stringify({ pid: 42 }))
    await pollTwice()
    writeFileSync(lockPath, JSON.stringify({ pid: 42, shutdownToken: token }))
    await pollTwice()
    status = 0
    await pollTwice()
    status = 503
    await pollTwice()

    exit(0, null)
    await runner.done
    const log = readFileSync(logPath, 'utf8')
    expect(log).not.toContain(token)
    const events = log.trim().split('\n').map(line => JSON.parse(line))
    expect(events.map(({ event, childPid, cause }) => ({ event, childPid, cause }))).toEqual(
      ['lock_missing', 'lock_invalid', 'token_unavailable', 'rpc_http_503', 'rpc_unreachable', 'rpc_http_503']
        .map(cause => ({ event: 'lifecycle.supervisor.shutdown_failed', childPid: 42, cause })),
    )
    expect(fetchMock).toHaveBeenCalledTimes(6)
  } finally {
    fetchMock.mockRestore()
    setLifecycleLogFilePath('')
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the last exit is persisted additively so the desktop can tell a transient give-up from a crash loop', async () => {
  const dir = mkdtempSync(path.join(process.cwd(), 'supervisor-test-'))
  try {
    let now = 1000, exit!: (code: number | null, signal: NodeJS.Signals | null) => void, spawned = 0
    let tasks: Array<{ at: number; f: () => void }> = []
    const clock = { now: () => now, setTimeout: (f: () => void, ms: number) => { const task = { at: now + ms, f }; tasks.push(task); return task }, clearTimeout: (task: unknown) => { tasks = tasks.filter(t => t !== task) } }
    const advance = (ms: number) => { const end = now + ms; while (true) { tasks.sort((a, b) => a.at - b.at); if (!tasks[0] || tasks[0].at > end) break; const task = tasks.shift()!; now = task.at; task.f() } now = end }
    const statePath = path.join(dir, 'supervisor.json')
    const runner = runSupervisor({ identity, statePath, stopPath: path.join(dir, 'stop'), authFailedPath: path.join(dir, 'auth'), clock, spawnChild: () => ({ pid: ++spawned, onExit: f => { exit = f } }) })
    expect(JSON.parse(readFileSync(statePath, 'utf8')).lastExit).toBeUndefined()
    for (let n = 0; n < 5; n++) { exit(75, null); advance(1000 * 2 ** n) }
    exit(75, null)
    await runner.done
    const state = JSON.parse(readFileSync(statePath, 'utf8'))
    expect(state.lastDecision).toEqual({ kind: 'give_up', reason: 'transient_exhausted' })
    expect(state.lastExit).toEqual({ code: 75, signal: null })
    expect(state.exitCodes).toEqual([75, 75, 75, 75, 75, 75])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a crash loop that ends on a transient exit is a crash_loop, a pure transient loop stays transient_exhausted', async () => {
  for (const [codes, reason] of [[[1, 1, 1, 1, 1, 75], 'crash_loop'], [[75, 75, 1, 75, 75, 75], 'crash_loop'], [[75, 75, 75, 75, 75, 1], 'crash_loop']] as const) {
    const dir = mkdtempSync(path.join(process.cwd(), 'supervisor-test-'))
    try {
      let now = 1000, exit!: (code: number | null, signal: NodeJS.Signals | null) => void, spawned = 0
      let tasks: Array<{ at: number; f: () => void }> = []
      const clock = { now: () => now, setTimeout: (f: () => void, ms: number) => { const task = { at: now + ms, f }; tasks.push(task); return task }, clearTimeout: (task: unknown) => { tasks = tasks.filter(t => t !== task) } }
      const advance = (ms: number) => { const end = now + ms; while (true) { tasks.sort((a, b) => a.at - b.at); if (!tasks[0] || tasks[0].at > end) break; const task = tasks.shift()!; now = task.at; task.f() } now = end }
      const statePath = path.join(dir, 'supervisor.json')
      const runner = runSupervisor({ identity, statePath, stopPath: path.join(dir, 'stop'), authFailedPath: path.join(dir, 'auth'), clock, spawnChild: () => ({ pid: ++spawned, onExit: f => { exit = f } }) })
      for (let n = 0; n < 5; n++) { exit(codes[n], null); advance(1000 * 2 ** n) }
      exit(codes[5], null)
      await runner.done
      expect(JSON.parse(readFileSync(statePath, 'utf8')).lastDecision).toEqual({ kind: 'give_up', reason })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
})

// Window edge: the give-up count and the "every exit was 75" test come from the SAME record, so they prune together.
test('an exit pruned out of the crash window leaves neither the count nor the transient test', async () => {
  const rig = () => {
    const dir = mkdtempSync(path.join(process.cwd(), 'supervisor-test-'))
    let now = 1000, exit!: (code: number | null, signal: NodeJS.Signals | null) => void, spawned = 0
    let tasks: Array<{ at: number; f: () => void }> = []
    const clock = { now: () => now, setTimeout: (f: () => void, ms: number) => { const task = { at: now + ms, f }; tasks.push(task); return task }, clearTimeout: (task: unknown) => { tasks = tasks.filter(t => t !== task) } }
    const advance = (ms: number) => { const end = now + ms; while (true) { tasks.sort((a, b) => a.at - b.at); if (!tasks[0] || tasks[0].at > end) break; const task = tasks.shift()!; now = task.at; task.f() } now = end }
    const statePath = path.join(dir, 'supervisor.json')
    const runner = runSupervisor({ identity, statePath, stopPath: path.join(dir, 'stop'), authFailedPath: path.join(dir, 'auth'), clock, spawnChild: () => ({ pid: ++spawned, onExit: f => { exit = f } }) })
    return { dir, runner, statePath, advance, exit: (c: number | null) => exit(c, null) }
  }
  // An old crash (code 1) ages out before five transient exits: the give-up is transient_exhausted, not crash_loop.
  const a = rig()
  try {
    a.exit(1); a.advance(11 * 60_000)
    for (let n = 0; n < 5; n++) { a.exit(75); a.advance(40_000) }
    a.exit(75)
    await a.runner.done
    expect(JSON.parse(readFileSync(a.statePath, 'utf8')).lastDecision).toEqual({ kind: 'give_up', reason: 'transient_exhausted' })
  } finally { rmSync(a.dir, { recursive: true, force: true }) }
  // Five old exits age out together with their restarts: the next exit is an ordinary restart, never a give-up.
  const b = rig()
  try {
    for (let n = 0; n < 5; n++) { b.exit(75); b.advance(40_000) }
    b.advance(11 * 60_000)
    b.exit(1)
    expect(JSON.parse(readFileSync(b.statePath, 'utf8')).lastDecision).toEqual({ kind: 'restart', delayMs: 1000 })
  } finally { rmSync(b.dir, { recursive: true, force: true }) }
})
