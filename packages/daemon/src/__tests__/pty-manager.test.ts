import { parse as parseToml } from 'smol-toml'
import { describe, test, expect, jest, spyOn, mock, beforeAll, beforeEach, afterEach, afterAll } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getLogPaths, getOpenCodeConfigDir, getSpawnManifestPath } from '../profile'
import { AGENT_SPECS } from '../pty/agents'

let testHome: string
let originalHome: string | undefined

beforeAll(() => {
  testHome = mkdtempSync(path.join(os.tmpdir(), 'pty-manager-home-'))
  originalHome = process.env['HOME']
  process.env['HOME'] = testHome
  expect(getSpawnManifestPath().startsWith(testHome)).toBe(true)
  expect(getLogPaths().lifecycle.startsWith(testHome)).toBe(true)
})

afterAll(() => {
  if (originalHome === undefined) delete process.env['HOME']
  else process.env['HOME'] = originalHome
  rmSync(testHome, { recursive: true, force: true })
})

const killCalls: Array<{ pid: number; signal?: string }> = []
const spawned: FakePty[] = []
/** win32 tests: the pid node-pty reports at spawn, before ConPTY connects. */
let spawnPidOverride: number | null = null
const spawnOptsList: Array<{ binary: string; args: string[]; opts: Record<string, unknown> }> = []

class FakePty extends EventEmitter {
  pid: number
  writes: string[] = []
  resizes: Array<{ cols: number; rows: number }> = []

  constructor(pid: number) {
    super()
    this.pid = pid
  }

  write(data: string): void {
    this.writes.push(data)
  }

  resize(cols: number, rows: number): void {
    this.resizes.push({ cols, rows })
  }

  destroyed = 0

  kill(): void {
    this.emit('exit', { exitCode: null, signal: 'SIGTERM' })
  }

  /** node-pty's UnixTerminal exposes this at runtime; it is what frees the master fd. */
  destroy(): void {
    this.destroyed++
  }

  onData(handler: (data: string) => void): void {
    this.on('data', handler)
  }

  onExit(handler: (event: { exitCode: number | null; signal: number | string | null }) => void): void {
    this.on('exit', handler)
  }
}

// #505/#552: require() bypasses Bun's mock.module registry and always
// returns the real module, even after mocking is active — the only safe
// snapshot source both for filling in a partial mock and for undoing it
// later. A bare mock like the one below (only `spawn`) would otherwise
// permanently shadow every other node-pty export for any test file that
// runs later in the same `bun test` process.
const realNodePty = { ...require('node-pty') }

mock.module('node-pty', () => ({
  ...realNodePty,
  spawn: mock((binary: string, args: string[], opts: Record<string, unknown>) => {
    spawnOptsList.push({ binary, args, opts })
    const pty = new FakePty(spawnPidOverride ?? 1000 + spawned.length)
    spawned.push(pty)
    return pty
  }),
}))

afterAll(() => {
  mock.module('node-pty', () => ({ ...realNodePty }))
})

const realKill = process.kill
const killMock = mock((pid: number, signal?: string) => {
  killCalls.push({ pid, signal })
})

const { PtyManager, GRACEFUL_KILL_GRACE_MS } = await import('../pty/manager.js')

describe('PtyManager duplicate spawn recovery', () => {
  beforeEach(() => {
    spawned.length = 0
    spawnOptsList.length = 0
    killCalls.length = 0
    process.kill = killMock as unknown as typeof process.kill
  })

  afterEach(() => {
    process.kill = realKill
    killMock.mockClear()
  })

  test('Codex liveness waits for a successful submit, preserves spawn delivery on silence and clears on real untrust', () => {
    const manager = new PtyManager()
    const sent: any[] = []
    manager.setCurrentWs({ readyState: 1, send: (data: string) => sent.push(JSON.parse(data)) } as any)
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    jest.useFakeTimers()
    try {
      expect(manager.spawn('codex-idle', 'codex', '/bin/codex', [], 80, 24, () => {}, () => {}, undefined, '11111111-1111-4111-8111-111111111111' as any)).toBe(true)
      jest.advanceTimersByTime(16_000)
      expect(warn).not.toHaveBeenCalled()
      expect(sent).toEqual([])
      manager.write('codex-idle', Buffer.from('text only\nnext line').toString('base64'), 'user')
      jest.advanceTimersByTime(16_000)
      expect(warn).not.toHaveBeenCalled()
      const proc = spawned.at(-1)!
      const write = proc.write.bind(proc)
      proc.write = () => { throw new Error('write failed') }
      expect(() => manager.write('codex-idle', Buffer.from('\r').toString('base64'), 'user')).toThrow('write failed')
      jest.advanceTimersByTime(16_000)
      expect(warn).not.toHaveBeenCalled()
      proc.write = write
      expect(manager.write('codex-idle', Buffer.from('\r').toString('base64'), 'user')).toBe(true)
      jest.advanceTimersByTime(15_000)
      expect(warn).toHaveBeenCalledWith('[daemon] codex.hook.not_observed', expect.anything())
      expect(sent).toEqual([])
      proc.emit('data', "Hooks need review\n3. Continue without trusting (hooks won't run)")
      expect(sent.at(-1)).toMatchObject({ hookUnavailable: true, delivered: false, hookObserved: false })
    } finally {
      manager.kill('codex-idle')
      jest.useRealTimers()
      warn.mockRestore()
    }
  })

  test('Codex hooks are process-local, preserve developer instructions and inherit unique scoped identities', () => {
    const manager = new PtyManager()
    for (const id of ['codex-a', 'codex-b']) {
      expect(manager.spawn(id, 'codex', '/bin/codex', ['-c', 'developer_instructions="original"'], 80, 24, () => {}, () => {}, undefined, '11111111-1111-4111-8111-111111111111' as any)).toBe(true)
    }
    const envs = spawnOptsList.map(spawn => {
      expect(spawn.args).toContain('developer_instructions="original"')
      const override = spawn.args.find(arg => arg.startsWith('hooks.SessionStart='))!
      expect(override).toBeDefined()
      const hooks = (parseToml(override) as any).hooks.SessionStart
      expect(hooks[0].hooks[0]).toMatchObject({ type: 'command', timeout: 5, additionalContextLimit: 16384 })
      expect(hooks[0].hooks[0].command).toContain('jerico-rules-hook.sh')
      expect(spawn.args.join(' ')).not.toContain('--dangerously-bypass-hook-trust')
      return spawn.opts.env as Record<string, string>
    })
    expect(envs[0]!.BRIDGE_PANEL_ID).toBe('codex-a')
    expect(envs[1]!.BRIDGE_PANEL_ID).toBe('codex-b')
    expect(envs[0]!.BRIDGE_PANEL_INSTANCE_ID).toBeDefined()
    expect(envs[0]!.BRIDGE_PANEL_EVENT_TOKEN).toMatch(/^[0-9a-f]{64}$/)
    expect(envs[0]!.BRIDGE_PANEL_EVENT_TOKEN).not.toBe(envs[1]!.BRIDGE_PANEL_EVENT_TOKEN)
  })

  test('a retired generation is tombstoned so its straggler spawn cannot clobber the replacement', () => {
    const manager = new PtyManager()
    const A = '11111111-1111-4111-8111-111111111111' as any
    const B = '22222222-2222-4222-8222-222222222222' as any

    expect(manager.spawn('panel-tomb', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, A)).toBe(true)
    // B supersedes A: A's handle is killed and A is retired.
    expect(manager.spawn('panel-tomb', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, B)).toBe(true)
    expect(manager.isSpawnAttemptCancelled('panel-tomb', A)).toBe(true)

    const spawnCountBeforeStraggler = spawned.length
    // A late duplicate delivery of A must be refused, not allowed to replace B.
    expect(manager.spawn('panel-tomb', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, A)).toBe(false)
    expect(spawned.length).toBe(spawnCountBeforeStraggler)
    expect(manager.isSpawnAttemptCancelled('panel-tomb', B)).toBe(false)
  })

  test('replaces an existing handle instead of rejecting the second spawn', () => {
    const manager = new PtyManager()
    const outputs: string[] = []
    const exits: Array<{ exitCode: number | null; signal: string | null }> = []

    const first = manager.spawn('panel-1', 'claude', '/bin/claude', [], 80, 24,
      data => outputs.push(`first:${data}`),
      (exitCode, signal) => exits.push({ exitCode, signal }),
      undefined,
      '11111111-1111-4111-8111-111111111111' as any,
    )
    const second = manager.spawn('panel-1', 'claude', '/bin/claude', [], 100, 30,
      data => outputs.push(`second:${data}`),
      (exitCode, signal) => exits.push({ exitCode, signal }),
      undefined,
      '22222222-2222-4222-8222-222222222222' as any,
    )

    expect(first).toBe(true)
    expect(second).toBe(true)
    expect(spawned.length).toBe(2)
    if (process.platform === 'win32') {
      // No process groups on Windows: the old terminal is ended by node-pty itself.
      expect(killCalls).toEqual([])
      expect(spawned[0]!.destroyed).toBe(1)
    } else {
      expect(killCalls.length).toBeGreaterThan(0)
      expect(killCalls[0]?.pid).toBe(-1000)
    }

    spawned[0]!.emit('data', 'old-output')
    spawned[0]!.emit('exit', { exitCode: 0, signal: null })
    spawned[1]!.emit('data', 'new-output')

    expect(outputs).toEqual([Buffer.from('new-output').toString('base64')].map(v => `second:${v}`))
    // Replacing the old handle is an explicit kill. Since 1bf710d8, kill()
    // deliberately reports that exit so the server drops the superseded agent;
    // the guarded native exit above must not report it a second time.
    expect(exits).toEqual([{ exitCode: null, signal: 'SIGTERM' }])
  })

  test('kill removes the active handle so a later spawn stays clean', () => {
    const manager = new PtyManager()

    expect(manager.spawn('panel-2', 'sh', '/bin/sh', [], 80, 24, () => {}, () => {}, undefined, '11111111-1111-4111-8111-111111111111' as any)).toBe(true)
    manager.kill('panel-2', true)
    expect(manager.spawn('panel-2', 'sh', '/bin/sh', [], 80, 24, () => {}, () => {}, undefined, '22222222-2222-4222-8222-222222222222' as any)).toBe(true)
    expect(spawned.length).toBe(2)
  })

  test('spawn without ctx yields positional non-empty BRIDGE_PANEL_ID and assigns instance id', () => {
    const manager = new PtyManager()
    manager.spawn('panel-3', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, '11111111-1111-4111-8111-111111111111' as any)
    const env = spawnOptsList[0]!.opts.env as Record<string, string>
    expect(env['BRIDGE_PANEL_ID']).toBe('panel-3')
    expect(Number(env['BRIDGE_PANEL_INSTANCE_ID'])).toBeGreaterThan(0)
    expect(env['BRIDGE_SPAWN_ATTEMPT_ID']).toBe('11111111-1111-4111-8111-111111111111')
  })

  test('mismatched ctx.agentId cannot override positional BRIDGE_PANEL_ID', () => {
    const manager = new PtyManager()
    manager.spawn('panel-4', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {},
      { serverUrl: 'http://localhost:3100', token: 'tok', workspaceId: 'ws-1', projectId: 'proj-1', agentId: 'agent-77' } as any,
      '11111111-1111-4111-8111-111111111111' as any,
    )
    const env = spawnOptsList[0]!.opts.env as Record<string, string>
    expect(env['BRIDGE_PANEL_ID']).toBe('panel-4')
  })

  test('concurrent agy panels inherit their own project and panel identity', () => {
    const manager = new PtyManager()
    const panels = [
      { panelId: 'agy-1', projectId: 'proj-A', workspaceId: 'ws-A', token: 'token-A' },
      { panelId: 'agy-2', projectId: 'proj-B', workspaceId: 'ws-B', token: 'token-B' },
    ]
    for (const panel of panels) {
      expect(manager.spawn(panel.panelId, 'agy', '/bin/agy', [], 80, 24, () => {}, () => {}, {
        serverUrl: 'https://bridge.test',
        token: panel.token,
        workspaceId: panel.workspaceId,
        projectId: panel.projectId,
        agentId: panel.panelId,
      } as any, '11111111-1111-4111-8111-111111111111' as any)).toBe(true)
    }

    expect(spawnOptsList).toHaveLength(2)
    for (const [index, panel] of panels.entries()) {
      const env = spawnOptsList[index]!.opts.env as Record<string, string>
      expect(env.BRIDGE_PANEL_ID).toBe(panel.panelId)
      expect(env.BRIDGE_PROJECT_ID).toBe(panel.projectId)
      expect(env.BRIDGE_WORKSPACE_ID).toBe(panel.workspaceId)
      expect(env.BRIDGE_TOKEN).toBe(panel.token)
    }
  })

  test('a no-project agy panel inherits the workspace sentinel required by its stdio MCP child', () => {
    const manager = new PtyManager()
    expect(manager.spawn('agy-workspace', 'agy', '/bin/agy', [], 80, 24, () => {}, () => {}, {
      serverUrl: 'https://bridge.test',
      token: 'token-workspace',
      workspaceId: 'ws-workspace',
      agentId: 'agy-workspace',
    } as any, '11111111-1111-4111-8111-111111111111' as any)).toBe(true)

    const env = spawnOptsList[0]!.opts.env as Record<string, string>
    expect(env.BRIDGE_PROJECT_ID).toBe('workspace')
  })

  test('project env cannot override identity variables', () => {
    const manager = new PtyManager()
    manager.spawn('panel-5', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {},
      { serverUrl: 'http://localhost:3100', token: 'tok', workspaceId: 'ws-1', agentId: 'panel-5', projectEnv: { BRIDGE_PANEL_ID: 'fake-id', BRIDGE_PANEL_INSTANCE_ID: '999', BRIDGE_SPAWN_ATTEMPT_ID: 'forged' } } as any,
      '11111111-1111-4111-8111-111111111111' as any,
    )
    const env = spawnOptsList[0]!.opts.env as Record<string, string>
    expect(env['BRIDGE_PANEL_ID']).toBe('panel-5')
    expect(env['BRIDGE_PANEL_INSTANCE_ID']).not.toBe('999')
    expect(env['BRIDGE_SPAWN_ATTEMPT_ID']).toBe('11111111-1111-4111-8111-111111111111')
  })

  test('OPENCODE_CONFIG_DIR is registry-owned for opencode and absent from every other agent spawn', () => {
    const manager = new PtyManager()
    const original = process.env.OPENCODE_CONFIG_DIR
    process.env.OPENCODE_CONFIG_DIR = '/tmp/must-not-leak'

    try {
      for (const spec of AGENT_SPECS) {
        manager.spawn(`env-${spec.key}`, spec.key, `/bin/${spec.key}`, [], 80, 24, () => {}, () => {}, {
          serverUrl: 'http://localhost:3100',
          token: 'tok',
          workspaceId: 'ws-1',
          agentId: `env-${spec.key}`,
          projectEnv: { OPENCODE_CONFIG_DIR: '/tmp/project-override' },
          agentEnv: { OPENCODE_CONFIG_DIR: '/tmp/agent-override' },
        } as any, '11111111-1111-4111-8111-111111111111' as any)
        const env = spawnOptsList.at(-1)!.opts.env as Record<string, string>
        if (spec.key === 'opencode') {
          expect(env.OPENCODE_CONFIG_DIR).toBe(getOpenCodeConfigDir())
        } else {
          expect(env.OPENCODE_CONFIG_DIR).toBeUndefined()
        }
      }
    } finally {
      if (original === undefined) delete process.env.OPENCODE_CONFIG_DIR
      else process.env.OPENCODE_CONFIG_DIR = original
    }
  })

  test('respawns get different instance ids and old instance is dead to getLiveHookTarget', () => {
    const manager = new PtyManager()
    manager.spawn('panel-6', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, '11111111-1111-4111-8111-111111111111' as any)
    const env1 = spawnOptsList[0]!.opts.env as Record<string, string>
    const id1 = Number(env1['BRIDGE_PANEL_INSTANCE_ID'])
    
    expect(manager.getLiveHookTarget('panel-6', id1)).toMatchObject({ agentId: 'panel-6', agentKey: 'claude', instanceId: id1 })

    manager.spawn('panel-6', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, '22222222-2222-4222-8222-222222222222' as any)
    const env2 = spawnOptsList[1]!.opts.env as Record<string, string>
    const id2 = Number(env2['BRIDGE_PANEL_INSTANCE_ID'])

    expect(id2).not.toBe(id1)
    expect(manager.getLiveHookTarget('panel-6', id2)).toMatchObject({ agentId: 'panel-6', agentKey: 'claude', instanceId: id2 })
    expect(manager.getLiveHookTarget('panel-6', id1)).toBeNull()
  })
})

describe('PtyManager.kill releases the pty', () => {
  beforeEach(() => {
    spawned.length = 0
    spawnOptsList.length = 0
    killCalls.length = 0
    process.kill = killMock as unknown as typeof process.kill
  })

  afterEach(() => {
    process.kill = realKill
    killMock.mockClear()
  })

  test('destroys the terminal so the master fd is not leaked', () => {
    const manager = new PtyManager()
    manager.spawn('panel-leak', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, '11111111-1111-4111-8111-111111111111' as any)
    const term = spawned[0]!
    expect(term.destroyed).toBe(0)

    manager.kill('panel-leak')

    // Without this the fd stays open for the life of the daemon: kill() drops the
    // handle and short-circuits node-pty's own exit path, so nothing else ever
    // closes it. Measured 2 leaked /dev/ptmx per killed panel before the fix, 1 after
    // (the remaining one is node-pty 1.1.0's own native leak).
    expect(term.destroyed).toBe(1)
  })

  // POSIX process-group signals; Windows ends the pseudoconsole instead (below).
  test('a non-force kill still escalates to SIGKILL', () => {
    // Capture the escalation instead of waiting for it: asserting the schedule is
    // both deterministic and immune to the grace window being retuned later.
    const scheduled: Array<{ fn: () => void; ms: number }> = []
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      scheduled.push({ fn, ms: ms ?? 0 })
      return { unref: () => {} } as unknown as ReturnType<typeof realSetTimeout>
    }) as unknown as typeof globalThis.setTimeout

    try {
      const manager = new PtyManager({ platform: 'darwin' })
      manager.spawn('panel-stubborn', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, '11111111-1111-4111-8111-111111111111' as any)
      const pid = spawned[0]!.pid

      manager.kill('panel-stubborn')   // force defaults to false

      expect(killCalls.some(c => c.pid === -pid && c.signal === 'SIGTERM')).toBe(true)
      expect(killCalls.some(c => c.signal === 'SIGKILL')).toBe(false)

      // The graceful path used to stop at SIGTERM entirely. An agent that traps it
      // survived forever holding its pty, and the handle was already gone so
      // nothing could kill it again.
      const escalation = scheduled.find(s => s.ms === GRACEFUL_KILL_GRACE_MS)
      expect(escalation).toBeDefined()

      escalation!.fn()
      expect(killCalls.some(c => c.pid === -pid && c.signal === 'SIGKILL')).toBe(true)
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
  })

  test('win32: a panel killed before ConPTY connects (pid 0) never signals the daemon', () => {
    const manager = new PtyManager({ platform: 'win32' })
    manager.spawn('panel-fresh', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, '11111111-1111-4111-8111-111111111111' as any)
    // Before the first spawn resolves, node-pty's Windows pid is still 0 — and
    // kill(0) / kill(-0) is THIS process there.
    spawned[0]!.pid = 0
    ;(manager as any).handles.get('panel-fresh').pid = 0

    manager.kill('panel-fresh', true)
    manager.resize('panel-fresh', 90, 30)

    expect(killCalls).toEqual([])
    expect(spawned[0]!.destroyed).toBe(1)
  })

  test('win32: the ConPTY pid reported after connect replaces pid 0 in the handle and manifest', () => {
    const manager = new PtyManager({ platform: 'win32' })
    spawnPidOverride = 0
    try {
      manager.spawn('panel-late-pid', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, '11111111-1111-4111-8111-111111111111' as any)
    } finally {
      spawnPidOverride = null
    }
    const readEntry = () => (JSON.parse(readFileSync(getSpawnManifestPath(), 'utf8')) as Array<{ agentId: string; pid: number }>)
      .find(e => e.agentId === 'panel-late-pid')
    expect(readEntry()?.pid).toBe(0)

    spawned[0]!.pid = 4242
    spawned[0]!.emit('data', 'ready')

    expect((manager as any).handles.get('panel-late-pid').pid).toBe(4242)
    expect(readEntry()?.pid).toBe(4242)
  })

  test('late PID from a retired reserved generation cannot alter its replacement', () => {
    const manager = new PtyManager({ platform: 'win32' })
    const first = '11111111-1111-4111-8111-111111111111' as any
    const second = '22222222-2222-4222-8222-222222222222' as any
    spawnPidOverride = 0
    try {
      expect(manager.spawn('reserved-pid', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, first)).toBe(true)
      const old = spawned[0]!
      const replacement = manager.reserveGeneration('reserved-pid', second)!
      expect(manager.spawn('reserved-pid', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, second, replacement)).toBe(true)
      const current = spawned[1]!
      old.pid = 4241
      old.emit('data', 'late old output')
      expect((manager as any).handles.get('reserved-pid').pid).toBe(0)
      current.pid = 4242
      current.emit('data', 'new output')
      expect((manager as any).handles.get('reserved-pid').pid).toBe(4242)
      const entry = (JSON.parse(readFileSync(getSpawnManifestPath(), 'utf8')) as Array<{ agentId: string; pid: number }>).find(e => e.agentId === 'reserved-pid')
      expect(entry?.pid).toBe(4242)
      expect(manager.isGenerationLive(replacement)).toBe(true)
    } finally {
      spawnPidOverride = null
      manager.killAll()
    }
  })

  test('graceful gets at least as long as force — never less', () => {
    // A shorter graceful window than the force window would be backwards: force
    // means "gone now", graceful means "flush your session first".
    expect(GRACEFUL_KILL_GRACE_MS).toBeGreaterThanOrEqual(2000)
  })

  test('pre-spawn resize is buffered and applied when spawn completes', () => {
    const manager = new PtyManager()
    // Resize arrives before spawn (e.g. while hook assertion is awaited)
    const resizeResult = manager.resize('panel-pre-resize', 79, 23)
    expect(resizeResult).toEqual({ cols: 79, rows: 23 })

    // Spawn arrives with initial/stale cols 160, 45
    manager.spawn(
      'panel-pre-resize',
      'claude',
      '/bin/claude',
      [],
      160,
      45,
      () => {},
      () => {},
      undefined,
      '33333333-3333-4333-8333-333333333333' as any
    )

    const lastSpawnOpts = spawnOptsList[spawnOptsList.length - 1]
    expect(lastSpawnOpts).toBeDefined()
    expect(lastSpawnOpts!.opts.cols).toBe(79)
    expect(lastSpawnOpts!.opts.rows).toBe(23)
  })
})

// PR #773 follow-up item 2: the exact creation FILETIME is captured off the spawn path and only for win32.
describe('PtyManager spawn manifest identity', () => {
  const GEN = '11111111-1111-4111-8111-111111111111' as any
  // killAll truncates the manifest to an empty file.
  const entries = () => { const raw = readFileSync(getSpawnManifestPath(), 'utf8'); return raw.trim() ? (JSON.parse(raw) as Array<Record<string, unknown>>) : [] }
  const entry = (agentId: string) => entries().find(e => e.agentId === agentId)
  const settle = async (manager: { fileTimeIdle(): Promise<void> }) => { await new Promise(r => setTimeout(r, 15)); await manager.fileTimeIdle() }
  const fileTime = () => String((BigInt(Date.now() - 50) + 11_644_473_600_000n) * 10_000n)
  const provider = () => {
    const calls: number[][] = []
    return { calls, run: async (pids: number[]) => { calls.push(pids); return new Map(pids.map(p => [p, fileTime()])) } }
  }

  beforeEach(() => { spawned.length = 0; spawnOptsList.length = 0; spawnPidOverride = null })

  test('win32: the captured FILETIME lands in the manifest entry, not at spawn time', async () => {
    const p = provider()
    const manager = new PtyManager({ platform: 'win32', fileTimeProvider: p.run, fileTimeDelayMs: 0 })
    manager.spawn('id-win', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, GEN)
    expect(entry('id-win')).toBeDefined()
    expect('createdAtFileTime' in entry('id-win')!).toBe(false) // nothing blocks the spawn path
    await settle(manager)
    expect(p.calls).toEqual([[spawned[0]!.pid]])
    expect(entry('id-win')!.createdAtFileTime).toMatch(/^[1-9][0-9]{0,18}$/)
    manager.killAll()
  })

  test('win32: a burst of spawns costs one provider run', async () => {
    const p = provider()
    const manager = new PtyManager({ platform: 'win32', fileTimeProvider: p.run, fileTimeDelayMs: 0 })
    for (const id of ['burst-a', 'burst-b', 'burst-c']) manager.spawn(id, 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, GEN)
    await settle(manager)
    expect(p.calls.length).toBe(1)
    expect(p.calls[0]!.length).toBe(3)
    for (const id of ['burst-a', 'burst-b', 'burst-c']) expect(entry(id)!.createdAtFileTime).toBeDefined()
    manager.killAll()
  })

  test('win32: a pid reported late by ConPTY is captured after adoption', async () => {
    const p = provider()
    const manager = new PtyManager({ platform: 'win32', fileTimeProvider: p.run, fileTimeDelayMs: 0 })
    spawnPidOverride = 0
    try { manager.spawn('id-late', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, GEN) } finally { spawnPidOverride = null }
    await settle(manager)
    expect(p.calls).toEqual([]) // pid 0 is never looked up
    spawned[0]!.pid = 5151
    spawned[0]!.emit('data', 'ready')
    await settle(manager)
    expect(p.calls).toEqual([[5151]])
    expect(entry('id-late')!.pid).toBe(5151)
    expect(entry('id-late')!.createdAtFileTime).toBeDefined()
    manager.killAll()
  })

  test('win32: a panel gone before the capture resolves is not stamped', async () => {
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const run = async (pids: number[]) => { await gate; return new Map(pids.map(p => [p, fileTime()])) }
    const manager = new PtyManager({ platform: 'win32', fileTimeProvider: run, fileTimeDelayMs: 0 })
    manager.spawn('id-gone', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, GEN)
    await new Promise(r => setTimeout(r, 15))
    manager.killAll()
    release()
    await manager.fileTimeIdle()
    const e = entry('id-gone')
    expect(e === undefined || e.createdAtFileTime === undefined).toBe(true)
  })

  test('win32: killAll disposes the queued reads so a burst armed before it never reaches the provider', async () => {
    const p = provider()
    const manager = new PtyManager({ platform: 'win32', fileTimeProvider: p.run, fileTimeDelayMs: 50 })
    manager.spawn('id-dispose', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, GEN)
    manager.killAll()
    await new Promise(r => setTimeout(r, 120))
    await manager.fileTimeIdle()
    expect(p.calls).toEqual([])
  })

  test('non-win32: the manifest is byte-for-byte the legacy shape and the provider is never asked', async () => {
    const p = provider()
    const manager = new PtyManager({ platform: 'linux', fileTimeProvider: p.run, fileTimeDelayMs: 0 })
    manager.spawn('id-posix', 'claude', '/bin/claude', [], 80, 24, () => {}, () => {}, undefined, GEN)
    await settle(manager)
    expect(p.calls).toEqual([])
    expect(Object.keys(entry('id-posix')!).sort()).toEqual(['agentId', 'agentKey', 'daemonPid', 'pgid', 'pid', 'startedAt'])
    manager.killAll()
  })
})
