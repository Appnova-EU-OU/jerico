import { afterAll, describe, expect, test, mock } from 'bun:test'
// Snapshot before mocking so the real modules can be restored for later files in this bun process.
const realBackgroundAuth = { ...require('../usage/background-auth.js') }
const realRefresher = { ...require('../usage/refresher.js') }
let state = 'not_authorized'
let age: number | null = null
let fetchedAt: number | null = null
mock.module('../usage/background-auth.js', () => ({ backgroundAuthStatus: () => state, backgroundSampleAge: () => age }))
mock.module('../usage/refresher.js', () => ({ usageForHealth: () => [{ agent: 'claude', fetchedAt }] }))
afterAll(() => {
  mock.module('../usage/background-auth.js', () => ({ ...realBackgroundAuth, default: realBackgroundAuth }))
  mock.module('../usage/refresher.js', () => ({ ...realRefresher, default: realRefresher }))
})
const { quotaReadiness } = await import('../usage/readiness.js')
describe('cache-only readiness projection', () => {
  test('allows only known authorization states and sanitized cache facts', () => {
    for (const status of ['not_authorized','authorized','expired','evicted:home_changed','evicted:source_changed','evicted:rejected','evicted:disabled']) {
      state = status; age = 25; fetchedAt = 1
      expect(quotaReadiness()).toEqual({ authorization: status, sampleAgeMs: 25, sampleAvailable: true })
    }
    state = 'unexpected secret'; expect(quotaReadiness()).toBeNull()
    state = 'authorized'; age = Infinity; fetchedAt = null
    expect(quotaReadiness()).toEqual({ authorization: 'authorized', sampleAgeMs: null, sampleAvailable: false })
  })
})
