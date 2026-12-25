// Guarded Claude delivery through the daemon's real orchestrator input path
// (ws/client.ts handleMessage): arm-before-write, one raw write + separate CR,
// queue-don't-drop (G3), frozen holds (G4), exactly-once verdicts (G5),
// prewrite refusals with no write (G9). The PTY is a recording fake.
import { afterAll, afterEach, beforeEach, describe, expect, jest, mock, test } from 'bun:test'
import { createHash, randomBytes } from 'node:crypto'
import WebSocket from 'ws'

const realClaudeUsage = { ...require('../pty/claude-usage.js') }
const realClaudeQuota = { ...require('../pty/claude-quota.js') }
const realMetrics = { ...require('../metrics.js') }
const realLifecycleLog = { ...require('../lifecycle-log.js') }
const realSpawnHelperHealth = { ...require('../pty/spawn-helper-health.js') }
mock.module('../pty/claude-usage.js', () => ({ ...realClaudeUsage, startClaudeUsageWatcher: mock(() => () => {}) }))
mock.module('../pty/claude-quota.js', () => ({
  ...realClaudeQuota, startClaudeQuotaWatcher: mock(() => {}), readTier: mock(() => 'pro'),
  triggerTick: mock(() => {}), __internalSetTickRef: mock(() => {}),
}))
mock.module('../metrics.js', () => ({ ...realMetrics, startMetricsRelay: mock(() => {}) }))
mock.module('../lifecycle-log.js', () => ({ ...realLifecycleLog, logLifecycle: mock(() => {}) }))
mock.module('../pty/spawn-helper-health.js', () => ({ ...realSpawnHelperHealth, isSpawnHelperHealthy: mock(() => true) }))
afterAll(() => {
  mock.module('../pty/claude-usage.js', () => ({ ...realClaudeUsage }))
  mock.module('../pty/claude-quota.js', () => ({ ...realClaudeQuota }))
  mock.module('../metrics.js', () => ({ ...realMetrics }))
  mock.module('../lifecycle-log.js', () => ({ ...realLifecycleLog }))
  mock.module('../pty/spawn-helper-health.js', () => ({ ...realSpawnHelperHealth }))
})

import { claudeDeliveryNonceTail, type ClaudeDeliveryRequest, type ClaudeDeliveryVerdict } from '@jerico/shared'
import {
  __test_handleMessage,
  __test_installClaudeDeliverySink,
  __test_observeTuiReadinessOutput,
  __test_recordOutput,
  __test_teardownPanelQueues,
  resetOrchTestState,
} from '../ws/client.js'
import { terminalOutbox } from '../ws/terminal-outbox.js'
import {
  __test_resetClaudeDelivery,
  claudeDeliveryHoldsWrites,
  forgetClaudeDeliveryPanel,
  noteClaudeForeignWrite,
  noteClaudeSessionStart,
  settleClaudePrompt,
} from '../hooks/claude-delivery.js'

interface Harness {
  agentId: string
  agentKey: string
  instanceId: number
  writes: Array<{ text: string; deliveryOwned: boolean }>
  sent: Array<Record<string, any>>
  manager: any
  ws: WebSocket
}

let seq = 0
const live = new Set<string>()

function harness(agentKey = 'claude'): Harness {
  const agentId = `gate-${agentKey}-${++seq}`
  const sent: Array<Record<string, any>> = []
  const writes: Harness['writes'] = []
  const ws = { readyState: WebSocket.OPEN as number, send: (data: string) => sent.push(JSON.parse(data)) } as unknown as WebSocket
  const h: Harness = { agentId, agentKey, instanceId: 1, writes, sent, ws, manager: undefined }
  h.manager = {
    getAgentKey: () => h.agentKey,
    getPanelInstanceId: () => h.instanceId,
    getSpawnAttemptId: () => `00000000-0000-4000-8000-${String(h.instanceId).padStart(12, '0')}`,
    getCurrentWs: () => ws,
    setPanelStartupGateState: () => {},
    write: (_id: string, data: string, _source?: string, opts?: { deliveryOwned?: boolean }) => {
      // The same attribution PtyManager.write applies (covered against the real class in claude-delivery.test.ts).
      if (h.agentKey === 'claude' && !opts?.deliveryOwned) noteClaudeForeignWrite(h.agentId, h.instanceId)
      writes.push({ text: Buffer.from(data, 'base64').toString('utf8'), deliveryOwned: opts?.deliveryOwned === true })
      return true
    },
    resize: (_id: string, cols: number, rows: number) => ({ cols, rows }),
    getLivePanels: () => [],
    unregisterSessionId: () => {},
    kill: () => {},
  }
  __test_installClaudeDeliverySink(h.manager)
  live.add(agentId)
  return h
}

/** Claude reaches READY (protocol marker + settle) and then goes idle. */
function readyAndIdle(h: Harness): void {
  __test_observeTuiReadinessOutput(h.agentId, h.agentKey, Buffer.from('\x1b[?2004h❯').toString('base64'), h.manager, { startupGateDetected: false })
  jest.advanceTimersByTime(500)
  __test_recordOutput(h.agentId, () => h.ws, h.manager)
  jest.advanceTimersByTime(3_100)
}

/** The model turn a submitted prompt starts: output, then the idle edge. */
function turn(h: Harness): void {
  jest.advanceTimersByTime(200)
  __test_recordOutput(h.agentId, () => h.ws, h.manager)
  jest.advanceTimersByTime(3_100)
}

function guarded(size = 1500) {
  const nonce = randomBytes(16).toString('hex')
  const dispatchId = `dispatch-${randomBytes(4).toString('hex')}`
  const tail = `Operative line.\n[Bridge completion contract] receiptId="r"${claudeDeliveryNonceTail(nonce)}`
  const text = `HEAD ${dispatchId}\n` + 'n'.repeat(size - Buffer.byteLength(`HEAD ${dispatchId}\n` + tail)) + tail
  const delivery: ClaudeDeliveryRequest = { v: 1, dispatchId, nonce, payloadSha256: createHash('sha256').update(text).digest('hex') }
  return { text, nonce, dispatchId, delivery }
}

async function send(h: Harness, text: string, opts: { dispatchId?: string; delivery?: ClaudeDeliveryRequest } = {}): Promise<void> {
  await __test_handleMessage({
    type: 'input', agentId: h.agentId, daemonId: 'd1', data: Buffer.from(text).toString('base64'),
    source: 'orchestrator', ownsSubmit: true, ...opts,
  } as any, h.ws, h.manager, {} as any, {} as any)
}

function verdicts(h: Harness): Array<{ state: string; hasTopLevelDispatchId: boolean } & ClaudeDeliveryVerdict> {
  return h.sent.filter(m => m.type === 'orch_submit_state' && m.delivery)
    .map(m => ({ state: m.state, hasTopLevelDispatchId: 'dispatchId' in m, ...m.delivery }))
}

/** FIX4: the guarded write is one bracketed paste; the armed payload is the unbracketed text. */
const bp = (text: string) => `\x1b[200~${text}\x1b[201~`
const texts = (h: Harness) => h.writes.map(w => w.text)

beforeEach(() => {
  jest.useFakeTimers()
  __test_resetClaudeDelivery()
  terminalOutbox.clear()
})
afterEach(() => {
  for (const agentId of live) resetOrchTestState(agentId)
  live.clear()
  __test_resetClaudeDelivery()
  jest.useRealTimers()
})

describe('arm before the single raw write', () => {
  test('one raw write of the exact payload, then a separate CR; delivered verdict on UPS', async () => {
    const h = harness()
    readyAndIdle(h)
    noteClaudeSessionStart(h.agentId, 1, 'sess')
    const a = guarded()
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    expect(h.writes).toEqual([{ text: bp(a.text), deliveryOwned: true }])
    expect(claudeDeliveryHoldsWrites(h.agentId, 1)).toBe(true)
    jest.advanceTimersByTime(1_000)
    expect(h.writes).toEqual([{ text: bp(a.text), deliveryOwned: true }, { text: '\r', deliveryOwned: true }])
    expect(settleClaudePrompt(h.agentId, 1, 'sess', a.text)?.verdict).toBe('delivered')
    expect(verdicts(h)).toEqual([{ state: 'submitted', hasTopLevelDispatchId: false, v: 1, dispatchId: a.dispatchId, verdict: 'delivered' }])
    expect(claudeDeliveryHoldsWrites(h.agentId, 1)).toBe(false)
  })

  test('a guarded input that arrives during startup is armed when it is finally written, not on receipt', async () => {
    const h = harness()
    const a = guarded()
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    expect(h.writes).toEqual([])
    expect(claudeDeliveryHoldsWrites(h.agentId, 1)).toBe(false)
    noteClaudeSessionStart(h.agentId, 1, 'sess') // SessionStart fires during Claude's own startup
    readyAndIdle(h)
    expect(texts(h)).toEqual([bp(a.text)])
    expect(claudeDeliveryHoldsWrites(h.agentId, 1)).toBe(true)
  })
})

describe('FIX4: bracketed paste for the guarded write', () => {
  test('direct write, queued flush and startup-gate release all bracket; the CR stays bare', async () => {
    const h = harness()
    readyAndIdle(h)
    noteClaudeSessionStart(h.agentId, 1, 'sess')
    const a = guarded()
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    expect(texts(h)[0]).toBe(`\x1b[200~${a.text}\x1b[201~`)
    jest.advanceTimersByTime(1_000)
    expect(texts(h)[1]).toBe('\r')
    // the ledger and the hook still compare the unbracketed payload
    expect(settleClaudePrompt(h.agentId, 1, 'sess', a.text)?.verdict).toBe('delivered')
  })

  test('an unguarded orchestrator write is never bracketed', async () => {
    const h = harness()
    readyAndIdle(h)
    await send(h, 'plain follow-up')
    expect(texts(h).some(t => t.includes('\x1b[200~'))).toBe(false)
  })

  test('a payload containing ESC is refused before any write (it could end the paste early)', async () => {
    const h = harness()
    readyAndIdle(h)
    noteClaudeSessionStart(h.agentId, 1, 'sess')
    const a = guarded()
    const evil = a.text.replace('HEAD', 'HEAD\x1b[201~rm -rf')
    const delivery = { ...a.delivery, payloadSha256: createHash('sha256').update(evil).digest('hex') }
    await send(h, evil, { dispatchId: a.dispatchId, delivery })
    expect(h.writes).toEqual([])
    expect(verdicts(h)).toEqual([{ state: 'pending', hasTopLevelDispatchId: false, v: 1, dispatchId: a.dispatchId, verdict: 'unsupported', reason: 'escape_in_payload' }])
  })
})

describe('G9: prewrite refusals write nothing', () => {
  test('sha mismatch → unsupported:payload_mismatch, emitted once, nothing written or queued', async () => {
    const h = harness()
    readyAndIdle(h)
    noteClaudeSessionStart(h.agentId, 1, 'sess')
    const a = guarded()
    await send(h, a.text + 'tampered', { dispatchId: a.dispatchId, delivery: a.delivery })
    turn(h)
    expect(h.writes).toEqual([])
    expect(verdicts(h)).toEqual([{ state: 'pending', hasTopLevelDispatchId: false, v: 1, dispatchId: a.dispatchId, verdict: 'unsupported', reason: 'payload_mismatch' }])
  })

  test('no fresh SessionStart → unsupported:hook_not_live, nothing written', async () => {
    const h = harness()
    readyAndIdle(h)
    const a = guarded()
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    turn(h)
    expect(h.writes).toEqual([])
    expect(verdicts(h)).toEqual([expect.objectContaining({ verdict: 'unsupported', reason: 'hook_not_live', state: 'pending' })])
  })

  test('a respawned instance invalidates the old SessionStart and stale arm', async () => {
    const h = harness()
    readyAndIdle(h)
    noteClaudeSessionStart(h.agentId, 1, 'sess-old')
    const a = guarded()
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    // Replacement: the manager retires instance 1 (settling its arm) and spawns 2.
    forgetClaudeDeliveryPanel(h.agentId, 1)
    resetOrchTestState(h.agentId)
    h.instanceId = 2
    h.writes.length = 0
    readyAndIdle(h)
    const b = guarded()
    await send(h, b.text, { dispatchId: b.dispatchId, delivery: b.delivery })
    expect(h.writes).toEqual([])
    expect(verdicts(h).map(v => [v.dispatchId, v.verdict, v.reason])).toEqual([
      [a.dispatchId, 'unconfirmed', 'panel_gone'],
      [b.dispatchId, 'unsupported', 'hook_not_live'],
    ])
    noteClaudeSessionStart(h.agentId, 2, 'sess-new')
    const c = guarded()
    await send(h, c.text, { dispatchId: c.dispatchId, delivery: c.delivery })
    expect(texts(h)).toEqual([bp(c.text)])
  })

  test('a non-Claude panel ignores the delivery field and writes as today', async () => {
    const h = harness('codex')
    __test_observeTuiReadinessOutput(h.agentId, 'codex', Buffer.from('\x1b[?2004h›').toString('base64'), h.manager, { startupGateDetected: false })
    jest.advanceTimersByTime(2_000)
    __test_recordOutput(h.agentId, () => h.ws, h.manager)
    jest.advanceTimersByTime(3_100)
    const a = guarded()
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    expect(h.writes).toEqual([{ text: a.text, deliveryOwned: false }])
    expect(verdicts(h)).toEqual([])
  })
})

describe('G3: queue, never drop, while a dispatch is pending', () => {
  test('a second guarded input and a plain orchestrator input are held, then written in order after settle', async () => {
    const h = harness()
    readyAndIdle(h)
    noteClaudeSessionStart(h.agentId, 1, 'sess')
    const a = guarded()
    const b = guarded()
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    jest.advanceTimersByTime(1_000) // CR for A
    await send(h, b.text, { dispatchId: b.dispatchId, delivery: b.delivery })
    await send(h, 'plain follow-up', { dispatchId: 'plain-1' })
    // Idle edges while A is pending release nothing.
    turn(h)
    turn(h)
    expect(texts(h)).toEqual([bp(a.text), '\r'])
    expect(verdicts(h)).toEqual([])

    expect(settleClaudePrompt(h.agentId, 1, 'sess', a.text)?.verdict).toBe('delivered')
    expect(texts(h)).toEqual([bp(a.text), '\r']) // never mid-turn
    turn(h) // A's model turn ends → B (guarded) is armed and written
    expect(texts(h)).toEqual([bp(a.text), '\r', bp(b.text)])
    jest.advanceTimersByTime(1_000)
    turn(h)
    expect(texts(h)).toEqual([bp(a.text), '\r', bp(b.text), '\r']) // plain input still held behind B
    expect(settleClaudePrompt(h.agentId, 1, 'sess', b.text)?.verdict).toBe('delivered')
    turn(h)
    expect(texts(h)).toEqual([bp(a.text), '\r', bp(b.text), '\r', 'plain follow-up'])
    expect(verdicts(h).map(v => [v.dispatchId, v.verdict])).toEqual([[a.dispatchId, 'delivered'], [b.dispatchId, 'delivered']])
  })

  test('too_large is refused on receipt, while a pending dispatch is still in flight; nothing is written for it', async () => {
    const h = harness()
    readyAndIdle(h)
    noteClaudeSessionStart(h.agentId, 1, 'sess')
    const a = guarded()
    const tooBig = guarded(9_900)
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    jest.advanceTimersByTime(1_000)
    await send(h, tooBig.text, { dispatchId: tooBig.dispatchId, delivery: tooBig.delivery })
    expect(verdicts(h).map(v => [v.dispatchId, v.verdict, v.reason])).toEqual([[tooBig.dispatchId, 'unsupported', 'too_large']])
    await send(h, 'after the refusal')
    settleClaudePrompt(h.agentId, 1, 'sess', a.text)
    turn(h)
    expect(texts(h)).toEqual([bp(a.text), '\r', 'after the refusal'])
  })

  test('a held guarded dispatch refused at write time is consumed and the next held entry still goes', async () => {
    const h = harness()
    const a = guarded()
    // Queued during startup; Claude's SessionStart never arrives (e.g. curl missing).
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    await send(h, 'plain after it')
    readyAndIdle(h)
    expect(verdicts(h).map(v => [v.dispatchId, v.verdict, v.reason])).toEqual([[a.dispatchId, 'unsupported', 'hook_not_live']])
    expect(texts(h)).toEqual(['plain after it'])
  })
})

describe('G4: a frozen panel holds every orchestrator write', () => {
  test('absent UPS → unconfirmed + frozen; queued and later guarded inputs get frozen, plain input is held', async () => {
    const h = harness()
    readyAndIdle(h)
    noteClaudeSessionStart(h.agentId, 1, 'sess')
    const a = guarded()
    const queued = guarded()
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    jest.advanceTimersByTime(1_000) // CR
    await send(h, queued.text, { dispatchId: queued.dispatchId, delivery: queued.delivery })
    jest.advanceTimersByTime(30_000) // no UPS
    expect(verdicts(h).map(v => [v.dispatchId, v.verdict, v.reason])).toEqual([
      [a.dispatchId, 'unconfirmed', 'ups_absent'],
      [queued.dispatchId, 'frozen', 'ups_absent'],
    ])
    const later = guarded()
    await send(h, later.text, { dispatchId: later.dispatchId, delivery: later.delivery })
    await send(h, 'plain while frozen', { dispatchId: 'plain-frozen' })
    for (let i = 0; i < 5; i++) turn(h)
    jest.advanceTimersByTime(120_000) // safety flush timers too
    expect(texts(h)).toEqual([bp(a.text), '\r'])
    expect(verdicts(h).map(v => [v.dispatchId, v.verdict, v.state])).toEqual([
      [a.dispatchId, 'unconfirmed', 'submitted'],
      [queued.dispatchId, 'frozen', 'pending'],
      [later.dispatchId, 'frozen', 'pending'],
    ])
    // A late UPS for A changes nothing.
    expect(settleClaudePrompt(h.agentId, 1, 'sess', a.text)).toBeNull()
    expect(verdicts(h)).toHaveLength(3)
  })
})

describe('G5: exactly one verdict per dispatch', () => {
  test('duplicate and late UPS after settle are unowned; a re-sent dispatch id is not re-emitted', async () => {
    const h = harness()
    readyAndIdle(h)
    noteClaudeSessionStart(h.agentId, 1, 'sess')
    const a = guarded()
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    jest.advanceTimersByTime(1_000)
    expect(settleClaudePrompt(h.agentId, 1, 'sess', Buffer.from(a.text).subarray(1022).toString())?.verdict).toBe('recovered')
    expect(settleClaudePrompt(h.agentId, 1, 'sess', a.text)).toBeNull()
    jest.advanceTimersByTime(60_000)
    turn(h)
    // The same dispatch re-delivered (e.g. a server retry) cannot produce a second verdict.
    await send(h, a.text + 'x', { dispatchId: a.dispatchId, delivery: a.delivery })
    expect(verdicts(h).map(v => v.verdict)).toEqual(['recovered'])
  })
})

describe('fix round 1, B2: a verdict produced while the WS is down is not lost', () => {
  test('held while CLOSED, sent on the reconnect replay, and replayed again on the next one', async () => {
    const h = harness()
    readyAndIdle(h)
    noteClaudeSessionStart(h.agentId, 1, 'sess')
    const a = guarded()
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    jest.advanceTimersByTime(1_000)
    ;(h.ws as unknown as { readyState: number }).readyState = WebSocket.CLOSED
    expect(settleClaudePrompt(h.agentId, 1, 'sess', 'not the payload at all, long enough')?.verdict).toBe('mismatch')
    expect(verdicts(h)).toEqual([])
    ;(h.ws as unknown as { readyState: number }).readyState = WebSocket.OPEN
    terminalOutbox.replay(h.ws)
    expect(verdicts(h).map(v => [v.dispatchId, v.verdict])).toEqual([[a.dispatchId, 'mismatch']])
    terminalOutbox.replay(h.ws)
    expect(verdicts(h).map(v => [v.dispatchId, v.verdict])).toEqual([[a.dispatchId, 'mismatch'], [a.dispatchId, 'mismatch']])
  })
})

describe('fix round 1, M1: no queued guarded dispatch disappears without a verdict', () => {
  test('exit/kill teardown with 2 guarded items in the busy queue → 2 panel_gone verdicts', async () => {
    const h = harness()
    readyAndIdle(h)
    noteClaudeSessionStart(h.agentId, 1, 'sess')
    __test_recordOutput(h.agentId, () => h.ws, h.manager) // panel is working: input queues
    const x = guarded()
    const y = guarded()
    await send(h, x.text, { dispatchId: x.dispatchId, delivery: x.delivery })
    await send(h, y.text, { dispatchId: y.dispatchId, delivery: y.delivery })
    expect(h.writes).toEqual([])
    __test_teardownPanelQueues(h.agentId)
    expect(verdicts(h).map(v => [v.dispatchId, v.verdict, v.reason])).toEqual([
      [x.dispatchId, 'unconfirmed', 'panel_gone'],
      [y.dispatchId, 'unconfirmed', 'panel_gone'],
    ])
  })

  test('respawn while one is armed and 2 are held: the armed one and both held ones each get one verdict', async () => {
    const h = harness()
    readyAndIdle(h)
    noteClaudeSessionStart(h.agentId, 1, 'sess')
    const a = guarded()
    const b = guarded()
    const c = guarded()
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    jest.advanceTimersByTime(1_000)
    await send(h, b.text, { dispatchId: b.dispatchId, delivery: b.delivery })
    await send(h, c.text, { dispatchId: c.dispatchId, delivery: c.delivery })
    // What the manager's generation retirement and the exit handler do.
    forgetClaudeDeliveryPanel(h.agentId, 1)
    __test_teardownPanelQueues(h.agentId)
    __test_teardownPanelQueues(h.agentId) // a second wipe emits nothing new
    expect(verdicts(h).map(v => [v.dispatchId, v.verdict, v.reason])).toEqual([
      [a.dispatchId, 'unconfirmed', 'panel_gone'],
      [b.dispatchId, 'unconfirmed', 'panel_gone'],
      [c.dispatchId, 'unconfirmed', 'panel_gone'],
    ])
    expect(texts(h)).toEqual([bp(a.text), '\r'])
  })
})

describe('fix round 3 (live smoke): the idle-edge submit CR belongs to the delivery', () => {
  /** Output arrives after the payload write, so the settle timer defers the CR to the working→idle edge. */
  function submitViaIdleEdge(h: Harness): void {
    jest.advanceTimersByTime(500)
    __test_recordOutput(h.agentId, () => h.ws, h.manager) // panel echoes / starts working
    jest.advanceTimersByTime(600) // settle timer at 1 s finds it working → submit_pending_event
    expect(h.writes.filter(w => w.text === '\r')).toEqual([])
    jest.advanceTimersByTime(3_100) // working→idle edge → CR from the idle-edge path
  }

  test('a whole delivery submitted on the idle edge is delivered, not a collision', async () => {
    const h = harness()
    readyAndIdle(h)
    noteClaudeSessionStart(h.agentId, 1, 'sess')
    const a = guarded(1796)
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    submitViaIdleEdge(h)
    expect(settleClaudePrompt(h.agentId, 1, 'sess', a.text)?.verdict).toBe('delivered')
    expect(verdicts(h).map(v => v.verdict)).toEqual(['delivered'])
    expect(h.writes).toEqual([{ text: bp(a.text), deliveryOwned: true }, { text: '\r', deliveryOwned: true }])
  })

  test('the idle-edge CR starts the UPS timer: no UPS → unconfirmed, never a dispatch pending forever', async () => {
    const h = harness()
    readyAndIdle(h)
    noteClaudeSessionStart(h.agentId, 1, 'sess')
    const a = guarded()
    await send(h, a.text, { dispatchId: a.dispatchId, delivery: a.delivery })
    submitViaIdleEdge(h)
    jest.advanceTimersByTime(30_000)
    expect(verdicts(h).map(v => [v.verdict, v.reason])).toEqual([['unconfirmed', 'ups_absent']])
  })
})
