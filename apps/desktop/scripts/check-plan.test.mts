import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planCheck } from '../src/main/utils/check-plan.ts'

test('user check while a background check is in flight still opens the window and starts no second check', () => {
  assert.deepEqual(planCheck(true, true), { startCheck: false, openWindow: true })
})
test('user check with nothing running opens the window and checks', () => {
  assert.deepEqual(planCheck(false, true), { startCheck: true, openWindow: true })
})
test('background check stays silent', () => {
  assert.deepEqual(planCheck(false, false), { startCheck: true, openWindow: false })
  assert.deepEqual(planCheck(true, false), { startCheck: false, openWindow: false })
})
