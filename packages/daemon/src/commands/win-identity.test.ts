import { afterAll, expect, mock, spyOn, test } from 'bun:test'
import * as childProcess from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setLifecycleLogFilePath } from '../lifecycle-log.js'
import { getLockPath } from '../profile.js'
import { portPidMatchesProfile, winStopDaemon } from './win-lifecycle.js'

test('a daemon-shaped listener is not profile identity without a matching lock', () => {
  expect(portPidMatchesProfile(123, null)).toBe(false)
  expect(portPidMatchesProfile(123, 456)).toBe(false)
  expect(portPidMatchesProfile(123, 123)).toBe(true)
})

// mock.module replaces node:child_process for the whole bun process; restore the real module so later files are unaffected.
const realChildProcess = { ...childProcess }
afterAll(() => { mock.module('node:child_process', () => realChildProcess) })

const pid = 142
const startedAt = 1_750_000_000_000
const creationTime = '133944736000001234'
const reusedCreationTime = '133944736010001234'

function stopWithFakeProcess(actual: string | null, recorded?: string, options?: {
  onShutdown?: () => string
  exitOnShutdown?: boolean
}) {
  const dir = mkdtempSync(path.join(process.cwd(), 'win-identity-test-'))
  const previousHome = process.env.HOME
  const previousProfile = process.env.BRIDGE_PROFILE
  const commands: string[] = []
  let now = startedAt
  let live = true
  process.env.HOME = dir
  process.env.BRIDGE_PROFILE = 'isolated'
  setLifecycleLogFilePath(path.join(dir, 'lifecycle.log'))
  const kill = spyOn(process, 'kill').mockImplementation(target => {
    if (target === pid && live) return true
    throw Object.assign(new Error('process exited'), { code: 'ESRCH' })
  })
  const date = spyOn(Date, 'now').mockImplementation(() => now)
  const wait = spyOn(Atomics, 'wait').mockImplementation(() => { now += 200; return 'timed-out' })
  mock.module('node:child_process', () => ({
    ...realChildProcess,
    execFileSync: (executable: string, args: string[]) => {
      // The daemon resolves system tools by absolute %SystemRoot%\System32 path, never by bare PATH name.
      expect(path.win32.isAbsolute(executable)).toBe(true)
      const file = path.win32.basename(executable).toLowerCase().replace(/\.exe$/, '')
      if (file === 'powershell') {
        const script = args.at(-1)!
        if (script.includes('Get-CimInstance')) {
          return actual === null ? '' : new Date(startedAt + (actual === creationTime ? 0 : 1_000)).toISOString()
        }
        if (script.includes('taskkill.exe')) {
          expect(script).toContain('$null = $target.Handle')
          expect(script).toContain('$killer.WaitForExit(')
          if (!live || actual === null || !script.includes(`'${actual}'`)) return ''
          commands.push('taskkill')
          live = false
          return 'verified\n'
        }
        return live ? actual ?? '' : ''
      }
      if (file === 'curl' && args.includes('POST')) {
        commands.push('shutdown')
        if (options?.onShutdown) actual = options.onShutdown()
        if (options?.exitOnShutdown) live = false
        return ''
      }
      if (file === 'netstat') return ''
      if (file === 'taskkill') {
        commands.push('taskkill')
        live = false
        return ''
      }
      throw new Error(`Unexpected test command: ${file}`)
    },
  }))
  try {
    const lockPath = getLockPath()
    mkdirSync(path.dirname(lockPath), { recursive: true })
    writeFileSync(lockPath, JSON.stringify({ pid, startedAt, processCreatedAt: recorded, shutdownToken: 'test-token' }))
    return { result: winStopDaemon(), commands }
  } finally {
    kill.mockRestore()
    date.mockRestore()
    wait.mockRestore()
    setLifecycleLogFilePath('')
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome
    if (previousProfile === undefined) delete process.env.BRIDGE_PROFILE; else process.env.BRIDGE_PROFILE = previousProfile
    rmSync(dir, { recursive: true, force: true })
  }
}

test('a stale lock with a PID recycled one second later does not select the recycled process', () => {
  expect(stopWithFakeProcess(reusedCreationTime, creationTime)).toEqual({
    result: { ok: true, reason: 'not_running' }, commands: [],
  })
})

test('force termination is allowed for an exact creation-time match', () => {
  expect(stopWithFakeProcess(creationTime, creationTime)).toEqual({
    result: { ok: true, reason: 'stopped' }, commands: ['shutdown', 'taskkill'],
  })
})

test('the force-termination check refuses a PID recycled since the shutdown RPC', () => {
  const { result, commands } = stopWithFakeProcess(creationTime, creationTime, { onShutdown: () => reusedCreationTime })
  expect(result.ok).toBe(false)
  expect(result.reason).toContain('identity could not be verified')
  expect(commands).toEqual(['shutdown'])
})

test('the recorded FILETIME must match down to the tick', () => {
  expect(stopWithFakeProcess('133944736000001235', creationTime)).toEqual({
    result: { ok: true, reason: 'not_running' }, commands: [],
  })
})

test('an unreadable creation time permits a shutdown RPC and refuses force termination', () => {
  const { result, commands } = stopWithFakeProcess(null, creationTime)
  expect(result.ok).toBe(false)
  expect(result.reason).toContain('identity could not be verified')
  expect(commands).toEqual(['shutdown'])
})

test('legacy locks still permit an authenticated shutdown', () => {
  expect(stopWithFakeProcess(creationTime, undefined, { exitOnShutdown: true })).toEqual({
    result: { ok: true, reason: 'stopped' }, commands: ['shutdown'],
  })
})

test('legacy locks with a live unresponsive PID refuse force termination', () => {
  const { result, commands } = stopWithFakeProcess(creationTime)
  expect(result.ok).toBe(false)
  expect(result.reason).toContain('identity could not be verified')
  expect(commands).toEqual(['shutdown'])
})
