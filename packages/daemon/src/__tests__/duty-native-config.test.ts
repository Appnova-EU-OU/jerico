import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getConfigPath, loadConfig, saveConfig } from '../config.js'
const keys = ['HOME','BRIDGE_PROFILE','JERICO_ISOLATED_HARNESS','JERICO_HARNESS_FILE_TOKEN_STORE','DUTY_NATIVE_CHANNEL'] as const
const prior = new Map<string, string | undefined>(); let home = ''; let settings = ''
const base = { server: 'ws://127.0.0.1:1/ws/daemon', token: 'fixture-token', name: 'fixture' }
function write(fields: Record<string, unknown> = {}) { fs.writeFileSync(settings, JSON.stringify({ ...base, ...fields }), { mode: 0o600 }) }
beforeEach(() => { for (const k of keys) prior.set(k, process.env[k]); home = fs.mkdtempSync(path.join(os.tmpdir(), 'duty-config-')); process.env.HOME = home; process.env.BRIDGE_PROFILE = 'native-test'; process.env.JERICO_ISOLATED_HARNESS = '1'; process.env.JERICO_HARNESS_FILE_TOKEN_STORE = '1'; settings = getConfigPath(); fs.mkdirSync(path.dirname(settings), { recursive: true, mode: 0o700 }) })
afterEach(() => { for (const k of keys) { const v = prior.get(k); if (v === undefined) delete process.env[k]; else process.env[k] = v }; fs.rmSync(home, { recursive: true, force: true }) })
describe('profile-owned native development opt-in', () => {
  test('defaults off and ignores invalid mode and env', () => { process.env.DUTY_NATIVE_CHANNEL = 'development'; for (const value of [undefined, true, 'production', 'true', null, {}]) { write({ dutyNativeChannel: value }); expect(loadConfig().dutyNativeChannel).toBeUndefined() } })
  test('accepts only owner-controlled settings and preserves mode on save', () => { write({ dutyNativeChannel: 'development' }); expect(loadConfig().dutyNativeChannel).toBe('development'); saveConfig({ server: base.server, token: base.token, name: 'changed' }); expect(JSON.parse(fs.readFileSync(settings, 'utf8')).dutyNativeChannel).toBe('development'); fs.chmodSync(settings, 0o622); expect(loadConfig().dutyNativeChannel).toBeUndefined() })
  test('ignores a symlinked profile settings file', () => { const target = path.join(home, 'target.json'); fs.writeFileSync(target, JSON.stringify({ ...base, dutyNativeChannel: 'development' }), { mode: 0o600 }); fs.symlinkSync(target, settings); expect(loadConfig().dutyNativeChannel).toBeUndefined() })
  test('ignores settings under a group-writable profile directory', () => { write({ dutyNativeChannel: 'development' }); fs.chmodSync(path.dirname(settings), 0o770); expect(loadConfig().dutyNativeChannel).toBeUndefined() })
})

describe('profile-owned protected input opt-in', () => {
  test('defaults off, refuses invalid and group-writable settings, and preserves owner choice', () => {
    for (const value of [undefined, true, 'development', 'true', null, {}]) { write({ dutyProtectedInput: value }); expect(loadConfig().dutyProtectedInput).toBeUndefined() }
    write({ dutyProtectedInput: 'protected_input_v1' }); expect(loadConfig().dutyProtectedInput).toBe('protected_input_v1')
    saveConfig({ server: base.server, token: base.token, name: 'changed' }); expect(JSON.parse(fs.readFileSync(settings, 'utf8')).dutyProtectedInput).toBe('protected_input_v1')
    fs.chmodSync(settings, 0o622); expect(loadConfig().dutyProtectedInput).toBeUndefined()
  })
  test('a symlink cannot opt in', () => {
    const target = path.join(home, 'target.json'); fs.writeFileSync(target, JSON.stringify({ ...base, dutyProtectedInput: 'protected_input_v1' }), { mode: 0o600 }); fs.symlinkSync(target, settings)
    expect(loadConfig().dutyProtectedInput).toBeUndefined()
  })
})

describe('profile-owned hook rewake opt-in', () => {
  test('defaults off, persists only an owner-controlled selection', () => {
    for (const value of [undefined, true, 'development', 'true', null, {}]) { write({ dutyHookRewake: value }); expect(loadConfig().dutyHookRewake).toBeUndefined() }
    write({ dutyHookRewake:'hook_rewake_v1' }); expect(loadConfig().dutyHookRewake).toBe('hook_rewake_v1')
    saveConfig({ server:base.server, token:base.token, name:'changed' }); expect(JSON.parse(fs.readFileSync(settings,'utf8')).dutyHookRewake).toBe('hook_rewake_v1')
    fs.chmodSync(settings,0o622); expect(loadConfig().dutyHookRewake).toBeUndefined()
  })
  test('symlinked settings cannot select the hook', () => {
    const target=path.join(home,'target.json');fs.writeFileSync(target,JSON.stringify({...base,dutyHookRewake:'hook_rewake_v1'}),{mode:0o600});fs.symlinkSync(target,settings)
    expect(loadConfig().dutyHookRewake).toBeUndefined()
  })
})

describe('profile-owned governed Pi switch', () => {
  test('is off by default, owner-controlled, and independent of the manual pilot', () => {
    for (const value of [undefined, false, 1, 'true', null, {}]) { write({ piGoverned: value }); expect(loadConfig().piGoverned).toBeUndefined() }
    write({ piManualPilot: true }); expect(loadConfig().piGoverned).toBeUndefined()
    write({ piGoverned: true }); expect(loadConfig().piGoverned).toBe(true); expect(loadConfig().piManualPilot).toBeUndefined()
    fs.chmodSync(settings, 0o622); expect(loadConfig().piGoverned).toBeUndefined()
  })
  test('a save that omits it keeps it, and an explicit off is written', () => {
    write({ piGoverned: true })
    saveConfig({ server: base.server, token: base.token, name: 'changed' }); expect(JSON.parse(fs.readFileSync(settings, 'utf8')).piGoverned).toBe(true)
    saveConfig({ server: base.server, token: base.token, name: 'changed', piGoverned: false }); expect(JSON.parse(fs.readFileSync(settings, 'utf8')).piGoverned).toBe(false)
  })
})
