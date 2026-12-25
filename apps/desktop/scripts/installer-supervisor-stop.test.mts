import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const script = readFileSync(new URL('../build/stop-install-daemons.ps1', import.meta.url), 'utf8')

test('NSIS verifies and stops this image’s supervisors before gracefully stopping daemons', () => {
  assert.match(script, /function Select-Supervisors[\s\S]*?__supervise/)
  assert.match(script, /function Request-SupervisorStop[\s\S]*?supervisor\.json[\s\S]*?supervisor\.stop[\s\S]*?nonce/)
  const flow = script.slice(script.indexOf("$owned = @(Select-Owned (Get-Inventory 'initial'))"))
  assert.match(flow, /Select-Supervisors[\s\S]*?Request-SupervisorStop[\s\S]*?Wait-OwnedGone 'afterSupervisorStop' 15[\s\S]*?Invoke-RevalidatedKills[\s\S]*?Wait-OwnedGone 'afterSupervisorKill'[\s\S]*?Invoke-GracefulStop/)
})
