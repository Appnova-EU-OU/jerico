import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync(new URL('../src/renderer/src/routes/Auth.svelte', import.meta.url), 'utf8')
const branches = source.match(/\{#if isWindows\}([\s\S]*?)\{:else\}([\s\S]*?)\{\/if\}/)
test('Windows and macOS auth copy disclose same-user access', () => {
  assert.ok(branches)
  assert.match(branches[1], /Windows Data Protection \(DPAPI\)/)
  assert.match(branches[1], /Processes running as your Windows user can read or replace it\./)
  assert.match(branches[2], /macOS Keychain/)
  assert.match(branches[2], /Processes running as your macOS user can read or replace it\./)
})
