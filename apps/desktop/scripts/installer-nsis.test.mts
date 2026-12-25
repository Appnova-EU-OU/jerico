import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

test('electron-builder uses a bounded copy of the per-user install path', () => {
  const require = createRequire(import.meta.url)
  const builder = require.resolve('electron-builder/package.json')
  const lib = createRequire(builder).resolve('app-builder-lib/package.json')
  const template = readFileSync(path.join(path.dirname(lib), 'templates/nsis/multiUser.nsh'), 'utf8')
  assert.match(template, /KERNEL32::lstrcpynW/)
  assert.doesNotMatch(template, /&w\$\{NSIS_MAX_STRLEN\} \.s/)
})
