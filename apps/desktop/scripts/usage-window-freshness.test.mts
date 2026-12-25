import test from 'node:test'
import assert from 'node:assert/strict'
import { isUsageWindowExpired, mostConstrainedWindow } from '../src/renderer/src/lib/usage-window-freshness.ts'

test('elapsed parent and scoped windows are expired, null reset remains usable', () => {
  const now = 1_000
  assert.equal(isUsageWindowExpired({ resetsAt: 999 }, now), true)
  assert.equal(isUsageWindowExpired({ resetsAt: 1_000 }, now), true)
  assert.equal(isUsageWindowExpired({ resetsAt: 1_001 }, now), false)
  assert.equal(isUsageWindowExpired({ resetsAt: null }, now), false)
})

test('ranking excludes elapsed windows and retains zero', () => {
  const expired = { usedPercent: 98, resetsAt: 999 }
  const live = { usedPercent: 23, resetsAt: 1001 }
  assert.equal(mostConstrainedWindow([expired, live], 1000), live)
  assert.equal(mostConstrainedWindow([expired], 1000), null)
  assert.equal(mostConstrainedWindow([{ usedPercent: 0, resetsAt: null }], 1000)?.usedPercent, 0)
})

test('a window with no reset needs a recent dated sample', () => {
  const window = { resetsAt: null, usedPercent: 0 }
  assert.equal(mostConstrainedWindow([window], 30_000_000, null), null)
  assert.equal(mostConstrainedWindow([window], 30_000_000, 1), null)
  assert.equal(mostConstrainedWindow([window], 30_000_000, 29_999_999), window)
})
