// Regenerates scripts/fixtures/popover-present-golden.json. Only run this against a popover-model.ts whose
// presentation for the pre-existing fact combinations is KNOWN to be correct: the fixture is a regression anchor.
import { writeFileSync } from 'node:fs'
import { goldenDigests, goldenFacts } from './lib/popover-golden.mts'

const digests = goldenDigests()
writeFileSync(new URL('./fixtures/popover-present-golden.json', import.meta.url), `${JSON.stringify({ count: goldenFacts().length, digests }, null, 1)}\n`)
console.log(`wrote ${goldenFacts().length} facts x ${Object.keys(digests).length} platforms`)
