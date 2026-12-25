// Child fixture for runner-isolation.test.mts. It is NOT discovered by Bun's
// default same-process run: it installs process-global mocks, so it executes
// only as its own child process with a parent-owned HOME. It never deletes HOME.
import { afterAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { assertOwnedRunnerHome, writeOwnedRunnerReceipt } from './runner-isolation-guard.mts'
import { installColdBoundary } from './runner-cold-boundary.mts'

// The parent creates and verifies this HOME before spawning the child. The
// fixture only reads it; cleanup belongs to the parent.
const fixtureHome = assertOwnedRunnerHome()
const realFixtureHome = fs.realpathSync(fixtureHome)
const configPaths: string[] = []
const boundary = await installColdBoundary({ homedir: fixtureHome })
let completedTestCount = 0

// Positive probes run before the app config module is imported.
const probeCounts = boundary.runProbes()

process.env['BRIDGE_PROFILE'] = 'array-fixture'
delete process.env['JERICO_ISOLATED_HARNESS']
delete process.env['JERICO_HARNESS_FILE_TOKEN_STORE']
const [{ loadConfig, getConfigPath: configGetConfigPath }, { getConfigPath }] = await Promise.all([
  import('../config.js'),
  import('../profile.js'),
])

afterAll(() => {
  expect(boundary.state.unexpectedSubprocessCalls).toEqual([])
  expect(boundary.state.unexpectedNetworkCalls).toEqual([])
  writeOwnedRunnerReceipt({
    fixture: 'array-config',
    completedTests: completedTestCount,
    deniedSubprocessProbes: probeCounts.deniedSubprocessProbes,
    deniedNetworkProbes: probeCounts.deniedNetworkProbes,
    handlerSubprocessCalls: boundary.state.unexpectedSubprocessCalls.length,
    handlerNetworkCalls: boundary.state.unexpectedNetworkCalls.length,
    configPaths,
  })
})

test('array settings root is rejected before any token custody subprocess', () => {
  const configPath = getConfigPath()
  configPaths.push(configPath)
  fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 })
  fs.writeFileSync(configPath, JSON.stringify([{ server: 'wss://fixture.invalid', token: 'secret-fixture' }]), { mode: 0o600 })
  // The seeded file must resolve inside the parent-owned HOME, and the exported
  // config.js resolver must resolve to that same seeded path (not profile-only).
  const canonicalConfig = fs.realpathSync(configPath)
  expect(canonicalConfig.startsWith(realFixtureHome + path.sep)).toBe(true)
  expect(configGetConfigPath()).toBe(configPath)
  expect(fs.realpathSync(configGetConfigPath())).toBe(canonicalConfig)
  const originalExit = process.exit
  let exited = false
  process.exit = ((code?: number) => { exited = true; throw Object.assign(new Error('EXIT'), { code }) }) as typeof process.exit
  try {
    expect(() => loadConfig()).toThrow('EXIT')
  } finally {
    process.exit = originalExit
  }
  expect(exited).toBe(true)
  expect(boundary.state.unexpectedSubprocessCalls).toEqual([])
  expect(boundary.state.unexpectedNetworkCalls).toEqual([])
  completedTestCount++
})
