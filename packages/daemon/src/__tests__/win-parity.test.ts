import { describe, test, expect, afterEach } from 'bun:test'
import { shimSpawn, needsWinShell } from '../pty/win-shim'
import { ScheduledProcessGroupLedger } from '../pty/scheduled-process-groups'
import { encodeClaudeCwd } from '../pty/sessions/claude'


const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
function setPlatform(p: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { ...realPlatform, value: p })
}
afterEach(() => Object.defineProperty(process, 'platform', realPlatform))

describe('shimSpawn', () => {
  test('is the identity off Windows', () => {
    expect(shimSpawn('/usr/local/bin/claude', ['auth', 'status'], 'darwin')).toEqual({
      file: '/usr/local/bin/claude', args: ['auth', 'status'], shell: false,
    })
    expect(needsWinShell('claude.cmd', 'linux')).toBe(false)
  })
  test('shells .cmd shims and bare names on win32, not real .exe', () => {
    expect(needsWinShell('C:\\Users\\user\\AppData\\Roaming\\npm\\claude.cmd', 'win32')).toBe(true)
    expect(needsWinShell('codex', 'win32')).toBe(true)
    expect(needsWinShell('C:\\Users\\user\\.local\\bin\\claude.exe', 'win32')).toBe(false)
  })
  test('quotes the binary and spaced args, rejects cmd metacharacters', () => {
    const s = shimSpawn('C:\\Program Files\\x\\agy.cmd', ['-p', 'a b'], 'win32')
    expect(s).toEqual({ file: '"C:\\Program Files\\x\\agy.cmd"', args: ['-p', '"a b"'], shell: true })
    expect(() => shimSpawn('agy.cmd', ['a & calc'], 'win32')).toThrow()
    expect(() => shimSpawn('agy.cmd', ['say "hi"'], 'win32')).toThrow()
    expect(() => shimSpawn('C:\\x%PATH%y\\agy.cmd', [], 'win32')).toThrow()
    expect(needsWinShell('C:\\x\\claude.ps1', 'win32')).toBe(true)
  })
})

describe('ScheduledProcessGroupLedger on win32 ConPTY', () => {
  const id = 'sched-00000000-0000-4000-8000-000000000000'
  test('a pid that arrives late is recorded and does not overflow', () => {
    const l = new ScheduledProcessGroupLedger()
    l.recordAwaitingPid(id, 'a1')
    expect(l.report(() => true).overflow).toBe(true)
    l.record(id, 'a1', 4242)
    const r = l.report(() => true)
    expect(r.overflow).toBe(false)
    expect(r.groups.map(g => g.pid)).toEqual([4242])
  })
  test('a pid 0 still fails closed', () => {
    const l = new ScheduledProcessGroupLedger()
    l.record(id, 'a2', 0)
    expect(l.report(() => true).overflow).toBe(true)
  })
})

describe('encodeClaudeCwd', () => {
  test('POSIX rule is unchanged off Windows', () => {
    setPlatform('linux')
    // A path that does not exist, so canonicalisation is the identity on every OS.
    expect(encodeClaudeCwd('/zz-no-such/user.name/my-project')).toBe('-zz-no-such-user-name-my-project')
  })
  test('win32 matches Claude Code project directory naming', () => {
    setPlatform('win32')
    expect(encodeClaudeCwd('C:\\Users\\user.name\\my-project')).toBe('C--Users-user-name-my-project')
  })
})

describe('winStopDaemon identity gate', () => {
  // Windows CIM can take up to the production query's 8-second timeout.
  test('fail-closed start-time check refuses when the creation time is unreadable', async () => {
    const { pidIsOriginalProcess } = await import('../commands/win-lifecycle')
    expect(pidIsOriginalProcess(process.pid, null, 5000, true)).toBe(false)
    expect(pidIsOriginalProcess(2147483646, Date.now(), 5000, true)).toBe(false)
  }, 15_000)


})
