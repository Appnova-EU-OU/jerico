import { describe, expect, test } from 'bun:test'
import { decide, EXIT_CONFIG_ERROR, EXIT_TEMPORARY_FAILURE } from './decision.js'

const base = { code: 1, signal: null, authFailed: false, desired: 'running' as const, history: [] as number[], now: 600_000 }
describe('supervisor decisions', () => {
  test('stops for clean exit, auth failure and explicit stop', () => {
    expect(decide({ ...base, code: 0 }).kind).toBe('stop')
    expect(decide({ ...base, authFailed: true }).kind).toBe('stop')
    expect(decide({ ...base, desired: 'stopping' }).kind).toBe('stop')
    expect(decide({ ...base, code: null, signal: 'SIGTERM' }).kind).toBe('restart')
  })
  test('a config/token-store error stops without a restart loop or a crash label', () => {
    expect(decide({ ...base, code: 78 })).toEqual({ kind: 'stop', reason: 'config_error' })
    // Even with a full crash history the reason stays config_error, never crash_loop.
    expect(decide({ ...base, code: 78, history: Array(5).fill(base.now) })).toEqual({ kind: 'stop', reason: 'config_error' })
    expect(EXIT_CONFIG_ERROR).toBe(78)
    // A transient token-store failure (75) is restarted with escalating backoff, unlike 78 which stops.
    expect(EXIT_TEMPORARY_FAILURE).toBe(75)
    const delays = [0, 1, 2, 3, 4].map((n) => decide({ ...base, code: EXIT_TEMPORARY_FAILURE, history: Array(n).fill(base.now) }))
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000].map((delayMs) => ({ kind: 'restart', delayMs })))
    expect(decide({ ...base, code: EXIT_CONFIG_ERROR }).kind).toBe('stop')
  })
  test('backs off and caps a rolling crash loop', () => {
    for (let n = 0; n < 5; n++) {
      expect(decide({ ...base, history: Array(n).fill(base.now) })).toEqual({ kind: 'restart', delayMs: Math.min(1000 * 2 ** n, 30000) })
    }
    expect(decide({ ...base, history: Array(5).fill(base.now) }).kind).toBe('give_up')
    expect(decide({ ...base, history: Array(5).fill(-1) })).toEqual({ kind: 'restart', delayMs: 1000 })
    expect(decide({ ...base, history: [base.now + 1] })).toEqual({ kind: 'restart', delayMs: 1000 })
  })
  test('giving up after a transient (75) exit reports transient_exhausted; every other code keeps crash_loop', () => {
    const full = Array(5).fill(base.now)
    expect(decide({ ...base, code: EXIT_TEMPORARY_FAILURE, history: full })).toEqual({ kind: 'give_up', reason: 'transient_exhausted' })
    for (const code of [1, 2, 137, null]) expect(decide({ ...base, code, history: full })).toEqual({ kind: 'give_up', reason: 'crash_loop' })
    // Below the cap a 75 is still just a backoff restart.
    expect(decide({ ...base, code: EXIT_TEMPORARY_FAILURE, history: Array(4).fill(base.now) }).kind).toBe('restart')
  })
  test('transient_exhausted needs EVERY exit in the window to be 75; any other code makes it a crash_loop', () => {
    const full = Array(5).fill(base.now)
    const t = EXIT_TEMPORARY_FAILURE
    // Four crashes then a final 75 is a crash loop, not a transient give-up.
    expect(decide({ ...base, code: t, history: full, exitCodes: [1, 1, 1, 1, 1, t] })).toEqual({ kind: 'give_up', reason: 'crash_loop' })
    // A single non-75 anywhere in the window taints it, even when the last exit was 75.
    expect(decide({ ...base, code: t, history: full, exitCodes: [t, t, 1, t, t, t] })).toEqual({ kind: 'give_up', reason: 'crash_loop' })
    // A signal/null exit counts as a non-transient exit.
    expect(decide({ ...base, code: t, history: full, exitCodes: [null, t, t, t, t, t] })).toEqual({ kind: 'give_up', reason: 'crash_loop' })
    // All 75 stays transient, and a last code of 1 after 75s is a crash loop.
    expect(decide({ ...base, code: t, history: full, exitCodes: [t, t, t, t, t, t] })).toEqual({ kind: 'give_up', reason: 'transient_exhausted' })
    expect(decide({ ...base, code: 1, history: full, exitCodes: [t, t, t, t, t, 1] })).toEqual({ kind: 'give_up', reason: 'crash_loop' })
  })
})
