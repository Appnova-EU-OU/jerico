import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const buildDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'build')
const SCRIPT = path.join(buildDir, 'stop-install-daemons.ps1')

test('the installer never widens to an image-name kill and ships the helper', () => {
  const nsh = readFileSync(path.join(buildDir, 'installer.nsh'), 'utf8').replace(/\r\n/g, '\n')
  assert.doesNotMatch(nsh, /\/IM\b/)
  assert.doesNotMatch(nsh, /^\s*nsExec::[^\n]*taskkill/m)
  assert.match(nsh, /File "\/oname=\$PLUGINSDIR\\stop-install-daemons\.ps1" "\$\{BUILD_RESOURCES_DIR\}\\stop-install-daemons\.ps1"/)
  assert.match(nsh, /-ExePath "\$INSTDIR\\resources\\bridge-agent\.exe"/)
  assert.doesNotMatch(nsh, /nothing was changed/)
  assert.match(nsh, /MessageBox MB_OK\|MB_ICONSTOP[^\n]*\n\s*SetErrorLevel 2\n\s*Abort/)
  assert.doesNotMatch(nsh.split('\n').filter((line) => line.trim().startsWith('MessageBox')).join(), /\/SD/)
  const ps1 = readFileSync(SCRIPT, 'utf8')
  assert.doesNotMatch(ps1.split('\n').filter((line) => !line.trim().startsWith('#') && !line.includes('Never /IM')).join('\n'), /\/IM\b/)
})
