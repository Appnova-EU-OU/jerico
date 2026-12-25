import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const { transformSync } = require('esbuild')
const source = readFileSync(new URL('./probe-pty.ts', import.meta.url), 'utf8')
const compiled = transformSync(source, { loader: 'ts', format: 'cjs' }).code

async function probe(platform, scenario, spawnError = false) {
  const state = { kills: 0, writes: [], logs: [], json: '', exit: undefined }
  let timer
  let dataHandler
  let exitHandler
  const proc = {
    onData(fn) { dataHandler = fn },
    onExit(fn) { exitHandler = fn },
    write(value) {
      state.writes.push(value)
      queueMicrotask(() => scenario({ state, data: dataHandler, exit: exitHandler, timeout: () => timer() }))
    },
    kill() { state.kills++ },
  }
  const exports = {}
  const context = {
    exports, module: { exports },
    require(name) {
      if (name === '../pty/spawn-helper-patch.js') return { setupSpawnHelper() {} }
      if (name === '../pty/spawn-helper-health.js') return { PROBE_SHELL: 'shell' }
      if (name === 'node-pty') return { spawn(_shell, args) { if (spawnError) throw new Error('spawn failed'); state.args = args; return proc } }
      throw new Error(`Unexpected require: ${name}`)
    },
    process: { platform, arch: 'x64', env: {}, stdout: { write: value => { state.json += value } }, exit: value => { state.exit = value } },
    console: { error: value => state.logs.push(value) },
    setTimeout(fn) { timer = fn; return 1 }, clearTimeout() {},
  }
  vm.runInNewContext(compiled, context)
  await context.module.exports.runProbePty()
  state.result = JSON.parse(state.json)
  return state
}

test('Windows requires a complete output line and waits for natural exit', async () => {
  const state = await probe('win32', ({ state, data, exit }) => {
    data('C:\\>echo PROBE_OK&exit /b 0\r\n')
    assert.equal(state.kills, 0)
    assert.equal(state.logs.some(line => line.includes('marker received')), false)
    data('\u001b[32mPROBE_')
    data('OK\u001b[0m\r\n')
    assert.equal(state.kills, 0)
    exit({ exitCode: 0 })
  })
  assert.deepEqual(Array.from(state.args), ['/d', '/q'])
  assert.equal(state.writes[0], 'echo PROBE_OK&exit /b 0\r')
  assert.equal(state.exit, 0)
  assert.equal(state.result.ok, true)
})

test('Windows rejects echoed input alone and nonzero exit after marker', async () => {
  const missing = await probe('win32', ({ data, exit }) => { data('echo PROBE_OK&exit /b 0\r\n'); exit({ exitCode: 0 }) })
  assert.equal(missing.exit, 1)
  assert.match(missing.result.ptySpawnError, /before receiving PROBE_OK/)
  const wrong = await probe('win32', ({ data, exit }) => { data('PROBE_OK\r\n'); exit({ exitCode: 7 }) })
  assert.equal(wrong.exit, 1)
  assert.match(wrong.result.ptySpawnError, /code 7/)
})

test('Windows times out even after marker when shell does not exit', async () => {
  const state = await probe('win32', ({ data, timeout }) => { data('PROBE_OK\r\n'); timeout() })
  assert.equal(state.exit, 1)
  assert.equal(state.result.timeout, true)
  assert.equal(state.kills, 1)
})

test('Unix retains marker-triggered termination', async () => {
  const state = await probe('darwin', ({ data, exit }) => { data('echo PROBE_OK\r\n'); exit({ exitCode: 1 }) })
  assert.equal(state.exit, 0)
  assert.equal(state.kills, 1)
  assert.equal(state.writes[0], 'echo PROBE_OK\n')
})

test('Windows reports startup failure', async () => {
  const state = await probe('win32', () => {}, true)
  assert.equal(state.exit, 1)
  assert.match(state.result.ptySpawnError, /spawn failed/)
})
