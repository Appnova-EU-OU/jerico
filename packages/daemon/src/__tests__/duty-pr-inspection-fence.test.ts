import { describe, expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DutyPrWireBinding } from '@jerico/shared'
import { dutyPrInspectionFence, completeDutyPrInspection } from '../git/duty-pr-inspection-fence'

const binding: DutyPrWireBinding = { version: 1, requestId: 'caa72799-81db-4d1c-bb15-e300df85cb11', daemonId: 'daemon', workspaceId: 'workspace', projectId: 'project', scheduleId: '6e60c8c2-80ef-4f5b-b841-66c8a2ae3ab5', runId: '54dfd1c3-5751-4f41-bcf6-fdbbe1acb5f2', operationId: '4cd3b057-7f9e-4fb5-a8f0-171c2a30b2ee', policyGeneration: 1, policyDigest: 'd'.repeat(64), candidateRevision: 1, candidateSha: '', evidenceDigest: '', payloadDigest: 'a'.repeat(64) }
describe('preparation execution fence', () => {
  test('cancellation wins against a delayed original and remains durable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'duty-pr-fence-'))
    expect((await dutyPrInspectionFence(root, binding, 'cancel')).state).toBe('cancelled')
    expect((await dutyPrInspectionFence(root, { ...binding, requestId: 'other' }, 'start')).state).toBe('cancelled')
    expect((await dutyPrInspectionFence(root, binding, 'cancel')).state).toBe('cancelled')
  })
  test('concurrent duplicates cannot outlive a conclusive completion', async () => {
    const root = await mkdtemp(join(tmpdir(), 'duty-pr-fence-'))
    const claims = await Promise.all(Array.from({ length: 8 }, () => dutyPrInspectionFence(root, binding, 'start')))
    expect(claims.filter(x => x.state === 'start')).toHaveLength(1)
    expect(claims.filter(x => x.state === 'running')).toHaveLength(7)
    expect((await dutyPrInspectionFence(root, binding, 'cancel')).state).toBe('running')
    const result = { status: 'blocked' as const, reason: 'candidate_invalid' }
    await completeDutyPrInspection(root, binding, result)
    expect(await dutyPrInspectionFence(root, binding, 'cancel')).toEqual({ state: 'complete', result })
    expect(await dutyPrInspectionFence(root, binding, 'start')).toEqual({ state: 'complete', result })
    await expect(dutyPrInspectionFence(root, { ...binding, workspaceId: 'other' }, 'cancel')).rejects.toThrow()
    await expect(dutyPrInspectionFence(root, { ...binding, policyGeneration: 2 }, 'cancel')).rejects.toThrow()
  })
})
