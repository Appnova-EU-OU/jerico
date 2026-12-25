import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { deleteToken, getToken, hasToken, setToken } from '../token-store.js'
import { getConfigPath } from '../profile.js'
import { mergeSettings, saveConfig } from '../config.js'

let isolatedHome = ''
const saved = new Map<string, string | undefined>()
const envKeys = ['HOME', 'BRIDGE_PROFILE', 'JERICO_ISOLATED_HARNESS', 'JERICO_HARNESS_FILE_TOKEN_STORE']

beforeEach(() => {
  for (const key of envKeys) saved.set(key, process.env[key])
  isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-settings-callers-'))
  process.env['HOME'] = isolatedHome
  process.env['BRIDGE_PROFILE'] = 'consent-fixture'
  process.env['JERICO_ISOLATED_HARNESS'] = '1'
  process.env['JERICO_HARNESS_FILE_TOKEN_STORE'] = '1'
})

afterEach(() => {
  for (const key of envKeys) {
    const value = saved.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  saved.clear()
  fs.rmSync(isolatedHome, { recursive: true, force: true })
})

describe('settings file production call sites', () => {
  test('file fallback survives config merge and saveConfig, then explicit delete is observable', () => {
    expect(setToken('fixture-token')).toBe('file')
    const file = getConfigPath()
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    mergeSettings({ server: 'ws://localhost:3100/ws/daemon', name: 'fixture' })
    saveConfig({ server: 'ws://localhost:3100/ws/daemon', token: 'ignored-patch', name: 'fixture' })
    expect(getToken()).toMatchObject({ found: true, source: 'file', token: 'fixture-token' })
    const cleanup = deleteToken()
    expect(cleanup).toMatchObject({ file: { status: 'removed' }, keychain: 'not_applicable' })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).not.toHaveProperty('token')
  })

  test('read-only presence probes stay soft while mutation reads surface filesystem failures', () => {
    const file = getConfigPath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.mkdirSync(file)
    expect(hasToken()).toBe(false)
    expect(getToken()).toMatchObject({ found: false, token: null, source: 'none' })
    expect(() => setToken('fixture-token')).toThrow()
  })

  test('malformed mutation input follows recovery policy without leaking fixture text', () => {
    const file = getConfigPath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{malformed', { mode: 0o600 })
    mergeSettings({ name: 'recovered' })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ name: 'recovered' })
    expect(fs.readFileSync(file, 'utf8')).not.toContain('malformed')
  })
})
