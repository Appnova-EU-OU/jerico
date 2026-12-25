import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectSidecar, writeSidecar, powerShellDpapiProvider as provider } from '@jerico/shared/windows-token'
import { loadConfig, mergeSettings, saveConfig } from '../config.js'
import { getConfigPath } from '../profile.js'
import { deleteAllTokens, deleteToken, getToken, hasToken, setToken } from '../token-store.js'

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const root = fileURLToPath(new URL('../../../../test-results/', import.meta.url))
const envKeys = ['HOME', 'BRIDGE_PROFILE', 'JERICO_ISOLATED_HARNESS', 'JERICO_HARNESS_FILE_TOKEN_STORE']
let originalEnv: (string | undefined)[]
export let home: string
export const server = 'ws://localhost:3100/ws/daemon'

export function setPlatform(value: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { ...platform, value })
}

export function sidecar(): string {
  return path.join(path.dirname(getConfigPath()), 'token.dpapi.json')
}

export function legacy(): string {
  return path.join(home, '.bridge', 'config.json')
}

export function write(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 })
}

export function read(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

const realProvider = { ...provider }

export function fakeProtect(token: Buffer, entropy: Buffer): Buffer {
  return Buffer.concat([entropy, Buffer.from([0]), token]).reverse()
}

export function fakeUnprotect(ciphertext: Buffer, entropy: Buffer): Buffer {
  const decoded = Buffer.from(ciphertext).reverse()
  const prefix = Buffer.concat([entropy, Buffer.from([0])])
  if (!decoded.subarray(0, prefix.length).equals(prefix)) throw new Error('wrong entropy')
  return decoded.subarray(prefix.length)
}

export function registerTokenFixture(): void {
beforeEach(() => {
  fs.mkdirSync(root, { recursive: true })
  home = fs.mkdtempSync(path.join(root, 'windows-token-'))
  originalEnv = envKeys.map((key) => process.env[key])
  process.env.HOME = home
  delete process.env.BRIDGE_PROFILE
  setPlatform('win32')
  Object.assign(provider, { protect: fakeProtect, unprotect: fakeUnprotect })
})

afterEach(() => {
  Object.assign(provider, realProvider)
  Object.defineProperty(process, 'platform', platform)
  envKeys.forEach((key, i) => {
    const previous = originalEnv[i]
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  })
  fs.rmSync(home, { recursive: true, force: true })
})

}
