// PR #773 round 2 A11: exit-code contract between config/auth failures and the supervisor decision.
import { afterEach, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { configFailureExitCode } from '../config.js'
import { EXIT_CONFIG_ERROR, EXIT_TEMPORARY_FAILURE } from '../supervisor/decision.js'

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
afterEach(() => Object.defineProperty(process, 'platform', platform))
const setPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, 'platform', { ...platform, value })

test('configFailureExitCode: POSIX stays 1; win32 maps transient token-store states to 75 and the rest to 78', () => {
  setPlatform('linux')
  expect(configFailureExitCode()).toBe(1)
  expect(configFailureExitCode('unavailable')).toBe(1)
  setPlatform('win32')
  expect(configFailureExitCode('unavailable')).toBe(EXIT_TEMPORARY_FAILURE)
  expect(configFailureExitCode('io_error')).toBe(EXIT_TEMPORARY_FAILURE)
  expect(configFailureExitCode('corrupt')).toBe(EXIT_CONFIG_ERROR)
  expect(configFailureExitCode()).toBe(EXIT_CONFIG_ERROR)
  expect([EXIT_TEMPORARY_FAILURE, EXIT_CONFIG_ERROR]).toEqual([75, 78])
})

test('auth maps a busy token lock to 75 and a profile mismatch to 78', () => {
  const source = readFileSync(path.join(import.meta.dir, '..', 'commands', 'auth.ts'), 'utf8')
  expect(source).toMatch(/AUTH_EXIT_TOKEN_LOCK_BUSY = EXIT_TEMPORARY_FAILURE/)
  expect(source).toMatch(/AUTH_EXIT_PROFILE_MISMATCH = EXIT_CONFIG_ERROR/)
  expect(source).toMatch(/code === TOKEN_LOCK_BUSY[\s\S]{0,300}process\.exit\(AUTH_EXIT_TOKEN_LOCK_BUSY\)/)
  expect(source).toMatch(/AUTH_EXIT_TOKEN_LOCK_INVALID = EXIT_CONFIG_ERROR/)
  expect(source).toMatch(/code === TOKEN_LOCK_INVALID[\s\S]{0,300}process\.exit\(AUTH_EXIT_TOKEN_LOCK_INVALID\)/)
  expect(source).toMatch(/code === TOKEN_PROFILE_MISMATCH[\s\S]{0,300}process\.exit\(AUTH_EXIT_PROFILE_MISMATCH\)/)
})
