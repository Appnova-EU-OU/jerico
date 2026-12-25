import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  checkCompletionEvidence,
  parseCompletionEvidenceRecord,
  prepareCompletionEvidence,
  releaseCompletionEvidence,
  sealCompletionEvidence,
  type PrepareCompletionEvidenceInput,
} from '../ws/completion-evidence.js'
import { parseSealCompletionEvidenceResult as parseOnServerAt4e466190 } from './fixtures/server-seal-result-parser-4e466190.js'

const originalHome = process.env.HOME
const originalProfile = process.env.BRIDGE_PROFILE
let testHome = ''

function input(taskKind: 'ai' | 'shell'): PrepareCompletionEvidenceInput {
  const completionId = randomUUID()
  return {
    completionId,
    agentId: `agent-${completionId.slice(0, 8)}`,
    panelInstanceId: 41,
    expectedMarker: `JERICO_${completionId.replaceAll('-', '').toUpperCase()}_DONE`,
    taskKind,
  }
}

beforeAll(() => {
  testHome = mkdtempSync(path.join(tmpdir(), 'jerico-completion-evidence-'))
  process.env.HOME = testHome
  process.env.BRIDGE_PROFILE = 'completion-evidence-test'
})

afterAll(() => {
  if (originalHome === undefined) delete process.env.HOME
  else process.env.HOME = originalHome
  if (originalProfile === undefined) delete process.env.BRIDGE_PROFILE
  else process.env.BRIDGE_PROFILE = originalProfile
  rmSync(testHome, { recursive: true, force: true })
})

describe('daemon-sealed completion evidence', () => {
  test('shell prepare writes the command file 0600 next to result.md and returns its path (#883)', () => {
    const binding = { ...input('shell'), command: 'echo hi; exit 3' }
    const prepared = prepareCompletionEvidence(binding)
    expect(prepared.ok).toBe(true)
    expect(prepared.commandPath).toBe(path.join(path.dirname(prepared.path!), 'command.sh'))
    expect(readFileSync(prepared.commandPath!, 'utf8')).toBe('echo hi; exit 3\n')
    expect(statSync(prepared.commandPath!).mode & 0o777).toBe(0o600)
    releaseCompletionEvidence({ completionId: binding.completionId, agentId: binding.agentId, panelInstanceId: binding.panelInstanceId })
  })

  test('a command on an AI task, or an oversized or NUL command, is refused and no command path is returned', () => {
    expect(prepareCompletionEvidence({ ...input('ai'), command: 'ls' })).toEqual({ ok: false, error: 'invalid_request' })
    expect(prepareCompletionEvidence({ ...input('shell'), command: 'x'.repeat(8193) })).toEqual({ ok: false, error: 'invalid_request' })
    expect(prepareCompletionEvidence({ ...input('shell'), command: 'a\0b' })).toEqual({ ok: false, error: 'invalid_request' })
    expect(prepareCompletionEvidence(input('shell')).commandPath).toBeUndefined()
  })

  test('ignores worker-authored AI formatting and serializes a fixed success record', async () => {
    const binding = input('ai')
    const prepared = prepareCompletionEvidence(binding)
    expect(prepared.ok).toBe(true)
    expect(prepared.path).toBeString()

    writeFileSync(prepared.path!, `${binding.expectedMarker}\nagent=${binding.agentId}\nverdict=complete\n`)
    expect(await checkCompletionEvidence(binding, 0, async () => {})).toEqual({ verified: false, error: 'invalid_record' })

    const sealed = sealCompletionEvidence({ ...binding, outcome: 'complete' })
    expect(sealed).toEqual({
      sealed: true,
      record: { marker: binding.expectedMarker, agent: binding.agentId, verdict: 'complete' },
    })
    expect(readFileSync(prepared.path!, 'utf8')).toBe(`${binding.expectedMarker} agent=${binding.agentId} verdict=complete\n`)
    expect(await checkCompletionEvidence(binding, 0, async () => {})).toEqual({ verified: true, record: sealed.record })
    expect(releaseCompletionEvidence(binding)).toBe(true)
  })

  test('FIX13 R4-SOL-01: the answer binding of the FIRST seal is kept and echoed to every later request; a request that sent none gets none (old servers)', () => {
    const DIGEST_A = 'a'.repeat(64), DIGEST_B = 'b'.repeat(64)
    const withAnswer = input('ai')
    prepareCompletionEvidence(withAnswer)
    const first = sealCompletionEvidence({ ...withAnswer, outcome: 'complete', answerBinding: DIGEST_A })
    expect(first).toEqual({ sealed: true, record: { marker: withAnswer.expectedMarker, agent: withAnswer.agentId, verdict: 'complete' }, answerBinding: DIGEST_A })
    // A different answer and an explicit "no answer" are told the FIRST binding.
    for (const answerBinding of [DIGEST_B, 'none']) {
      expect(sealCompletionEvidence({ ...withAnswer, outcome: 'complete', answerBinding })).toEqual({ sealed: false, error: 'already_sealed', record: first.record, answerBinding: DIGEST_A })
    }
    // FIX14 R5 T-2: a request that carries no binding (a server that predates the field) is told none.
    expect(sealCompletionEvidence({ ...withAnswer, outcome: 'complete' })).toEqual({ sealed: false, error: 'already_sealed', record: first.record })
    const noAnswer = input('ai')
    prepareCompletionEvidence(noAnswer)
    expect(sealCompletionEvidence({ ...noAnswer, outcome: 'complete', answerBinding: 'none' })).toMatchObject({ sealed: true, answerBinding: 'none' })
    expect(sealCompletionEvidence({ ...noAnswer, outcome: 'complete', answerBinding: DIGEST_A })).toMatchObject({ sealed: false, error: 'already_sealed', answerBinding: 'none' })
    // An old server never sends a binding: the first seal carries none, and nothing is invented for it.
    const legacy = input('ai')
    prepareCompletionEvidence(legacy)
    const old = sealCompletionEvidence({ ...legacy, outcome: 'complete' })
    expect(old).toEqual({ sealed: true, record: { marker: legacy.expectedMarker, agent: legacy.agentId, verdict: 'complete' } })
    expect('answerBinding' in old).toBe(false)
    expect(sealCompletionEvidence({ ...legacy, outcome: 'complete', answerBinding: DIGEST_A })).toEqual({ sealed: false, error: 'already_sealed', record: old.record })
    // Anything that is not a digest or the literal "none" is an invalid request, never stored.
    const bad = input('ai')
    prepareCompletionEvidence(bad)
    for (const answerBinding of ['', 'NONE', 'a'.repeat(63), 'g'.repeat(64), 'A'.repeat(64)]) {
      expect(sealCompletionEvidence({ ...bad, outcome: 'complete', answerBinding })).toEqual({ sealed: false, error: 'invalid_request' })
    }
    for (const binding of [withAnswer, noAnswer, legacy, bad]) releaseCompletionEvidence(binding)
  })

  test('FIX14 R5 T-1: a binding that is not a string is invalid_request before any mutation, and a valid string request for the same registration still wins', () => {
    const binding = input('ai')
    prepareCompletionEvidence(binding)
    const objectWithToString = JSON.parse('{"toString":"none"}')
    const nonStrings: unknown[] = [['none'], ['a'.repeat(64)], objectWithToString, {}, 0, 7, null, true, false]
    for (const answerBinding of nonStrings) {
      // The request crosses the WS boundary as decoded JSON, so the declared type does not constrain it.
      expect(sealCompletionEvidence({ ...binding, outcome: 'complete', answerBinding } as never)).toEqual({ sealed: false, error: 'invalid_request' })
    }
    const valid = sealCompletionEvidence({ ...binding, outcome: 'complete', answerBinding: 'none' })
    expect(valid).toEqual({ sealed: true, record: { marker: binding.expectedMarker, agent: binding.agentId, verdict: 'complete' }, answerBinding: 'none' })
    releaseCompletionEvidence(binding)
  })

  test('FIX14 R5 T-2: an already_sealed reply carries no binding for a request that sent none, and parses on the server as it was at 4e466190', () => {
    const DIGEST_A = 'c'.repeat(64)
    const binding = input('ai')
    prepareCompletionEvidence(binding)
    expect(sealCompletionEvidence({ ...binding, outcome: 'complete', answerBinding: DIGEST_A })).toMatchObject({ sealed: true, answerBinding: DIGEST_A })
    const envelope = { type: 'seal_completion_evidence_result', requestId: randomUUID(), completionId: binding.completionId, agentId: binding.agentId, panelInstanceId: binding.panelInstanceId }
    const withoutField = sealCompletionEvidence({ ...binding, outcome: 'complete' })
    expect(withoutField).toMatchObject({ sealed: false, error: 'already_sealed' })
    expect('answerBinding' in withoutField).toBe(false)
    expect(parseOnServerAt4e466190({ ...envelope, ...withoutField })).toMatchObject({ sealed: false, error: 'already_sealed' })
    // A request that does carry the field still receives the FIRST binding (and the old parser would refuse that, as designed).
    const withField = sealCompletionEvidence({ ...binding, outcome: 'complete', answerBinding: 'none' })
    expect(withField).toMatchObject({ sealed: false, error: 'already_sealed', answerBinding: DIGEST_A })
    expect(parseOnServerAt4e466190({ ...envelope, ...withField })).toBeNull()
    releaseCompletionEvidence(binding)
  })

  test('uses one receipt namespace for closed failure and rejects conflicting replay intent', () => {
    const binding = input('ai')
    const prepared = prepareCompletionEvidence(binding)
    expect(prepared.ok).toBe(true)

    const failed = sealCompletionEvidence({ ...binding, outcome: 'failed', failureCode: 'tool_error' })
    expect(failed.record?.verdict).toBe('failed:tool_error')
    expect(sealCompletionEvidence({ ...binding, outcome: 'complete' })).toEqual({
      sealed: false,
      error: 'already_sealed',
      record: failed.record,
    })
    expect(sealCompletionEvidence({ ...binding, outcome: 'failed', failureCode: 'not_open_schema' as never })).toEqual({
      sealed: false,
      error: 'invalid_request',
    })
    expect(releaseCompletionEvidence(binding)).toBe(true)
  })

  test('keeps shell exit semantics mechanical and exact', () => {
    const binding = input('shell')
    expect(parseCompletionEvidenceRecord(
      `${binding.expectedMarker} agent=${binding.agentId} verdict=complete exit_code=0`,
      binding,
    )).toEqual({ marker: binding.expectedMarker, agent: binding.agentId, verdict: 'complete', exitCode: 0 })
    expect(parseCompletionEvidenceRecord(
      `${binding.expectedMarker} agent=${binding.agentId} verdict=failed exit_code=7`,
      binding,
    )).toEqual({ marker: binding.expectedMarker, agent: binding.agentId, verdict: 'failed', exitCode: 7 })
    expect(parseCompletionEvidenceRecord(
      `${binding.expectedMarker} agent=${binding.agentId} verdict=complete exit_code=7`,
      binding,
    )).toBeNull()
    expect(parseCompletionEvidenceRecord(
      `${binding.expectedMarker} agent=${binding.agentId} verdict=failed exit_code=0`,
      binding,
    )).toBeNull()
  })
})
