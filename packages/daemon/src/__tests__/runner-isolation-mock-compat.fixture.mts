import { expect, mock, test } from 'bun:test'
import { createRequire } from 'node:module'

const realChildProcess = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process')
let spoofedSpawnSyncCalls = 0
const spoofedSpawnSync = () => {
  spoofedSpawnSyncCalls++
  return { status: 0, signal: null, stdout: Buffer.from('1 pass'), stderr: Buffer.from('') }
}
const childProcessMock = () => ({
  ...realChildProcess,
  spawnSync: spoofedSpawnSync,
  default: { ...realChildProcess, spawnSync: spoofedSpawnSync },
})

// Install the same inert spawnSync spoof used by ROOT before importing the
// actual parent runner. The former same-process module-mock suite is no longer
// imported here: its contamination is reproduced in an owned child by the
// runner's same-process spill test, and this fixture only proves the runner
// keeps native spawn bindings under a shared mock.
mock.module('node:child_process', childProcessMock)
await import('./runner-isolation.test.mts')
mock.module('node:child_process', childProcessMock)

// Runs after the parent's registered tests (declaration order), so the zero
// count covers every real child the runner spawned in this process.
test('real runner bypasses the child_process spawnSync spoof in a shared mock process', async () => {
  const mockedChildProcess = await import('node:child_process')
  expect(mockedChildProcess.spawnSync).toBe(spoofedSpawnSync)
  // The runner's children use the native Bun authority, which is not the spoof.
  expect(typeof Bun.spawnSync).toBe('function')
  expect(Bun.spawnSync as unknown).not.toBe(spoofedSpawnSync)
  expect(spoofedSpawnSyncCalls).toBe(0)
})
