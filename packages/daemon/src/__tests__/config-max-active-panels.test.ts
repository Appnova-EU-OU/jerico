import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getConfigPath, loadConfig, mergeSettings, saveConfig } from '../config.js'

const envKeys = ['HOME', 'BRIDGE_PROFILE', 'JERICO_ISOLATED_HARNESS', 'JERICO_HARNESS_FILE_TOKEN_STORE'] as const
const savedEnv = new Map<string, string | undefined>()
const baseSettings = {
  server: 'ws://127.0.0.1:1/ws/daemon',
  token: 'fixture-token',
  name: 'panel-capacity-fixture',
}
let isolatedHome = ''
let settingsPath = ''

function writeSettings(fields: Record<string, unknown> = {}): void {
  fs.writeFileSync(settingsPath, JSON.stringify({ ...baseSettings, ...fields }), { mode: 0o600 })
}

function readSettings(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as Record<string, unknown>
}

beforeEach(() => {
  for (const key of envKeys) savedEnv.set(key, process.env[key])
  isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-config-panel-cap-'))
  process.env['HOME'] = isolatedHome
  process.env['BRIDGE_PROFILE'] = 'panel-cap-fixture'
  // Use the existing file-store fixture seam: never read or migrate a Keychain token.
  process.env['JERICO_ISOLATED_HARNESS'] = '1'
  process.env['JERICO_HARNESS_FILE_TOKEN_STORE'] = '1'
  settingsPath = getConfigPath()
  expect(settingsPath).toBe(path.join(isolatedHome, '.jerico', 'profiles', 'panel-cap-fixture', 'settings.json'))
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true, mode: 0o700 })
})

afterEach(() => {
  for (const key of envKeys) {
    const value = savedEnv.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  savedEnv.clear()
  fs.rmSync(isolatedHome, { recursive: true, force: true })
})

describe('loadConfig maxActivePanels', () => {
  test('reads an operator cap of 4 from the profile settings', () => {
    writeSettings({ maxActivePanels: 4 })
    expect(loadConfig().maxActivePanels).toBe(4)
  })

  test('leaves an absent cap undefined', () => {
    writeSettings()
    expect(loadConfig().maxActivePanels).toBeUndefined()
  })

  for (const value of ['4', null, true, {}, []]) {
    test(`ignores a non-number cap: ${JSON.stringify(value)}`, () => {
      writeSettings({ maxActivePanels: value })
      expect(loadConfig().maxActivePanels).toBeUndefined()
    })
  }

  for (const value of [0, -3, 12.9, 1_000_000]) {
    test(`passes finite ${value} through without clamping`, () => {
      writeSettings({ maxActivePanels: value })
      expect(loadConfig().maxActivePanels).toBe(value)
    })
  }

  for (const literal of ['1e999', '-1e999']) {
    test(`ignores a non-finite JSON number: ${literal}`, () => {
      // JSON.stringify(Infinity) produces null; an overflowing JSON literal exercises Infinity itself.
      const raw = `${JSON.stringify(baseSettings).slice(0, -1)},"maxActivePanels":${literal}}`
      fs.writeFileSync(settingsPath, raw, { mode: 0o600 })
      expect(loadConfig().maxActivePanels).toBeUndefined()
    })
  }

  test('reads the active profile rather than the default settings', () => {
    fs.writeFileSync(path.join(isolatedHome, '.jerico', 'settings.json'), JSON.stringify({ ...baseSettings, maxActivePanels: 9 }))
    writeSettings({ maxActivePanels: 4 })
    expect(loadConfig().maxActivePanels).toBe(4)
  })
})

describe('maxActivePanels persistence', () => {
  test('survives loading and saving after an unrelated change', () => {
    writeSettings({ maxActivePanels: 4 })
    saveConfig({ ...loadConfig(), name: 'renamed' })
    expect(readSettings()['maxActivePanels']).toBe(4)
    expect(loadConfig().maxActivePanels).toBe(4)
  })

  test('survives merging an unrelated setting', () => {
    writeSettings({ maxActivePanels: 4 })
    mergeSettings({ claudeTier: 'pro' })
    expect(readSettings()).toMatchObject({ maxActivePanels: 4, claudeTier: 'pro' })
  })

  test('survives saving a config that omits the cap', () => {
    writeSettings({ maxActivePanels: 4 })
    saveConfig({ ...baseSettings, name: 'renamed' })
    expect(readSettings()['maxActivePanels']).toBe(4)
  })

  test('survives saving a config with an undefined cap', () => {
    writeSettings({ maxActivePanels: 4 })
    saveConfig({ ...baseSettings, maxActivePanels: undefined })
    expect(readSettings()['maxActivePanels']).toBe(4)
  })

  test('an explicit new cap replaces the previous value on save', () => {
    writeSettings({ maxActivePanels: 4 })
    saveConfig({ ...baseSettings, maxActivePanels: 9 })
    expect(readSettings()['maxActivePanels']).toBe(9)
  })

  test('survives the automatic stale endpoint rewrite', () => {
    writeSettings({ server: 'wss://23-88-110-113.sslip.io/ws/daemon', maxActivePanels: 4 })
    expect(loadConfig().maxActivePanels).toBe(4)
    expect(readSettings()).toMatchObject({
      server: 'wss://lcars.jerico.appnova.io/ws/daemon',
      maxActivePanels: 4,
    })
  })
})
