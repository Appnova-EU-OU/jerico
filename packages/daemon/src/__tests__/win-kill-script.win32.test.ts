// PR #773 round 3 item 7: the force-kill helper must not print `verified` when the reaped killer is still alive.
import { expect, test } from 'bun:test'
import { winDaemonProcessScript } from '../commands/win-lifecycle.js'

test('termination script throws when taskkill outlives its reap window', () => {
  const script = winDaemonProcessScript(4242, '133000000000000000')!
  const reap = script.indexOf('WaitForExit(2000)')
  expect(reap).toBeGreaterThan(-1)
  // The reap result must feed a throw, not be discarded, and must come before the `verified` marker.
  expect(script).not.toContain('$null = $killer.WaitForExit(2000)')
  expect(script).toMatch(/if \(-not \$killer\.WaitForExit\(2000\)\) \{ throw /)
  expect(script.indexOf("'verified'")).toBeGreaterThan(reap)
})

test('query-only script has no kill path and invalid input yields null', () => {
  expect(winDaemonProcessScript(4242)).not.toContain('taskkill')
  expect(winDaemonProcessScript(0)).toBeNull()
  expect(winDaemonProcessScript(4242, 'not-a-filetime')).toBeNull()
})
