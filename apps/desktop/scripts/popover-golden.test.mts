import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { goldenDigests, goldenFacts, GOLDEN_PLATFORMS } from './lib/popover-golden.mts'

const fixture = JSON.parse(readFileSync(new URL('./fixtures/popover-present-golden.json', import.meta.url), 'utf8')) as {
  count: number
  digests: Record<string, string[]>
}

test('every pre-existing fact combination presents byte-identically on darwin, linux and win32', () => {
  const facts = goldenFacts()
  assert.equal(facts.length, fixture.count)
  const now = goldenDigests()
  for (const platform of GOLDEN_PLATFORMS) {
    const mismatches: number[] = []
    now[platform].forEach((digest, i) => { if (digest !== fixture.digests[platform][i]) mismatches.push(i) })
    assert.deepEqual(mismatches.slice(0, 5).map((i) => facts[i]), [], `${platform}: ${mismatches.length} facts present differently`)
  }
})
