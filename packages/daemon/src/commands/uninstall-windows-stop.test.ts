import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const fixture = mkdtempSync(path.join(process.cwd(), 'uninstall-stop-test-'))
const oldHome = process.env.HOME
const oldProfile = process.env.BRIDGE_PROFILE
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const originalExit = process.exit
const originalGetuid = process.getuid
process.env.HOME = fixture
process.env.BRIDGE_PROFILE = 'isolated'
Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
process.getuid = () => 1000
process.exit = ((code?: number) => { throw new Error(`exit:${code}`) }) as typeof process.exit
let tokenDeletes = 0
// Injected seams, not process-global mock.module: those leak into every other test file in a shared bun process.
const deps = {
  winStopDaemon: () => ({ ok: false, reason: 'still running' }),
  deleteToken: () => { tokenDeletes++; return { file: { status: 'deleted' }, keychain: 'deleted' } },
  deleteAllTokens: () => { tokenDeletes++; return { status: 'deleted', failedCount: 0 } },
} as unknown as import('./uninstall.js').UninstallDeps
const { runUninstall } = await import('./uninstall.js')
afterAll(() => {
  process.env.HOME = oldHome
  if (oldProfile === undefined) delete process.env.BRIDGE_PROFILE; else process.env.BRIDGE_PROFILE = oldProfile
  Object.defineProperty(process, 'platform', platform)
  process.exit = originalExit
  process.getuid = originalGetuid
  rmSync(fixture, { recursive: true, force: true })
})
test('Windows stop failure leaves files and tokens intact and exits with error', async () => {
  const dir = path.join(fixture, '.jerico', 'profiles', 'isolated')
  mkdirSync(dir, { recursive: true })
  const config = path.join(dir, 'settings.json')
  writeFileSync(config, '{}')
  const messages: string[] = []
  const originalError = console.error
  console.error = (...args: unknown[]) => { messages.push(args.map(String).join(' ')) }
  try { await expect(runUninstall({ force: true }, deps)).rejects.toThrow('exit:1') } finally { console.error = originalError }
  expect(messages.join(' ')).toContain('--force does not override')
  expect(existsSync(config)).toBe(true)
  expect(tokenDeletes).toBe(0)
})
