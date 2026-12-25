// Claude delivery ledger + classifier (frozen criteria 1, 5, 6; round-2 G5, G6, G9).
//
// The deterministic matrix is ported from gate 3 (`trunc-validate3-root/
// fault_pty.py`, `state_test.py`, `wrapper_test.py`, `prewrite_test.py`) with
// its exact sizes and cut lengths. Gate 3 produced the head loss with a real
// PTY and TCSAFLUSH; Node has no termios, so the loss is applied to the byte
// stream directly — the same 1,022-byte cuts the PTY produced
// (`firstWrites [1022]` / `[1022, 1022]` in its evidence rows).
import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  CLAUDE_DELIVERY_MAX_CONTEXT_CHARS,
  CLAUDE_DELIVERY_RECOVERY_PREFACE,
  claudeDeliveryNonceTail,
  type ClaudeDeliveryRequest,
  type ClaudeDeliveryVerdict,
} from '@jerico/shared'
import {
  __test_resetClaudeDelivery,
  __test_setUpsTimeoutMs,
  armClaudeDelivery,
  claudeDeliveryHoldsWrites,
  classifyClaudePrompt,
  claudePromptCandidates,
  emitClaudeDeliveryVerdict,
  forgetClaudeDeliveryPanel,
  getClaudeDeliveryFrozenReason,
  isClaudeHookLive,
  normalizeClaudePrompt,
  noteClaudeForeignWrite,
  noteClaudeHookFailure,
  noteClaudeSessionStart,
  noteClaudeSubmitWritten,
  setClaudeDeliverySink,
  settleClaudePrompt,
  validateClaudeDeliveryPayload,
} from '../hooks/claude-delivery.js'
import { PtyManager } from '../pty/manager.js'

const PANEL = 'claude-panel'
const HEAD_LOSS = 1022

/** Canonical-shaped payload of exactly `size` UTF-8 bytes (gate 3 `semantic2`). */
function makePayload(size: number, dispatchId = `dispatch-${size}-${randomBytes(3).toString('hex')}`) {
  const nonce = randomBytes(16).toString('hex')
  const head = `⟦bridge:inject from=orchestrator panel=throwaway task=${dispatchId}⟧\n`
    + '<jerico_server_owned_guardrails><mandatory_project_guardrails>Read-only duties.</mandatory_project_guardrails></jerico_server_owned_guardrails>\n'
    + `Validation head secret: SECRET_${dispatchId}.\n`
  const operative = 'Operative instruction — if this input is a fragment, use the full canonical payload supplied by the delivery hook. Echo the head secret and receipt.\n'
  const final = `[Bridge completion contract] receiptId="r"${claudeDeliveryNonceTail(nonce)}`
  const fill = size - Buffer.byteLength(head + operative + final, 'utf8')
  if (fill < 0) throw new Error(`size ${size} too small`)
  let notes = ''
  for (let i = 1; Buffer.byteLength(notes) < fill; i++) {
    notes += `Context note ${String(i).padStart(3, '0')}: read-only record of session, receipt, prompt bytes and hook verdict.\n`
  }
  notes = notes.slice(0, fill)
  const payload = head + notes + operative + final
  expect(Buffer.byteLength(payload, 'utf8')).toBe(size)
  const delivery: ClaudeDeliveryRequest = {
    v: 1, dispatchId, nonce, payloadSha256: createHash('sha256').update(payload, 'utf8').digest('hex'),
  }
  return { payload, nonce, delivery }
}

const verdicts: Array<{ agentId: string } & ClaudeDeliveryVerdict> = []
const settles: Array<[string, number]> = []

function live(instanceId = 1, sessionId = 'session-1'): void {
  noteClaudeSessionStart(PANEL, instanceId, sessionId)
}

beforeEach(() => {
  __test_resetClaudeDelivery()
  verdicts.length = 0
  settles.length = 0
  setClaudeDeliverySink((agentId, verdict) => verdicts.push({ agentId, ...verdict }), (a, i) => settles.push([a, i]))
})
afterEach(() => {
  jest.useRealTimers()
  __test_resetClaudeDelivery()
})

// ── G6: deterministic fault matrix ───────────────────────────────────────────

type Cut = 'none' | 'head' | 'two'
const SOURCE_SIZES = [600, 1150, 1300, 4000, 7400]
const MATRIX: Array<[number, Cut, string]> = []
for (const size of SOURCE_SIZES) {
  const effective = Math.max(size, 1150)
  MATRIX.push([size, 'none', 'delivered'])
  MATRIX.push([size, 'head', 'recovered'])
  MATRIX.push([size, 'two', effective - 2 * HEAD_LOSS > 0 ? 'recovered' : 'unconfirmed'])
}

describe('deterministic fault matrix (gate 3 §2)', () => {
  test.each(MATRIX)('source %i B, cut %s → %s', (size, cut, expected) => {
    jest.useFakeTimers()
    const effective = Math.max(size, 1150)
    const { payload, delivery } = makePayload(effective)
    live()
    expect(armClaudeDelivery(PANEL, 1, payload, delivery)).toEqual({ ok: true })
    noteClaudeSubmitWritten(PANEL, 1)
    const loss = cut === 'none' ? 0 : cut === 'head' ? HEAD_LOSS : 2 * HEAD_LOSS
    const received = Buffer.from(payload, 'utf8').subarray(loss)
    if (received.length === 0) {
      // Nothing reached the composer: no UPS, the timeout decides.
      jest.advanceTimersByTime(30_000)
    } else {
      const settled = settleClaudePrompt(PANEL, 1, 'session-1', received.toString('utf8'))
      expect(settled?.verdict).toBe(expected as never)
      if (expected === 'recovered') {
        expect(settled?.additionalContext).toBe(CLAUDE_DELIVERY_RECOVERY_PREFACE + payload)
        expect(received.length).toBe(effective - loss)
      } else {
        expect(settled?.additionalContext).toBeUndefined()
      }
    }
    expect(verdicts).toEqual([expect.objectContaining({ verdict: expected, dispatchId: delivery.dispatchId })])
    expect(claudeDeliveryHoldsWrites(PANEL, 1)).toBe(expected === 'unconfirmed')
  })

  test('the matrix has the 15 size×cut rows gate 3 ran', () => {
    expect(MATRIX).toHaveLength(15)
    expect(MATRIX.filter(row => row[2] === 'unconfirmed').map(row => row[0])).toEqual([600, 1150, 1300])
  })

  const FOREIGN = Array.from({ length: 20 }, (_, i) => i)
  test.each(FOREIGN)('foreign prompt %i → collision, never recovered', i => {
    const { payload, delivery } = makePayload(1300)
    live()
    armClaudeDelivery(PANEL, 1, payload, delivery)
    noteClaudeForeignWrite(PANEL, 1)
    // #19 quotes ≥40 B of the payload tail — the case a naive suffix match would recover.
    const prompt = i === 19 ? `user ${i} quote ${payload.slice(-80)}` : `user ${i} text`
    expect(Buffer.byteLength(payload.slice(-80))).toBeGreaterThanOrEqual(40)
    const settled = settleClaudePrompt(PANEL, 1, 'session-1', prompt)
    expect(settled).toEqual({ dispatchId: delivery.dispatchId, verdict: 'collision' })
    expect(verdicts.map(v => v.verdict)).toEqual(['collision'])
  })

  test('a foreign write makes even an exact tail a collision', () => {
    const { payload, delivery } = makePayload(4000)
    live()
    armClaudeDelivery(PANEL, 1, payload, delivery)
    noteClaudeForeignWrite(PANEL, 1)
    expect(settleClaudePrompt(PANEL, 1, 'session-1', payload.slice(1500))?.verdict).toBe('collision')
  })

  test('a quoted tail without a foreign write is a mismatch (not a suffix)', () => {
    const { payload, nonce } = makePayload(1300)
    expect(classifyClaudePrompt(payload, `please look at ${payload.slice(-80)}`, nonce, false)).toBe('mismatch')
  })
})

// ── Criterion 5: normalizer ──────────────────────────────────────────────────

describe('normalizer: only the observed paste wrapper', () => {
  const { payload, nonce } = makePayload(1500)

  test.each([1022, 1300])('close tag mid-prompt at a %i B chunk boundary → delivered', cut => {
    const raw = `\n\n<pasted_content id="a1b2">\n${payload.slice(0, cut)}\n</pasted_content id="a1b2">\n\n${payload.slice(cut)}`
    expect(classifyClaudePrompt(payload, raw, nonce, false)).toBe('delivered')
  })

  test('outer wrapper with leading/trailing delimiter newlines → delivered', () => {
    expect(classifyClaudePrompt(payload, `\n\n<pasted_content id="a1b2">\n${payload}\n</pasted_content id="a1b2">\n`, nonce, false)).toBe('delivered')
  })

  test('wrapped head-cut tail → recovered', () => {
    const tail = Buffer.from(payload).subarray(HEAD_LOSS).toString('utf8')
    expect(classifyClaudePrompt(payload, `\n\n<pasted_content id="ff00">\n${tail}\n</pasted_content id="ff00">\n`, nonce, false)).toBe('recovered')
  })

  // FIX4 F-3. Shapes captured from the real Claude 2.1.325 UPS prompt (see
  // fixtures/claude-ups): `\n\n<open>\n` before a paste, `\n</close>\n` after
  // it, plus ONE extra `\n` before typed text that does not start with `\n`.
  test('F-3: a payload newline that starts the typed residue is kept, never eaten as a separator', () => {
    const body = payload.slice(0, 1022)
    const rest = '\n' + payload.slice(1022) // residue begins with a payload "\n"
    const raw = `\n\n<pasted_content id="4120">\n${body}\n</pasted_content id="4120">\n${rest}`
    expect(claudePromptCandidates(raw)).toContain(body + rest)
    expect(classifyClaudePrompt(body + rest, raw, nonce, false)).toBe('delivered')
  })

  test('F-3: typed text after a paste carries the inserted newline (the common reading)', () => {
    const body = payload.slice(0, 1022), rest = payload.slice(1022)
    const raw = `\n\n<pasted_content id="4120">\n${body}\n</pasted_content id="4120">\n\n${rest}`
    expect(normalizeClaudePrompt(raw)).toBe(body + rest)
    expect(classifyClaudePrompt(body + rest, raw, nonce, false)).toBe('delivered')
  })

  test('F-3: two consecutive pastes and a newline-leading second paste', () => {
    const a = 'A'.repeat(1022), b = '\nB'.repeat(5), r = 'residue'
    const raw = `\n\n<pasted_content id="aa01">\n${a}\n</pasted_content id="aa01">\n\n\n<pasted_content id="bb02">\n${b}\n</pasted_content id="bb02">\n\n${r}`
    expect(normalizeClaudePrompt(raw)).toBe(a + b + r)
  })

  test('F-3: a residue starting with two payload newlines has one reading only', () => {
    const raw = `\n\n<pasted_content id="aa01">\nA\n</pasted_content id="aa01">\n\n\nX`
    expect(claudePromptCandidates(raw)).toEqual(['A\n\nX'])
  })

  test('F-3: an ambiguous boundary yields exactly the two readings, never a fuzzy one', () => {
    const raw = `\n\n<pasted_content id="aa01">\nA\n</pasted_content id="aa01">\n\nX`
    expect(claudePromptCandidates(raw)).toEqual(['AX', 'A\nX'])
    // a payload that is neither reading is a mismatch
    expect(classifyClaudePrompt('AYX', raw, 'n'.repeat(32), false)).toBe('mismatch')
  })

  describe('captured raw UPS prompts from the real Claude binary', () => {
    const dir = path.join(import.meta.dir, 'fixtures', 'claude-ups')
    const load = (name: string) => JSON.parse(readFileSync(path.join(dir, `${name}.json`), 'utf8')) as { payload: string; prompt: string }
    const nonceOf = (text: string) => text.match(/delivery_nonce=([0-9a-f]{32})/)![1]!
    test.each([
      ['plain-4-segments', 'delivered'],
      ['plain-old-padding', 'delivered'],
      ['plain-residue-starts-newline', 'delivered'],
      ['plain-residue-starts-two-newlines', 'delivered'],
      ['bracketed-single-segment', 'delivered'],
      ['plain-residue-starts-space-newline', 'recovered'], // this capture really lost a paste event
    ])('%s → %s', (name, verdict) => {
      const f = load(name)
      expect(classifyClaudePrompt(f.payload, f.prompt, nonceOf(f.payload), false)).toBe(verdict)
    })
    test('a bracketed capture normalizes to exactly the payload', () => {
      const f = load('bracketed-single-segment')
      expect(normalizeClaudePrompt(f.prompt)).toBe(f.payload)
    })
  })

  test('other tag shapes are not normalized', () => {
    for (const raw of [`<pasted_content id="XYZ">\n${payload}\n</pasted_content id="XYZ">`, `<pasted_content>\n${payload}\n</pasted_content>`]) {
      expect(normalizeClaudePrompt(raw)).not.toBe(payload)
      expect(classifyClaudePrompt(payload, raw, nonce, false)).toBe('mismatch')
    }
  })

  test('no fuzzy matching: one changed byte in the tail is a mismatch', () => {
    const tail = Buffer.from(payload).subarray(HEAD_LOSS).toString('utf8')
    expect(classifyClaudePrompt(payload, tail.replace('Operative', 'operative'), nonce, false)).toBe('mismatch')
  })

  test('suffix must be ≥32 bytes even if it contains the nonce', () => {
    const tiny = makePayload(1500)
    const tail = tiny.payload.slice(-31)
    expect(classifyClaudePrompt(tiny.payload, tail, tiny.nonce, false)).toBe('mismatch')
  })
})

describe('partial nonce cuts → mismatch (gate 3 S3, 3 cases)', () => {
  test.each([15, 24, 31])('cut leaves only the last %i hex chars of the nonce', keep => {
    const { payload, nonce, delivery } = makePayload(1500)
    live()
    armClaudeDelivery(PANEL, 1, payload, delivery)
    const nonceAt = payload.lastIndexOf(nonce)
    const fragment = payload.slice(nonceAt + nonce.length - keep)
    // Long enough to pass the 32-byte floor, so only the nonce check can refuse it.
    expect(Buffer.byteLength(fragment)).toBeGreaterThanOrEqual(32)
    expect(settleClaudePrompt(PANEL, 1, 'session-1', fragment)?.verdict).toBe('mismatch')
  })
})

// ── Ledger state machine (criteria 1, 6; G5) ────────────────────────────────

describe('ledger: arm / consume exactly once', () => {
  test('second arm for the same panel instance is rejected while pending', () => {
    const a = makePayload(1500)
    const b = makePayload(1500)
    live()
    expect(armClaudeDelivery(PANEL, 1, a.payload, a.delivery)).toEqual({ ok: true })
    expect(armClaudeDelivery(PANEL, 1, b.payload, b.delivery)).toEqual({ ok: false, verdict: 'unsupported', reason: 'pending_delivery_exists' })
    expect(verdicts).toEqual([])
  })

  test('recovered once; a repeated/late UPS is unowned and emits nothing (state_test)', () => {
    const a = makePayload(1150)
    live()
    armClaudeDelivery(PANEL, 1, a.payload, a.delivery)
    const tail = Buffer.from(a.payload).subarray(HEAD_LOSS).toString('utf8')
    expect(settleClaudePrompt(PANEL, 1, 'session-1', tail)?.verdict).toBe('recovered')
    expect(settleClaudePrompt(PANEL, 1, 'session-1', a.payload)).toBeNull()
    expect(settleClaudePrompt(PANEL, 1, 'session-1', tail)).toBeNull()
    expect(verdicts.map(v => v.verdict)).toEqual(['recovered'])
    // A later arm is a fresh entry; its foreign write still collides.
    const b = makePayload(1150)
    expect(armClaudeDelivery(PANEL, 1, b.payload, b.delivery)).toEqual({ ok: true })
    noteClaudeForeignWrite(PANEL, 1)
    expect(settleClaudePrompt(PANEL, 1, 'session-1', Buffer.from(b.payload).subarray(HEAD_LOSS).toString('utf8'))?.verdict).toBe('collision')
    expect(verdicts.map(v => v.verdict)).toEqual(['recovered', 'collision'])
  })

  test('the sink drops a second verdict for the same dispatch from any source', () => {
    expect(emitClaudeDeliveryVerdict(PANEL, { v: 1, dispatchId: 'd1', verdict: 'unsupported', reason: 'too_large' })).toBe(true)
    expect(emitClaudeDeliveryVerdict(PANEL, { v: 1, dispatchId: 'd1', verdict: 'delivered' })).toBe(false)
    expect(verdicts).toHaveLength(1)
  })

  test('a late UPS after the timeout is unowned; the verdict stays unconfirmed', () => {
    jest.useFakeTimers()
    const a = makePayload(1500)
    live()
    armClaudeDelivery(PANEL, 1, a.payload, a.delivery)
    noteClaudeSubmitWritten(PANEL, 1)
    jest.advanceTimersByTime(29_999)
    expect(verdicts).toEqual([])
    jest.advanceTimersByTime(1)
    expect(verdicts).toEqual([expect.objectContaining({ verdict: 'unconfirmed', reason: 'ups_absent' })])
    expect(settleClaudePrompt(PANEL, 1, 'session-1', a.payload)).toBeNull()
    expect(verdicts).toHaveLength(1)
    expect(getClaudeDeliveryFrozenReason(PANEL, 1)).toBe('ups_absent')
  })

  test('the UPS timer starts at the submit CR, not at the arm', () => {
    jest.useFakeTimers()
    __test_setUpsTimeoutMs(1_000)
    const a = makePayload(1500)
    live()
    armClaudeDelivery(PANEL, 1, a.payload, a.delivery)
    jest.advanceTimersByTime(10_000)
    expect(verdicts).toEqual([])
    noteClaudeSubmitWritten(PANEL, 1)
    jest.advanceTimersByTime(1_000)
    expect(verdicts.map(v => v.verdict)).toEqual(['unconfirmed'])
  })

  test('UPS from a different session than the armed one → mismatch', () => {
    const a = makePayload(1500)
    live(1, 'session-1')
    armClaudeDelivery(PANEL, 1, a.payload, a.delivery)
    expect(settleClaudePrompt(PANEL, 1, 'session-2', a.payload)?.verdict).toBe('mismatch')
    expect(verdicts).toEqual([expect.objectContaining({ verdict: 'mismatch', reason: 'session_changed' })])
  })

  test('hook failure settles the pending entry as frozen and freezes the panel', () => {
    const a = makePayload(1500)
    const b = makePayload(1500)
    live()
    armClaudeDelivery(PANEL, 1, a.payload, a.delivery)
    noteClaudeHookFailure(PANEL, 1, 'body_error_413')
    expect(verdicts).toEqual([expect.objectContaining({ dispatchId: a.delivery.dispatchId, verdict: 'frozen', reason: 'hook_failure:body_error_413' })])
    expect(claudeDeliveryHoldsWrites(PANEL, 1)).toBe(true)
    expect(armClaudeDelivery(PANEL, 1, b.payload, b.delivery)).toEqual({ ok: false, verdict: 'frozen', reason: 'hook_failure:body_error_413' })
    expect(settles).toContainEqual([PANEL, 1])
  })

  test('a hook failure with nothing pending still freezes and notifies the listener', () => {
    live()
    noteClaudeHookFailure(PANEL, 1, 'invalid_event')
    expect(verdicts).toEqual([])
    expect(getClaudeDeliveryFrozenReason(PANEL, 1)).toBe('hook_failure:invalid_event')
    expect(settles).toEqual([[PANEL, 1]])
  })

  test('replacement: the retired instance settles unconfirmed; the new one needs a fresh SessionStart', () => {
    const a = makePayload(1500)
    live(1)
    armClaudeDelivery(PANEL, 1, a.payload, a.delivery)
    noteClaudeHookFailure(PANEL, 1, 'x') // also frozen
    forgetClaudeDeliveryPanel(PANEL, 1)
    expect(isClaudeHookLive(PANEL, 1)).toBe(false)
    expect(claudeDeliveryHoldsWrites(PANEL, 1)).toBe(false)
    const b = makePayload(1500)
    expect(armClaudeDelivery(PANEL, 2, b.payload, b.delivery)).toEqual({ ok: false, verdict: 'unsupported', reason: 'hook_not_live' })
    live(2, 'session-new')
    expect(armClaudeDelivery(PANEL, 2, b.payload, b.delivery)).toEqual({ ok: true })
    // Stale instance id can neither settle nor arm.
    expect(settleClaudePrompt(PANEL, 1, 'session-1', b.payload)).toBeNull()
  })

  test('forgetting a panel with a pending entry never claims delivery', () => {
    const a = makePayload(1500)
    live()
    armClaudeDelivery(PANEL, 1, a.payload, a.delivery)
    forgetClaudeDeliveryPanel(PANEL, 1)
    expect(verdicts).toEqual([expect.objectContaining({ verdict: 'unconfirmed', reason: 'panel_gone' })])
  })
})

// ── G9 / criterion 4: prewrite refusals ─────────────────────────────────────

describe('prewrite validation', () => {
  test.each([0, 1])('no SessionStart → unsupported:hook_not_live (S8 no-live %i)', () => {
    const a = makePayload(1500)
    expect(armClaudeDelivery(PANEL, 1, a.payload, a.delivery)).toEqual({ ok: false, verdict: 'unsupported', reason: 'hook_not_live' })
    expect(claudeDeliveryHoldsWrites(PANEL, 1)).toBe(false)
  })

  test.each([0, 1])('preface + payload over 10,000 chars → unsupported:too_large (S8 over-10k %i)', () => {
    const a = makePayload(1500)
    const big = 'x'.repeat(10_000) + a.payload
    const delivery = { ...a.delivery, payloadSha256: createHash('sha256').update(big).digest('hex') }
    live()
    expect(armClaudeDelivery(PANEL, 1, big, delivery)).toEqual({ ok: false, verdict: 'unsupported', reason: 'too_large' })
  })

  test('exactly 10,000 chars of preface + payload is accepted', () => {
    const a = makePayload(1500)
    const pad = 'x'.repeat(CLAUDE_DELIVERY_MAX_CONTEXT_CHARS - CLAUDE_DELIVERY_RECOVERY_PREFACE.length - a.payload.length)
    const exact = pad + a.payload
    expect(validateClaudeDeliveryPayload(exact, { ...a.delivery, payloadSha256: createHash('sha256').update(exact).digest('hex') })).toBeNull()
    const over = 'x' + exact
    expect(validateClaudeDeliveryPayload(over, { ...a.delivery, payloadSha256: createHash('sha256').update(over).digest('hex') }))
      .toEqual({ verdict: 'unsupported', reason: 'too_large' })
  })

  test('sha mismatch, missing nonce line, a second nonce, or a bad nonce → payload_mismatch', () => {
    const a = makePayload(1500)
    const mismatch = { verdict: 'unsupported', reason: 'payload_mismatch' }
    expect(validateClaudeDeliveryPayload(a.payload + ' ', a.delivery)).toEqual(mismatch)
    const noTail = a.payload.replace(claudeDeliveryNonceTail(a.nonce), ' ⟦/bridge:inject⟧')
    expect(validateClaudeDeliveryPayload(noTail, { ...a.delivery, payloadSha256: createHash('sha256').update(noTail).digest('hex') })).toEqual(mismatch)
    const twice = `${a.nonce}\n${a.payload}`
    expect(validateClaudeDeliveryPayload(twice, { ...a.delivery, payloadSha256: createHash('sha256').update(twice).digest('hex') })).toEqual(mismatch)
    expect(validateClaudeDeliveryPayload(a.payload, { ...a.delivery, nonce: a.nonce.toUpperCase() })).toEqual(mismatch)
    expect(validateClaudeDeliveryPayload(a.payload, a.delivery)).toBeNull()
  })
})

// ── Criterion 2: every PTY write path's provenance ──────────────────────────

describe('PtyManager.write attributes foreign bytes', () => {
  function managerWithClaudeHandle(agentKey = 'claude') {
    const manager = new PtyManager()
    const written: string[] = []
    ;(manager as unknown as { handles: Map<string, unknown> }).handles.set(PANEL, {
      agentId: PANEL, agentKey, instanceId: 1, process: { write: (d: string) => written.push(d) },
      dutyInput: { version: 0, valid: false, frozen: false, purpose: null, payloadWritten: false, evidence: [] },
    })
    return { manager, written }
  }
  const b64 = (s: string) => Buffer.from(s).toString('base64')

  test.each([
    ['user keystrokes', 'user', undefined],
    ['an orchestrator send-keys write', 'orchestrator', { raw: true }],
  ] as const)('%s during the pending window → collision', (_label, source, opts) => {
    const { manager } = managerWithClaudeHandle()
    const a = makePayload(1500)
    live()
    armClaudeDelivery(PANEL, 1, a.payload, a.delivery)
    manager.write(PANEL, b64(a.payload), 'orchestrator', { raw: true, deliveryOwned: true })
    manager.write(PANEL, b64('\r'), 'orchestrator', { deliveryOwned: true })
    manager.write(PANEL, b64('x'), source, opts)
    expect(settleClaudePrompt(PANEL, 1, 'session-1', a.payload)?.verdict).toBe('collision')
  })

  test('the owned payload write and its CR are not foreign', () => {
    const { manager, written } = managerWithClaudeHandle()
    const a = makePayload(1500)
    live()
    armClaudeDelivery(PANEL, 1, a.payload, a.delivery)
    manager.write(PANEL, b64(a.payload), 'orchestrator', { raw: true, deliveryOwned: true })
    manager.write(PANEL, b64('\r'), 'orchestrator', { deliveryOwned: true })
    expect(written).toEqual([a.payload, '\r'])
    expect(settleClaudePrompt(PANEL, 1, 'session-1', a.payload)?.verdict).toBe('delivered')
  })
})
