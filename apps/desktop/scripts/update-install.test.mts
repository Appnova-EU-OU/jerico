import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createInstallGate, parseImageHolders, runGuardedInstall, stopDaemonForQuit, stopDaemonVerified, type StopResult } from '../src/main/utils/update-install.ts'

const OK: StopResult = { code: 0, stdout: '[bridge] stop.ok — stopped', stderr: '' }
const EXE = 'C:\\Users\\user\\AppData\\Local\\Programs\\jerico\\resources\\bridge-agent.exe'

function installHarness(beforeInstall: () => Promise<unknown>, hookTimeoutMs?: number) {
  const events: string[] = []
  let requested = false
  const run = () => runGuardedInstall({
    beforeInstall,
    quitAndInstall: () => { events.push('quitAndInstall') },
    setInstallRequested: (value) => { requested = value; events.push(`requested=${value}`) },
    setAutoInstallOnQuit: (value) => { events.push(`auto=${value}`) },
    onBlocked: (message) => { events.push(`blocked: ${message}`) },
    hookTimeoutMs,
  })
  return { events, run, requested: () => requested }
}

function proof(over: Partial<Parameters<typeof stopDaemonVerified>[0]> = {}) {
  let clock = 0
  return {
    stop: async () => OK,
    stillAnswering: async () => false,
    imageHolders: async () => [] as number[],
    releaseBudgetMs: 1000,
    pollMs: 100,
    now: () => clock,
    sleep: async (ms: number) => { clock += ms },
    ...over,
  }
}

test('success: request and auto-install turn on only after the proof, right before quitAndInstall', async () => {
  const h = installHarness(async () => OK)
  assert.equal(await h.run(), true)
  assert.deepEqual(h.events, ['auto=false', 'requested=true', 'auto=true', 'quitAndInstall'])
  assert.equal(h.requested(), true)
})

test('rejected hook: quitAndInstall is unreachable and the request rolls back', async () => {
  const h = installHarness(async () => { throw new Error('stop failed') })
  assert.equal(await h.run(), false)
  assert.ok(!h.events.includes('quitAndInstall'))
  assert.equal(h.requested(), false)
  assert.ok(h.events.includes('blocked: stop failed'))
})

test('a hook that throws synchronously is handled the same way', async () => {
  const h = installHarness(() => { throw new Error('sync') })
  assert.equal(await h.run(), false)
  assert.ok(!h.events.includes('quitAndInstall'))
  assert.equal(h.requested(), false)
})

test('hung hook: times out, never installs, and rolls back', async () => {
  const h = installHarness(() => new Promise(() => {}), 20)
  assert.equal(await h.run(), false)
  assert.ok(!h.events.includes('quitAndInstall'))
  assert.equal(h.requested(), false)
  assert.match(h.events.at(-1)!, /did not finish/)
})

test('a throwing quitAndInstall rolls back and is reported, not left unhandled', async () => {
  const events: string[] = []
  let requested = false
  let auto = true
  const installed = await runGuardedInstall({
    beforeInstall: async () => OK,
    quitAndInstall: () => { throw new Error('no installer') },
    setInstallRequested: (value) => { requested = value },
    setAutoInstallOnQuit: (value) => { auto = value },
    onBlocked: (message) => { events.push(message) },
  })
  assert.equal(installed, false)
  assert.equal(requested, false)
  assert.equal(auto, false, 'auto-install was on for the quitAndInstall that threw, so the rollback has to turn it off')
  assert.deepEqual(events, ['no installer'])
})

test('retry works: a failed attempt followed by a good one installs', async () => {
  let attempt = 0
  const h = installHarness(async () => { if (++attempt === 1) throw new Error('first') })
  assert.equal(await h.run(), false)
  assert.equal(await h.run(), true)
  assert.equal(h.events.filter((event) => event === 'quitAndInstall').length, 1)
  assert.equal(h.requested(), true)
})

test('nonzero stop result rejects with the CLI reason', async () => {
  await assert.rejects(
    stopDaemonVerified(proof({ stop: async () => ({ code: 1, stdout: '', stderr: '[bridge] stop.failed — daemon did not exit\n' }) })),
    /exit 1\): \[bridge\] stop\.failed — daemon did not exit/,
  )
})

test('a stop killed by its timeout (null code) rejects', async () => {
  await assert.rejects(stopDaemonVerified(proof({ stop: async () => ({ code: null, stdout: '', stderr: '' }) })), /exit timeout/)
})

test('rejected stop stays rejected', async () => {
  await assert.rejects(stopDaemonVerified(proof({ stop: async () => { throw new Error('spawn ENOENT') } })), /ENOENT/)
})

test('exit 0 with the daemon still answering is not a stop', async () => {
  await assert.rejects(stopDaemonVerified(proof({ stillAnswering: async () => true })), /still answering/)
})

test('exit 0 with a process holding the image is not a stop, and names it', async () => {
  await assert.rejects(stopDaemonVerified(proof({ imageHolders: async () => [4242] })), /PID 4242/)
})

test('an unreadable inventory is unverified, so it rejects', async () => {
  await assert.rejects(stopDaemonVerified(proof({ imageHolders: async () => { throw new Error('CIM unavailable') } })), /CIM unavailable/)
})

test('a daemon that releases within the budget passes', async () => {
  let polls = 0
  await stopDaemonVerified(proof({ imageHolders: async () => (++polls < 3 ? [7] : []) }))
  assert.equal(polls, 3)
})

test('holders are matched on the exact image path, case-insensitively', () => {
  const output = [
    `100\t${EXE}`,
    `200\tD:\\other\\resources\\bridge-agent.exe`,
    '300\t',
    `400\t${EXE.toUpperCase()}`,
    '',
  ].join('\r\n')
  assert.deepEqual(parseImageHolders(output, EXE), [100, 400])
})

test('a garbled inventory throws rather than reading as nothing running', () => {
  assert.throws(() => parseImageHolders('Access denied', EXE), /unreadable process inventory/)
})

test('macOS path is unchanged: the guard sits behind the win32 branch, and quitAndInstall stays synchronous', () => {
  const updater = readFileSync(new URL('../src/main/updater.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const body = updater.slice(updater.indexOf('function quitAndInstallNow()'), updater.indexOf('/** An update has finished downloading'))
  const guard = body.indexOf("process.platform === 'win32' && beforeInstallHook")
  const guarded = body.indexOf('installGate.start(')
  assert.ok(guard !== -1 && guard < guarded)
  assert.match(body, /return installGate\.start\(\)\n  }\n  installRequested = true\n[^\n]*\n  autoUpdater\.quitAndInstall\(true, true\)\n}/)
  assert.doesNotMatch(body, /installing anyway/)
})

test('macOS keeps autoInstallOnAppQuit: each place that sets it true applies to every non-Windows platform', () => {
  const updater = readFileSync(new URL('../src/main/updater.ts', import.meta.url), 'utf8')
  const setters = updater.split(/\r?\n/).filter((line) => /autoInstallOnAppQuit = true/.test(line)).map((line) => line.trim())
  assert.deepEqual(setters, [
    "if (process.platform !== 'win32') autoUpdater.autoInstallOnAppQuit = true",
    "if (process.platform !== 'win32' || installGate.mayInstallOnQuit()) autoUpdater.autoInstallOnAppQuit = true",
    "if (process.platform !== 'win32') autoUpdater.autoInstallOnAppQuit = true",
  ])
})

test('before-quit order: the real-install branch returns, then the cancel, then the ordinary shutdown', () => {
  const index = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const handler = index.slice(index.indexOf("app.on('before-quit'"), index.indexOf("app.on('activate'"))
  const positions = [
    handler.indexOf('if (isInstallingUpdate()) {'),
    handler.indexOf('void lifecycle.stop()\n      return\n    }'),
    handler.indexOf('cancelInstallForQuit()'),
    handler.indexOf('event.preventDefault()'),
    handler.indexOf('quitting = true'),
  ]
  assert.ok(positions.every((position) => position !== -1), `missing a step: ${positions}`)
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), `out of order: ${positions}`)
  assert.equal(handler.split('cancelInstallForQuit()').length, 2, 'exactly one cancel')
})

test('doQuitShutdown: the win32 stop refuses install-on-quit and returns before the macOS stop, which is unchanged', () => {
  const index = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const body = index.slice(index.indexOf('async function doQuitShutdown('), index.indexOf('try {\n  main()'))
  const win32 = body.indexOf("if (process.platform === 'win32') {\n    await stopDaemonForQuit(() => lc.shutdownForQuit(), disableInstallOnQuit)\n    return true\n  }")
  const mac = body.indexOf(`  try {
    const stopPromise = lc.shutdownForQuit()
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, 8000))
    await Promise.race([stopPromise, timeout])
  } catch {`)
  assert.ok(win32 !== -1 && mac !== -1 && win32 < mac)
})

test('an updater error reaches the gate before anything is decided from the phase', () => {
  const updater = readFileSync(new URL('../src/main/updater.ts', import.meta.url), 'utf8')
  const failIfInvoking = updater.indexOf('installGate.failIfInvoking(err.message)')
  const phaseDecision = updater.indexOf('shouldFailDownload(activePhase)')
  assert.ok(failIfInvoking !== -1 && failIfInvoking < phaseDecision)
})

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

// The real electron-updater quit handler, because that is what bypassed the guard. Only the app
// adapter and the installer launch are fake. Importing it needs no running Electron.
function realUpdaterHarness(beforeInstall: () => Promise<unknown>, hookTimeoutMs?: number) {
  const require = createRequire(new URL('../package.json', import.meta.url))
  const { BaseUpdater } = require('electron-updater/out/BaseUpdater.js')
  const events: string[] = []
  const quitHandlers: Array<(code: number) => void> = []
  const app = { version: '1.0.0', name: 'jerico-test', isPackaged: false, onQuit: (h: (code: number) => void) => { quitHandlers.push(h) } }
  class FakeNsis extends BaseUpdater {
    doInstall() { events.push('installer started'); return true }
  }
  const updater = new FakeNsis(null, app)
  updater.logger = null
  updater.autoInstallOnAppQuit = true
  updater.downloadedUpdateHelper = { file: 'setup.exe', downloadedFileInfo: {} }
  updater.addQuitHandler()
  let requested = false
  const gate = createInstallGate({
    beforeInstall,
    // BaseUpdater.quitAndInstall minus its setImmediate(app.quit), which needs a real Electron.
    quitAndInstall: () => {
      events.push(`quitAndInstall auto=${updater.autoInstallOnAppQuit}`)
      if (!updater.install(true, true)) updater.quitAndInstallCalled = false
    },
    setInstallRequested: (value) => { requested = value },
    setAutoInstallOnQuit: (value) => { updater.autoInstallOnAppQuit = value },
    onBlocked: (message) => { events.push(`blocked: ${message}`) },
    onCancelled: () => { events.push('cancelled') },
    hookTimeoutMs,
  })
  updater.on('error', (err: Error) => { gate.failIfInvoking(err.message) })
  return {
    updater, gate, events,
    requested: () => requested,
    plainQuit: () => { for (const handler of quitHandlers) handler(0) },
    installed: () => events.includes('installer started'),
  }
}

test('real quit handler: without the gate a staged update installs on a plain Quit', () => {
  const h = realUpdaterHarness(async () => OK)
  h.plainQuit()
  assert.ok(h.installed(), 'if this fails the tests below prove nothing')
})

test('blocked install: autoInstallOnAppQuit stays false and a later Quit installs nothing', async () => {
  const h = realUpdaterHarness(async () => { throw new Error('PID 4242 holds the image') })
  await h.gate.start()
  assert.equal(h.updater.autoInstallOnAppQuit, false)
  assert.equal(h.requested(), false)
  assert.equal(h.gate.mayInstallOnQuit(), false)
  h.plainQuit()
  assert.equal(h.installed(), false)
  assert.ok(h.events.includes('blocked: PID 4242 holds the image'))
})

test('hung stop: autoInstallOnAppQuit stays false and a later Quit installs nothing', async () => {
  const h = realUpdaterHarness(() => new Promise(() => {}), 20)
  await h.gate.start()
  assert.equal(h.updater.autoInstallOnAppQuit, false)
  h.plainQuit()
  assert.equal(h.installed(), false)
})

test('retry: auto-install turns on only right before quitAndInstall', async () => {
  let attempt = 0
  let autoDuringHook: boolean | null = null
  const h = realUpdaterHarness(async () => {
    autoDuringHook = h.updater.autoInstallOnAppQuit
    if (++attempt === 1) throw new Error('first')
  })
  await h.gate.start()
  assert.equal(h.updater.autoInstallOnAppQuit, false)
  await h.gate.start()
  assert.equal(autoDuringHook, false)
  assert.ok(h.events.includes('quitAndInstall auto=true'))
  assert.equal(h.events.filter((event) => event === 'installer started').length, 1)
  assert.equal(h.gate.mayInstallOnQuit(), true)
  assert.equal(h.requested(), true)
})

test('Quit during the stop: nothing installs on that quit, nor when the stop later finishes', async () => {
  let finishStop = () => {}
  const h = realUpdaterHarness(() => new Promise<void>((resolve) => { finishStop = resolve }), 5_000)
  const attempt = h.gate.start()
  assert.equal(h.updater.autoInstallOnAppQuit, false, 'off from the first moment of the attempt')
  assert.equal(h.requested(), false, 'isInstallingUpdate stays false, so before-quit keeps the panel prompt')
  assert.equal(h.gate.mayInstallOnQuit(), false)
  h.gate.cancelForQuit()
  h.plainQuit()
  assert.equal(h.installed(), false)
  await tick()
  finishStop()
  await attempt
  assert.equal(h.installed(), false)
  assert.ok(!h.events.some((event) => event.startsWith('quitAndInstall')))
  assert.deepEqual(h.events, ['cancelled'])
  assert.equal(h.updater.autoInstallOnAppQuit, false)
  assert.equal(h.gate.mayInstallOnQuit(), false, 'cancel records blocked, or a later download would turn install-on-quit back on')
})

test('a stop that fails after Quit is reported as cancelled, not as a block that opens a window', async () => {
  let failStop = (_: Error) => {}
  const h = realUpdaterHarness(() => new Promise<void>((_, reject) => { failStop = reject }), 5_000)
  const attempt = h.gate.start()
  h.gate.cancelForQuit()
  await tick()
  failStop(new Error('stop failed'))
  await attempt
  assert.deepEqual(h.events, ['cancelled'])
})

test('Restart after a cancelled Quit is a new attempt, and it installs', async () => {
  let attempts = 0
  let finishStop = () => {}
  const h = realUpdaterHarness(() => new Promise<void>((resolve) => { attempts++; finishStop = resolve }))
  const first = h.gate.start()
  h.gate.cancelForQuit()
  await tick()
  finishStop()
  await first
  assert.equal(h.installed(), false)
  const second = h.gate.start()
  await tick()
  finishStop()
  await second
  assert.equal(attempts, 2)
  assert.equal(h.installed(), true)
})

test('a second click joins the attempt', async () => {
  let stops = 0
  const h = realUpdaterHarness(async () => { stops++ })
  await Promise.all([h.gate.start(), h.gate.start()])
  assert.equal(stops, 1)
  assert.equal(h.events.filter((event) => event === 'installer started').length, 1)
})

test('the real "no installer path" error rolls back and a retry can still install', async () => {
  const h = realUpdaterHarness(async () => OK)
  const file = h.updater.downloadedUpdateHelper
  h.updater.downloadedUpdateHelper = null
  await h.gate.start()
  assert.ok(h.events.some((event) => /^blocked: No update filepath/.test(event)))
  assert.equal(h.requested(), false)
  assert.equal(h.updater.autoInstallOnAppQuit, false)
  assert.equal(h.gate.mayInstallOnQuit(), false)
  h.updater.downloadedUpdateHelper = file
  h.plainQuit()
  assert.equal(h.installed(), false)
  await h.gate.start()
  assert.equal(h.installed(), true)
})

const failedStops: Array<[string, () => Promise<StopResult>]> = [
  ['rejected', async () => { throw new Error('spawn ENOENT') }],
  ['thrown synchronously', () => { throw new Error('sync') }],
  ['nonzero exit', async () => ({ code: 1, stdout: '', stderr: 'stop.failed' })],
  ['null exit (killed by its timeout)', async () => ({ code: null, stdout: '', stderr: '' })],
  ['past the budget', () => new Promise<StopResult>(() => {})],
]
for (const [name, stop] of failedStops) {
  test(`plain Quit, stop ${name}: resolves false, the flag goes off, and the quit installs nothing`, async () => {
    const h = realUpdaterHarness(async () => OK)
    assert.equal(h.updater.autoInstallOnAppQuit, true, 'on from the download')
    assert.equal(await stopDaemonForQuit(stop, () => h.gate.disableInstallOnQuit(), 20), false)
    assert.equal(h.updater.autoInstallOnAppQuit, false)
    assert.equal(h.gate.mayInstallOnQuit(), false, 'a later download must not turn it back on')
    h.plainQuit()
    assert.equal(h.installed(), false)
  })
}

test('plain Quit, stop exits 0: nothing changes, and the staged update installs as it did', async () => {
  const h = realUpdaterHarness(async () => OK)
  let unproven = 0
  assert.equal(await stopDaemonForQuit(async () => OK, () => { unproven++; h.gate.disableInstallOnQuit() }, 1000), true)
  assert.equal(unproven, 0)
  assert.equal(h.updater.autoInstallOnAppQuit, true)
  assert.equal(h.gate.mayInstallOnQuit(), true)
  h.plainQuit()
  assert.equal(h.installed(), true)
})

test('a stop that exits 0 after the budget is still unproven', async () => {
  const h = realUpdaterHarness(async () => OK)
  const late = () => new Promise<StopResult>((resolve) => setTimeout(() => resolve(OK), 60))
  assert.equal(await stopDaemonForQuit(late, () => h.gate.disableInstallOnQuit(), 10), false)
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(h.updater.autoInstallOnAppQuit, false)
})

test('explicit Restart after a refused quit still works', async () => {
  const h = realUpdaterHarness(async () => OK)
  h.gate.disableInstallOnQuit()
  await h.gate.start()
  assert.ok(h.events.includes('quitAndInstall auto=true'))
  assert.equal(h.installed(), true)
})

test('an error outside quitAndInstall is not an install failure', () => {
  const h = realUpdaterHarness(async () => OK)
  assert.equal(h.gate.failIfInvoking('feed unreachable'), false)
  assert.equal(h.updater.autoInstallOnAppQuit, true)
})

test('the registered hook goes through the verified stop', () => {
  const index = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
  assert.match(index, /setBeforeInstallHook\(\(\) => stopDaemonVerified\(/)
  assert.doesNotMatch(index, /setBeforeInstallHook\(\(\) => lifecycle!\.stop\(\)\)/)
})
