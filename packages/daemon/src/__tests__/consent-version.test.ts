import { describe, expect, test } from 'bun:test'
import { consentSatisfied, CURRENT_CONSENT_VERSION } from '@jerico/shared'

describe('consent version comparison', () => {
  test('the current disclosure version is 2', () => {
    expect(CURRENT_CONSENT_VERSION).toBe(2)
  })

  test.each([
    [undefined, 2, false],
    [1, 2, false],
    [2, 2, true],
    [3, 2, false],
    ['2', 2, false],
    [null, 2, false],
    [true, 2, false],
    [NaN, 2, false],
    [Infinity, 2, false],
    [[2], 2, false],
    [{ version: 2 }, 2, false],
  ] as const)('%p against current %p returns %p', (stored, current, expected) => {
    expect(consentSatisfied(stored, current)).toBe(expected)
  })

  test('generated JSON and unusual values only satisfy exact numeric equality', () => {
    const accepted: unknown[] = [2]
    const rejected: unknown[] = [
      ...Array.from({ length: 250 }, (_, index) => index - 100).filter((value) => value !== 2),
      ...Array.from({ length: 100 }, (_, index) => `v${index}`),
      ...Array.from({ length: 100 }, (_, index) => ({ version: index })),
      ...Array.from({ length: 100 }, (_, index) => [index]),
      1, 3, -1, '2', '02', null, undefined, true, false, NaN, Infinity, -Infinity,
    ]
    for (const stored of accepted) expect(consentSatisfied(stored, 2)).toBe(true)
    for (const stored of rejected) expect(consentSatisfied(stored, 2)).toBe(false)
  })
})
