import { afterAll, expect, mock, test } from 'bun:test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { DutyPrDaemonCommand } from '@jerico/shared'

const real = { ...require('../git/duty-pr-publisher') }
// Bun links the (cached) control module to this mock for the rest of the process, so
// restoring the registry is not enough: once this file is done the stubs must delegate to
// the real publisher or later files (duty-pr-control.test.ts) would see a constant candidate.
let armed = true
afterAll(() => { armed = false; mock.module('../git/duty-pr-publisher.js', () => real) })
let release!: () => void, entered!: () => void
let gate: Promise<void>, started: Promise<void>, exports = 0
const candidate = { kind: 'candidate', candidateSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), treeSha: 'c'.repeat(40), diffDigest: 'd'.repeat(64), commitCount: 1 }
mock.module('../git/duty-pr-publisher.js', () => ({ ...real,
  resolveRegisteredDutyWorktree: async (...args: Parameters<typeof real.resolveRegisteredDutyWorktree>) => armed ? '/worktree' : real.resolveRegisteredDutyWorktree(...args),
  inspectDutyPrCandidate: async (...args: Parameters<typeof real.inspectDutyPrCandidate>) => { if (!armed) return real.inspectDutyPrCandidate(...args); entered(); await gate; return candidate },
  exportDutyPrCandidate: async (...args: Parameters<typeof real.exportDutyPrCandidate>) => {
    if (!armed) return real.exportDutyPrCandidate(...args)
    const root = args[0]; exports++; await writeFile(join(root, '..', 'export-proof'), 'written'); return join(root, 'scratch')
  },
}))
const { dutyPrCommandDigest, handleDutyPrControl } = await import('../git/duty-pr-control')
function command(action: 'inspect_prepare' | 'cancel_prepare'): DutyPrDaemonCommand {
  const common = { type: 'duty_pr_command' as const, binding: { version: 1 as const, requestId: 'f9f5fb2f-c767-4b6b-9ff2-41cd88799b71', daemonId: 'daemon', workspaceId: 'w', projectId: 'p', scheduleId: '6e60c8c2-80ef-4f5b-b841-66c8a2ae3ab5', runId: '54dfd1c3-5751-4f41-bcf6-fdbbe1acb5f2', operationId: '4cd3b057-7f9e-4fb5-a8f0-171c2a30b2ee', policyGeneration: 1, policyDigest: 'd'.repeat(64), candidateRevision: 1, candidateSha: '', evidenceDigest: '', payloadDigest: '' } }
  const out: DutyPrDaemonCommand = action === 'inspect_prepare' ? { ...common, action, registeredProjectPath: '/repo', slotKey: 'manual:abc', baseSha: candidate.baseSha } : { ...common, action }
  out.binding.payloadDigest = dutyPrCommandDigest(out); return out
}
test('recovery cannot overtake the local export or a concurrent duplicate', async () => {
  const root = await mkdtemp(join(tmpdir(), 'duty-pr-control-fence-'))
  gate = new Promise(resolve => { release = resolve }); started = new Promise(resolve => { entered = resolve }); exports = 0
  const first = handleDutyPrControl(command('inspect_prepare'), root, 'daemon'); await started
  expect((await handleDutyPrControl(command('inspect_prepare'), root, 'daemon'))?.result.status).toBe('uncertain')
  expect((await handleDutyPrControl(command('cancel_prepare'), root, 'daemon'))?.result.status).toBe('uncertain')
  release(); expect((await first)?.result.status).toBe('ok'); expect(exports).toBe(1)
  expect((await handleDutyPrControl(command('cancel_prepare'), root, 'daemon'))?.result.value?.quiescent).toBe(true)
  expect((await handleDutyPrControl(command('inspect_prepare'), root, 'daemon'))?.result.value?.candidateSha).toBe(candidate.candidateSha)
  expect(exports).toBe(1)
})
test('cancel before dispatch prevents delayed inspection and export', async () => {
  const root = await mkdtemp(join(tmpdir(), 'duty-pr-control-cancel-')); exports = 0
  expect((await handleDutyPrControl(command('cancel_prepare'), root, 'daemon'))?.result.value?.quiescent).toBe(true)
  expect((await handleDutyPrControl(command('inspect_prepare'), root, 'daemon'))?.result.status).toBe('blocked')
  expect(exports).toBe(0)
})
