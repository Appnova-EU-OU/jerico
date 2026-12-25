import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isSetupComplete } from '../../../../apps/desktop/src/main/setup-check.ts'
import { getConfigPath } from '../../../../apps/desktop/src/main/utils/profile.ts'

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const previousProfile = process.env.BRIDGE_PROFILE
const root = fileURLToPath(new URL('../../../../test-results/', import.meta.url))
const previousHome = process.env.HOME
let home: string
let settings: string
let sidecar: string

beforeEach(() => {
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  fs.mkdirSync(root, { recursive: true })
  home = fs.mkdtempSync(path.join(root, 'windows-token-setup-'))
  process.env.HOME = home
  process.env.BRIDGE_PROFILE = 'setup'
  settings = getConfigPath()
  sidecar = path.join(path.dirname(settings), 'token.dpapi.json')
  fs.mkdirSync(path.dirname(settings), { recursive: true })
})

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  if (previousHome === undefined) delete process.env.HOME
  else process.env.HOME = previousHome
  Object.defineProperty(process, 'platform', platform)
  if (previousProfile === undefined) delete process.env.BRIDGE_PROFILE
  else process.env.BRIDGE_PROFILE = previousProfile
})

const server = 'ws://localhost:3100/ws/daemon'

test('Windows setup accepts a matching envelope without decrypting it', () => {
  fs.writeFileSync(settings, JSON.stringify({ server }))
  fs.writeFileSync(sidecar, JSON.stringify({
    v: 1, provider: 'windows-dpapi', scope: 'CurrentUser',
    profileKey: `named:${process.env.BRIDGE_PROFILE}`, ciphertext: 'Zg==',
  }))
  expect(isSetupComplete()).toBe(true)
})

test('Windows setup consults plaintext only while the sidecar is absent', () => {
  fs.writeFileSync(settings, JSON.stringify({ server, token: 'legacy' }))
  expect(isSetupComplete()).toBe(true)
  fs.writeFileSync(sidecar, '{malformed')
  expect(isSetupComplete()).toBe(false)
})
