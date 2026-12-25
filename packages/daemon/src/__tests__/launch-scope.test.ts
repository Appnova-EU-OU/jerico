import { describe, expect, test } from 'bun:test'
import { sameBigintFileIdentity } from '../usage/launch-scope.js'
import { recordIdentityStat } from './launch-scope.fixture.js'

// PR #773 fix round 2, item 1: NTFS file ids can exceed 2^53, so identity must be compared as bigint.
describe('bigint file identity', () => {
  const big = 2n ** 53n + 1n
  test('ids whose Number() values collide are still told apart', () => {
    expect(Number(big)).toBe(Number(big - 1n))
    expect(sameBigintFileIdentity({ dev: 1n, ino: big }, { dev: 1n, ino: big - 1n })).toBe(false)
    expect(sameBigintFileIdentity({ dev: 1n, ino: big }, { dev: 1n, ino: big })).toBe(true)
    expect(sameBigintFileIdentity({ dev: 1n, ino: big }, { dev: 2n, ino: big })).toBe(false)
  })
  test('Number-typed stats are rejected rather than compared lossily', () => {
    expect(sameBigintFileIdentity({ dev: 1, ino: 5 } as never, { dev: 1, ino: 5 } as never)).toBe(false)
  })
})

// PR #773 round 3 item 1: post-read identity checks use exact bigint ids on win32 only.
describe('post-read identity stat options', () => {
  const record = recordIdentityStat
  test('non-win32 yields Number ino (byte-identical POSIX path)', async () => {
    const [l, f] = await record('linux')
    expect(typeof l).toBe('number'); expect(typeof f).toBe('number')
  })
})
