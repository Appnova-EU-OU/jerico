// Microsoft Store (process.windowsStore) gating. The real updater.ts is bundled against
// recording stubs, so "no updater under the Store" is observed, not read from the source.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { getLoginItem, isStoreBuild, setLoginItem } from '../src/main/utils/store-build.ts'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('only a Windows process with package identity is a Store build', () => {
  assert.equal(isStoreBuild({ platform: 'win32', windowsStore: true }), true)
  assert.equal(isStoreBuild({ platform: 'win32' }), false)
  assert.equal(isStoreBuild({ platform: 'win32', windowsStore: false }), false)
  // macOS App Store builds set process.mas, not windowsStore; the platform check holds either way.
  assert.equal(isStoreBuild({ platform: 'darwin', windowsStore: true }), false)
  assert.equal(isStoreBuild({ platform: 'darwin' }), false)
})

function fakeLoginApp() {
  const calls: string[] = []
  let on = false
  return {
    calls,
    setLoginItemSettings(s: { openAtLogin: boolean }) { calls.push(`set=${s.openAtLogin}`); on = s.openAtLogin },
    getLoginItemSettings() { calls.push('get'); return { openAtLogin: on } },
  }
}

test('Store build: login item is never written or read, and never claimed', () => {
  const app = fakeLoginApp()
  assert.deepEqual(setLoginItem(app, true, true), { didStick: false })
  assert.deepEqual(setLoginItem(app, false, true), { didStick: false })
  assert.equal(getLoginItem(app, true), false)
  assert.deepEqual(app.calls, [])
})

test('other builds: login item behaves as before', () => {
  const app = fakeLoginApp()
  assert.deepEqual(setLoginItem(app, true, false), { didStick: true })
  assert.equal(getLoginItem(app, false), true)
  assert.deepEqual(app.calls, ['set=true', 'get', 'get'])
})

// ── updater.ts ────────────────────────────────────────────────────────────────

const ELECTRON_STUB = `
const log = globalThis.__calls
export const app = { isPackaged: true, getVersion: () => '0.0.0', dock: undefined, once() {}, focus() {} }
export const ipcMain = { handle: (channel) => { log.push('ipc:' + channel) } }
export class BrowserWindow { constructor() { log.push('window') }
  isDestroyed() { return false } show() {}
  on() {} loadFile() { return Promise.resolve() } loadURL() { return Promise.resolve() } focus() {}
  webContents = { on() {}, send() {} } }
export class Notification { static isSupported() { return false } }
export const autoUpdater = { on: () => { log.push('nativeUpdater.on') } }
export const nativeTheme = { shouldUseDarkColors: true, on() {} }
export const screen = {}
export const shell = {}
export const dialog = {}
export const systemPreferences = {}
`

const UPDATER_STUB = `
const log = globalThis.__calls
export const autoUpdater = new Proxy({}, {
  get: (_t, key) => (...args) => { log.push('autoUpdater.' + String(key)); return Promise.resolve() },
  set: (_t, key) => { log.push('autoUpdater.' + String(key) + '='); return true },
})
`

let dir = ''
let bundle = ''
const calls: string[] = []
const timers: string[] = []

before(async () => {
  // esbuild comes with vite, which electron-vite already depends on.
  const fromElectronVite = createRequire(createRequire(path.join(desktop, 'package.json')).resolve('electron-vite'))
  const esbuild = createRequire(fromElectronVite.resolve('vite'))('esbuild')
  dir = mkdtempSync(path.join(tmpdir(), 'jerico-store-test-'))
  writeFileSync(path.join(dir, 'electron.mjs'), ELECTRON_STUB)
  writeFileSync(path.join(dir, 'electron-updater.mjs'), UPDATER_STUB)
  bundle = path.join(dir, 'updater.mjs')
  await esbuild.build({
    entryPoints: [path.join(desktop, 'src/main/updater.ts')],
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    define: { __dirname: JSON.stringify('.') },
    logLevel: 'silent',
    alias: { electron: path.join(dir, 'electron.mjs'), 'electron-updater': path.join(dir, 'electron-updater.mjs') },
  })
})

after(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

/** Drive every public entry point of a fresh updater module under a given package identity. */
async function exercise(windowsStore: boolean): Promise<string[]> {
  ;(globalThis as Record<string, unknown>)['__calls'] = calls
  calls.length = 0
  timers.length = 0
  const real = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, platform: Object.getOwnPropertyDescriptor(process, 'platform')! }
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  Object.defineProperty(process, 'windowsStore', { value: windowsStore, configurable: true })
  try {
    const u = await import(`${pathToFileURL(bundle).href}?store=${windowsStore}`)
    u.setupUpdater()
    globalThis.setTimeout = ((_f: unknown, ms: number) => { timers.push(`timeout ${ms}`); return 0 }) as never
    globalThis.setInterval = ((_f: unknown, ms: number) => { timers.push(`interval ${ms}`); return 0 }) as never
    u.scheduleBackgroundChecks()
    globalThis.setTimeout = real.setTimeout
    globalThis.setInterval = real.setInterval
    u.checkForUpdates()
    u.openUpdateWindow()
    await u.downloadUpdate()
    u.installUpdate()
    u.disableInstallOnQuit()
    await new Promise((resolve) => setImmediate(resolve))
    return [...calls]
  } finally {
    globalThis.setTimeout = real.setTimeout
    globalThis.setInterval = real.setInterval
    Object.defineProperty(process, 'platform', real.platform)
    delete (process as unknown as Record<string, unknown>)['windowsStore']
  }
}

test('Store build: the updater sets up, schedules, checks, downloads and installs nothing', async () => {
  // app:version is not an updater channel; it stays registered.
  assert.deepEqual(await exercise(true), ['ipc:app:version'])
  assert.deepEqual(timers, [])
})

test('NSIS build: the same calls still reach the updater', async () => {
  const seen = await exercise(false)
  for (const expected of ['ipc:app:version', 'ipc:updater:check', 'ipc:updater:download', 'autoUpdater.setFeedURL', 'autoUpdater.on', 'autoUpdater.checkForUpdates']) {
    assert.ok(seen.includes(expected), `${expected} missing from ${seen.join(', ')}`)
  }
  assert.equal(seen.filter((c) => c === 'ipc:app:version').length, 1)
  assert.deepEqual(timers, ['timeout 10000', 'interval 21600000'])
})

// ── index.ts / tray / popover wiring ──────────────────────────────────────────
// index.ts runs the whole app on import, so these two guards are asserted from source.

test('index.ts skips protocol registration and the update deep link under the Store', () => {
  const source = readFileSync(path.join(desktop, 'src/main/index.ts'), 'utf8')
  assert.match(source, /if \(!isStoreBuild\(\)\) \{\s+if \(isDevApp/)
  // The only two calls (comments aside) are the ones inside that guard.
  assert.equal(source.match(/^\s+app\.setAsDefaultProtocolClient\(/gm)?.length, 2)
  assert.match(source, /parsed\.hostname === 'update' && isStoreBuild\(\)\) return/)
})

test('the popover footer offers the update screen only when the app updates itself', () => {
  assert.match(readFileSync(path.join(desktop, 'src/main/tray.ts'), 'utf8'), /updatesInApp: !isStoreBuild\(\)/)
  assert.match(readFileSync(path.join(desktop, 'src/renderer/src/routes/Popover.svelte'), 'utf8'),
    /\{#if state\.updatesInApp\}\s+<button[\s\S]{0,80}act\('updates'\)/)
})
