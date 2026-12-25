import { describe, expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claimDutyPrOperation, dutyPrExecutorQuiescent, readDutyPrOperation, recordDutyPrExecutorPid, recordDutyPrObservation } from '../git/duty-pr-journal'

const operationId = '4cd3b057-7f9e-4fb5-a8f0-171c2a30b2ee'
const digest = 'a'.repeat(64)
describe('duty PR operation journal', () => {
 test('admits one concurrent claimant and retains an unknown outcome across restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'duty-pr-journal-'))
  const claims = await Promise.all([claimDutyPrOperation(dir, operationId, 'push_candidate', digest), claimDutyPrOperation(dir, operationId, 'push_candidate', digest)])
  expect(claims.filter(c => c === 'claimed')).toHaveLength(1)
  expect(claims.filter(c => c === 'already_claimed')).toHaveLength(1)
  expect((await readDutyPrOperation(dir, operationId, 'push_candidate'))?.state).toBe('started')
  expect(await dutyPrExecutorQuiescent(dir, operationId, 'push_candidate', () => false)).toBe(false)
  await recordDutyPrExecutorPid(dir, operationId, 'push_candidate', digest, 12345)
  expect(await dutyPrExecutorQuiescent(dir, operationId, 'push_candidate', () => true)).toBe(false)
  expect(await dutyPrExecutorQuiescent(dir, operationId, 'push_candidate', () => false)).toBe(true)
  expect(await claimDutyPrOperation(dir, operationId, 'push_candidate', 'b'.repeat(64))).toBe('conflict')
  await recordDutyPrObservation(dir, operationId, 'push_candidate', digest, 'observed_success')
  expect((await readDutyPrOperation(dir, operationId, 'push_candidate'))?.state).toBe('observed_success')
  expect(await claimDutyPrOperation(dir, operationId, 'push_candidate', digest)).toBe('already_claimed')
 })
})
