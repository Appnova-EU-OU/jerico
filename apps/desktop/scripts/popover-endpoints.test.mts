import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-popover-endpoints-'))
process.env['HOME'] = isolatedHome
process.env['USERPROFILE'] = isolatedHome

const profileUrl = pathToFileURL(
  path.resolve(import.meta.dirname, '../src/main/utils/profile.ts'),
).href
const { getConfigPath, getWebEndpointConfig, readSupervisorCrashLoop, readSupervisorStop } = await import(`${profileUrl}?test=${String(Date.now())}`)

function seed(profile: string, settings: Record<string, unknown>): void {
  const file = path.join(isolatedHome, '.jerico', 'profiles', profile, 'settings.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(settings), { mode: 0o600 })
}

after(() => {
  delete process.env['BRIDGE_PROFILE']
  fs.rmSync(isolatedHome, { recursive: true, force: true })
})

test('popover browser destinations and identity use the resolved profile endpoints', () => {
  seed('customer-a', {
    server: 'wss://relay.customer.test/ws/daemon',
    authServer: 'https://auth.customer.test',
    connectPage: 'https://console.customer.test/connect/new',
  })
  process.env['BRIDGE_PROFILE'] = 'customer-a'

  assert.deepEqual(getWebEndpointConfig(), {
    homeUrl: 'https://console.customer.test/',
    connectPageUrl: 'https://console.customer.test/connect/new',
    privacyUrl: 'https://console.customer.test/privacy',
    serverHost: 'relay.customer.test',
  })
})

test('a named profile with no valid endpoint contract has no browser fallback', () => {
  process.env['BRIDGE_PROFILE'] = 'missing-profile'
  assert.throws(
    () => getWebEndpointConfig(),
    /has no readable endpoint configuration/,
  )
})

test('only the active profile’s final crash-loop result makes it to the popover', () => {
  delete process.env['BRIDGE_PROFILE']
  const crashed = { desired: 'running', childPid: null, lastDecision: { kind: 'give_up', reason: 'crash_loop' } }
  const defaultState = path.join(path.dirname(getConfigPath()), 'supervisor.json')
  fs.mkdirSync(path.dirname(defaultState), { recursive: true })
  fs.writeFileSync(defaultState, JSON.stringify(crashed))
  assert.equal(readSupervisorCrashLoop(), true)

  process.env['BRIDGE_PROFILE'] = 'crash-loop-test'
  const state = path.join(path.dirname(getConfigPath()), 'supervisor.json')
  assert.equal(readSupervisorCrashLoop(), false)
  fs.mkdirSync(path.dirname(state), { recursive: true })
  fs.writeFileSync(state, '{')
  assert.equal(readSupervisorCrashLoop(), false)
  fs.writeFileSync(state, JSON.stringify({ ...crashed, childPid: 43 }))
  assert.equal(readSupervisorCrashLoop(), false)
  fs.writeFileSync(state, JSON.stringify(crashed))
  assert.equal(readSupervisorCrashLoop(), true)
  fs.writeFileSync(state, JSON.stringify({ ...crashed, lastDecision: null }))
  assert.equal(readSupervisorCrashLoop(), false)
})

test('readSupervisorStop names why the supervisor stopped restarting, and only for this profile', () => {
  const state = (over: Record<string, unknown>) => ({ desired: 'running', childPid: null, ...over })
  const write = (value: unknown) => {
    const file = path.join(path.dirname(getConfigPath()), 'supervisor.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  }
  process.env['BRIDGE_PROFILE'] = 'stop-reason-test'
  assert.equal(readSupervisorStop(), null)
  write('{')
  assert.equal(readSupervisorStop(), null)
  write(state({ lastDecision: { kind: 'stop', reason: 'config_error' } }))
  assert.equal(readSupervisorStop(), 'config_error')
  write(state({ lastDecision: { kind: 'give_up', reason: 'transient_exhausted' } }))
  assert.equal(readSupervisorStop(), 'transient_exhausted')
  write(state({ lastDecision: { kind: 'give_up', reason: 'crash_loop' } }))
  assert.equal(readSupervisorStop(), 'crash_loop')
  assert.equal(readSupervisorCrashLoop(), true)
  // A requested or clean stop is not a fault; a live child, a stopping supervisor or a kind/reason mix-up is not either.
  write(state({ lastDecision: { kind: 'stop', reason: 'requested' } }))
  assert.equal(readSupervisorStop(), null)
  write(state({ childPid: 43, lastDecision: { kind: 'stop', reason: 'config_error' } }))
  assert.equal(readSupervisorStop(), null)
  write(state({ desired: 'stopping', lastDecision: { kind: 'stop', reason: 'config_error' } }))
  assert.equal(readSupervisorStop(), null)
  write(state({ lastDecision: { kind: 'give_up', reason: 'config_error' } }))
  assert.equal(readSupervisorStop(), null)
  // Another profile's file is never read.
  process.env['BRIDGE_PROFILE'] = 'stop-reason-other'
  assert.equal(readSupervisorStop(), null)
})
