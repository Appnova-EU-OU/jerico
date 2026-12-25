// Completion notices through the real handleMessage input path, with a recording
// fake PTY and a fake clock. The queue and the draft tracker have their own files.
import { afterAll, afterEach, beforeEach, describe, expect, jest, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import WebSocket from 'ws'

const realClaudeUsage = { ...require('../pty/claude-usage.js') }
const realClaudeQuota = { ...require('../pty/claude-quota.js') }
const realMetrics = { ...require('../metrics.js') }
const realLifecycleLog = { ...require('../lifecycle-log.js') }
mock.module('../pty/claude-usage.js', () => ({ ...realClaudeUsage, startClaudeUsageWatcher: mock(() => () => {}) }))
mock.module('../pty/claude-quota.js', () => ({
  ...realClaudeQuota, startClaudeQuotaWatcher: mock(() => {}), readTier: mock(() => 'pro'),
  triggerTick: mock(() => {}), __internalSetTickRef: mock(() => {}),
}))
mock.module('../metrics.js', () => ({ ...realMetrics, startMetricsRelay: mock(() => {}) }))
mock.module('../lifecycle-log.js', () => ({ ...realLifecycleLog, logLifecycle: mock(() => {}) }))
afterAll(() => {
  mock.module('../pty/claude-usage.js', () => ({ ...realClaudeUsage, default: realClaudeUsage }))
  mock.module('../pty/claude-quota.js', () => ({ ...realClaudeQuota, default: realClaudeQuota }))
  mock.module('../metrics.js', () => ({ ...realMetrics, default: realMetrics }))
  mock.module('../lifecycle-log.js', () => ({ ...realLifecycleLog, default: realLifecycleLog }))
})

import * as client from '../ws/client.js'
const { __test_handleMessage, __test_observeTuiReadinessOutput, __test_recordOutput, __test_teardownPanelQueues, resetOrchTestState } = client

const MINUTE = 60_000
const FOOTER = '\r\n────────────────\r\n  ? for shortcuts'
const EMPTY_PROMPT = '\x1b[2J\x1b[H────\r\n❯ ' + FOOTER
const MENU = '\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No, and tell Claude what to do differently (esc)'

let seq = 0
const live = new Set<string>()

function harness(agentKey = 'claude') {
  const agentId = `notice-rel-${++seq}`
  const writes: string[] = []
  const sent: Array<Record<string, any>> = []
  const ws = { readyState: WebSocket.OPEN as number, send: (d: string) => sent.push(JSON.parse(d)) } as unknown as WebSocket
  const state = { instance: 1 }
  const manager: any = {
    getAgentKey: () => agentKey,
    getPanelInstanceId: () => state.instance,
    getSpawnAttemptId: () => `00000000-0000-4000-8000-${String(state.instance).padStart(12, '0')}`,
    getCurrentWs: () => ws,
    setPanelStartupGateState: () => {},
    write: (_id: string, data: string) => { writes.push(Buffer.from(data, 'base64').toString('utf8')); return true },
    resize: (_i: string, c: number, r: number) => ({ cols: c, rows: r }),
    getPtySize: () => ({ cols: 100, rows: 30 }),
    getLivePanels: () => [],
    unregisterSessionId: () => {},
    kill: () => {},
  }
  live.add(agentId)
  return { agentId, agentKey, writes, sent, ws, manager, state }
}
type H = ReturnType<typeof harness>

function send(h: H, msg: Record<string, unknown>): void {
  void __test_handleMessage({ agentId: h.agentId, daemonId: 'd1', ...msg } as any, h.ws, h.manager, {} as any, {} as any)
}
/** PTY output: what the panel's output callback does with one chunk. */
function output(h: H, text: string): void {
  __test_recordOutput(h.agentId, () => h.ws, h.manager)
  const modern = (client as any).__test_noteNoticeOutput
  if (modern) modern(h.agentId, text)
  else (client as any).__test_notePromptOutput?.(h.agentId, text)
}
const agyStartup = JSON.parse(readFileSync(new URL('../__fixtures__/agy-1.5.4-authenticated-startup.chunks.json', import.meta.url), 'utf8')) as Array<{ data: string }>
const READY: Record<string, string> = { agy: Buffer.concat(agyStartup.map(c => Buffer.from(c.data, 'base64'))).toString(), kimi: 'context: 0% (0/256k)' }
function readyAndIdle(h: H): void {
  __test_observeTuiReadinessOutput(h.agentId, h.agentKey, Buffer.from(READY[h.agentKey] ?? '\x1b[?2004h❯').toString('base64'), h.manager, { startupGateDetected: false })
  jest.advanceTimersByTime(h.agentKey === 'claude' ? 500 : 4_000)
  output(h, EMPTY_PROMPT)
  jest.advanceTimersByTime(3_100)
}
const notice = (h: H, id: string, kind = 'worker.done') => send(h, {
  type: 'input', source: 'orchestrator', ownsSubmit: true, notice: true, watchId: id, idempotencyKey: `${id}:${kind}`, kind, closure: 'verdict',
  data: Buffer.from(text(id)).toString('base64'),
})
const text = (id: string) => `[BRIDGE-ORCH] event=worker.done completionId=${id}`
const type = (h: H, keys: string) => send(h, { type: 'input', source: 'user', data: Buffer.from(keys).toString('base64') })
const observed = (h: H, id: string, ageMs = 0, panelInstanceId = 1) => send(h, { type: 'notice_observed', panelInstanceId, completionId: id, ageMs })
const turn = (h: H, event: 'turn_ended' | 'turn_failed', instance = 1) => (client as any).noteNoticeTurnEvent?.(h.agentId, instance, event)
const noticeBytes = (h: H) => h.writes.filter(w => w.includes('[BRIDGE-ORCH]'))

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => {
  for (const id of live) { __test_teardownPanelQueues(id); resetOrchTestState(id) }
  live.clear()
  jest.useRealTimers()
})

describe('a handled completion starts no turn', () => {
  test('two notices that arrive in a busy turn, both read, then the turn ends: zero writes', () => {
    const h = harness(); readyAndIdle(h)
    output(h, 'working')
    notice(h, 'a'); notice(h, 'b')
    observed(h, 'a'); observed(h, 'b')
    turn(h, 'turn_ended')
    jest.advanceTimersByTime(10 * MINUTE)
    expect(h.writes).toEqual([])
  })

  test('the read arrives before the notice, and the notice is replayed: zero writes', () => {
    const h = harness(); readyAndIdle(h)
    observed(h, 'a'); turn(h, 'turn_ended')
    notice(h, 'a'); notice(h, 'a')
    jest.advanceTimersByTime(10 * MINUTE)
    expect(h.writes).toEqual([])
  })

  test('five sealed workers: the first notice wakes the orchestrator, it reads the rest in that turn: one write', () => {
    const h = harness(); readyAndIdle(h)
    for (const id of ['1', '2', '3', '4', '5']) notice(h, id)
    jest.advanceTimersByTime(1_500)
    output(h, 'working')
    jest.advanceTimersByTime(30_000)
    for (const id of ['1', '2', '3', '4', '5']) observed(h, id)
    output(h, EMPTY_PROMPT)
    turn(h, 'turn_ended')
    jest.advanceTimersByTime(20 * MINUTE)
    expect(h.writes).toEqual([text('1'), '\r'])
  })

  test('a read by an older panel instance is ignored', () => {
    const h = harness(); h.state.instance = 2; readyAndIdle(h)
    output(h, 'working')
    notice(h, 'a')
    observed(h, 'a', 0, 1); turn(h, 'turn_ended', 1); turn(h, 'turn_ended', 2)
    jest.advanceTimersByTime(10_000)
    expect(h.writes).toEqual([text('a'), '\r'])
  })
})

describe('an unhandled completion always wakes the orchestrator, once', () => {
  test('an empty Claude prompt with a footer on an idle panel: written without the 20 s wait', () => {
    const h = harness(); readyAndIdle(h)
    notice(h, 'a')
    jest.advanceTimersByTime(1_500)
    expect(h.writes).toEqual([text('a'), '\r'])
    jest.advanceTimersByTime(20 * MINUTE)
    expect(h.writes).toEqual([text('a'), '\r'])
  })

  test('read, then the turn fails, then an idle event: one write', () => {
    const h = harness(); readyAndIdle(h)
    output(h, 'working'); notice(h, 'a'); observed(h, 'a')
    jest.advanceTimersByTime(10)
    turn(h, 'turn_failed'); turn(h, 'turn_ended')
    jest.advanceTimersByTime(10 * MINUTE)
    expect(h.writes).toEqual([text('a'), '\r'])
  })

  test('read, interrupted without a hook, then the notice behind it starts a turn that ends: both are written', () => {
    const h = harness(); readyAndIdle(h)
    output(h, 'working'); notice(h, 'a'); notice(h, 'b'); observed(h, 'a')
    jest.advanceTimersByTime(10_000)
    expect(h.writes).toEqual([text('b'), '\r'])
    output(h, EMPTY_PROMPT); turn(h, 'turn_ended')
    jest.advanceTimersByTime(10_000)
    expect(h.writes).toEqual([text('b'), '\r', text('a'), '\r'])
  })

  test('read, interrupted, then a human prompt whose turn ends normally: written', () => {
    const h = harness(); readyAndIdle(h)
    output(h, 'working'); notice(h, 'a'); observed(h, 'a')
    jest.advanceTimersByTime(5_000)
    type(h, 'something else'); type(h, '\r')
    output(h, 'working')
    jest.advanceTimersByTime(1_000)
    turn(h, 'turn_ended')
    jest.advanceTimersByTime(10_000)
    expect(h.writes).toEqual(['something else', '\r', text('a'), '\r'])
  })

  for (const [agentKey, what, start] of [
    ['claude', 'task payload', (h: H) => send(h, { type: 'input', source: 'orchestrator', ownsSubmit: true, data: Buffer.from('task').toString('base64') })],
    ['kimi', 'task payload', (h: H) => send(h, { type: 'input', source: 'orchestrator', ownsSubmit: true, data: Buffer.from('task').toString('base64') })],
    ['kimi', 'a permissions change', (h: H) => client.injectApplyNotice(h.agentId, 'permissions', h.manager)],
    ['agy', 'a permissions change', (h: H) => client.injectApplyNotice(h.agentId, 'permissions', h.manager)],
    ['kimi', 'a persona', (h: H) => send(h, { type: 'persona_apply', personaId: 'p1' })],
  ] as Array<[string, string, (h: H) => void]>) {
    test(`read, interrupted, then ${what} on ${agentKey} whose turn ends normally: the wake-up is kept`, () => {
      const h = harness(agentKey); readyAndIdle(h)
      output(h, 'working'); notice(h, 'a'); observed(h, 'a')
      jest.advanceTimersByTime(5_000)
      const before = h.writes.length
      start(h)
      expect(h.writes.length).toBeGreaterThan(before)
      jest.advanceTimersByTime(1_500)
      output(h, EMPTY_PROMPT)
      turn(h, 'turn_ended')
      jest.advanceTimersByTime(2 * MINUTE)
      expect(noticeBytes(h).filter(w => w.includes(text('a')))).toHaveLength(1)
    })
  }

  for (const [what, untilEnter] of [
    ['the idle edge', (_h: H) => jest.advanceTimersByTime(10_000)],
    ['the force timer', (h: H) => {
      for (let i = 0; i < 100 && !h.writes.includes('\r'); i++) { jest.advanceTimersByTime(1_000); output(h, 'tick') }
    }],
  ] as Array<[string, (h: H) => void]>) {
    test(`read before the deferred Enter of ${what}, interrupted, then that turn ends normally: the wake-up is kept`, () => {
      const h = harness(); readyAndIdle(h)
      output(h, 'working'); notice(h, 'a')
      client.injectApplyNotice(h.agentId, 'permissions', h.manager)
      jest.advanceTimersByTime(1_500)
      expect(h.writes).not.toContain('\r')
      observed(h, 'a')
      untilEnter(h)
      expect(h.writes).toContain('\r')
      output(h, EMPTY_PROMPT)
      turn(h, 'turn_ended')
      jest.advanceTimersByTime(2 * MINUTE)
      expect(noticeBytes(h).filter(w => w.includes(text('a')))).toHaveLength(1)
    })
  }

  test('read without any hook: nothing at 59 s of idle, one write after 60 s', () => {
    const h = harness(); readyAndIdle(h)
    output(h, 'working'); notice(h, 'a'); observed(h, 'a')
    jest.advanceTimersByTime(59_000)
    expect(h.writes).toEqual([])
    jest.advanceTimersByTime(3_000)
    expect(h.writes).toEqual([text('a'), '\r'])
  })

  test('two unread notices are separate turns', () => {
    const h = harness(); readyAndIdle(h)
    notice(h, 'a'); notice(h, 'b')
    jest.advanceTimersByTime(5_000)
    expect(h.writes).toEqual([text('a'), '\r'])
    output(h, EMPTY_PROMPT); turn(h, 'turn_ended')
    jest.advanceTimersByTime(5_000)
    expect(h.writes).toEqual([text('a'), '\r', text('b'), '\r'])
  })

  test('a panel whose output never stops is written at 10 minutes', () => {
    const h = harness(); readyAndIdle(h)
    output(h, 'tick'); notice(h, 'a')
    for (let i = 0; i < 595; i++) { jest.advanceTimersByTime(1_000); output(h, 'tick') }
    expect(h.writes).toEqual([])
    for (let i = 0; i < 10; i++) { jest.advanceTimersByTime(1_000); output(h, 'tick') }
    expect(h.writes).toEqual([text('a'), '\r'])
  })

  test('an agent that takes text and Enter in one write waits for idle as well', () => {
    const h = harness('agy'); readyAndIdle(h)
    output(h, 'working'); notice(h, 'a')
    expect(h.writes).toEqual([])
  })

  test('a PTY that throws on write does not throw out of a timer or a hook', () => {
    const h = harness(); readyAndIdle(h)
    const write = h.manager.write
    output(h, 'working'); notice(h, 'a')
    h.manager.write = () => { throw new Error('pty closed') }
    expect(() => jest.advanceTimersByTime(10_000)).not.toThrow()
    expect(() => turn(h, 'turn_ended')).not.toThrow()
    h.manager.write = write
    notice(h, 'b')
    jest.advanceTimersByTime(300)
    expect(h.writes).toEqual([text('b')])
    h.manager.write = () => { throw new Error('pty closed') }
    expect(() => jest.advanceTimersByTime(2_000)).not.toThrow()
  })

  test('a notice whose write throws does not strand the notices behind it', () => {
    const h = harness(); readyAndIdle(h)
    const write = h.manager.write
    output(h, 'working'); notice(h, 'a'); notice(h, 'b')
    h.manager.write = () => { throw new Error('EAGAIN') }
    jest.advanceTimersByTime(5_000)
    h.manager.write = write
    jest.advanceTimersByTime(2 * MINUTE)
    expect(h.writes).toEqual([text('b'), '\r'])
  })

  for (const failure of ['returns false', 'throws']) {
    test(`the Enter ${failure} while the socket cannot send: nothing leaves the timer and the held keys are released`, () => {
      const h = harness(); readyAndIdle(h)
      const write = h.manager.write
      notice(h, 'a')
      jest.advanceTimersByTime(300)
      type(h, 'h'); type(h, 'i')
      h.manager.write = (id: string, data: string, source: string) => {
        if (source !== 'orchestrator') return write(id, data)
        if (failure === 'throws') throw new Error('pty closed')
        return false
      }
      ;(h.ws as any).send = () => { throw new Error('WebSocket is not open: readyState 0 (CONNECTING)') }
      ;(h.ws as any).readyState = WebSocket.CONNECTING
      expect(() => jest.advanceTimersByTime(1_000)).not.toThrow()
      expect(h.writes).toEqual([text('a'), 'h', 'i'])
    })
  }

  test('a panel that exits takes its notices with it', () => {
    const h = harness(); readyAndIdle(h)
    type(h, 'draft'); notice(h, 'a')
    __test_teardownPanelQueues(h.agentId)
    jest.advanceTimersByTime(20 * MINUTE)
    expect(noticeBytes(h)).toEqual([])
  })
})

describe('human text stays exactly as typed', () => {
  for (const draft of ['please stop the deploy', 'raise coverage to 80%', 'rename a -> b, then x >']) {
    test(`draft "${draft}" for 30 minutes: zero notice bytes, then one notice after Enter`, () => {
      const h = harness(); readyAndIdle(h)
      type(h, draft)
      output(h, `\x1b[2;3H${draft}`)
      jest.advanceTimersByTime(3_100)
      notice(h, 'a')
      jest.advanceTimersByTime(30 * MINUTE)
      expect(h.writes).toEqual([draft])
      type(h, '\r')
      output(h, 'working')
      jest.advanceTimersByTime(1_000)
      expect(h.writes).toEqual([draft, '\r'])
      output(h, EMPTY_PROMPT); turn(h, 'turn_ended')
      jest.advanceTimersByTime(10_000)
      expect(h.writes).toEqual([draft, '\r', text('a'), '\r'])
    })
  }

  test('the UI sees that a notice waits behind a draft, and that it no longer does', () => {
    const h = harness(); readyAndIdle(h)
    type(h, 'draft')
    notice(h, 'a')
    const states = () => h.sent.filter(m => m.type === 'orch_submit_state').map(m => m.state)
    expect(states()).toEqual(['pending'])
    observed(h, 'a'); turn(h, 'turn_ended')
    jest.advanceTimersByTime(10 * MINUTE)
    expect(states()).toEqual(['pending', 'submitted'])
    expect(h.writes).toEqual(['draft'])
  })

  test('a key between the notice text and its Enter is written after the Enter', () => {
    const h = harness(); readyAndIdle(h)
    notice(h, 'a')
    jest.advanceTimersByTime(300)
    expect(h.writes).toEqual([text('a')])
    output(h, 'echo')
    type(h, 'h'); type(h, 'i')
    expect(h.writes).toEqual([text('a')])
    jest.advanceTimersByTime(1_000)
    expect(h.writes).toEqual([text('a'), '\r', 'h', 'i'])
  })

  test('a terminal reply is not delayed by a pending notice Enter and is not a draft', () => {
    const h = harness(); readyAndIdle(h)
    type(h, '\x1b[I')
    notice(h, 'a')
    jest.advanceTimersByTime(300)
    type(h, '\x1b[40;1R')
    expect(h.writes).toEqual(['\x1b[I', text('a'), '\x1b[40;1R'])
  })

  test('no write into a menu or permission prompt; one write after it is answered', () => {
    const h = harness(); readyAndIdle(h)
    output(h, MENU)
    notice(h, 'a')
    jest.advanceTimersByTime(30 * MINUTE)
    expect(h.writes).toEqual([])
    type(h, '1')
    output(h, EMPTY_PROMPT)
    jest.advanceTimersByTime(10_000)
    expect(h.writes).toEqual(['1', text('a'), '\r'])
  })

  test('a menu that opens between the text and its Enter is not answered by the Enter', () => {
    const h = harness(); readyAndIdle(h)
    notice(h, 'a')
    jest.advanceTimersByTime(300)
    output(h, MENU)
    jest.advanceTimersByTime(60_000)
    expect(h.writes).toEqual([text('a')])
    type(h, '1')                              // the human can still answer
    expect(h.writes).toEqual([text('a'), '1'])
    output(h, EMPTY_PROMPT)
    jest.advanceTimersByTime(2_000)
    expect(h.writes).toEqual([text('a'), '1', '\r'])
  })
})

describe('a pending notice Enter and a person who types', () => {
  function typedAfterMenu() {
    const h = harness(); readyAndIdle(h)
    notice(h, 'a')
    jest.advanceTimersByTime(300)
    output(h, MENU)
    jest.advanceTimersByTime(1_000)
    type(h, '\r')                             // answers the menu
    output(h, EMPTY_PROMPT)
    for (const key of 'no wait') type(h, key)
    return h
  }

  test('text typed while the Enter waited for a menu is never submitted by Bridge', () => {
    const h = typedAfterMenu()
    jest.advanceTimersByTime(30 * MINUTE)
    expect(h.writes).toEqual([text('a'), '\r', ...'no wait'])
  })

  test('the person submits it together with the notice text, and the next notice follows that turn', () => {
    const h = typedAfterMenu()
    notice(h, 'b')
    jest.advanceTimersByTime(5 * MINUTE)
    type(h, '\r')
    output(h, 'working')
    jest.advanceTimersByTime(1_000)
    expect(h.writes).toEqual([text('a'), '\r', ...'no wait', '\r'])
    output(h, EMPTY_PROMPT); turn(h, 'turn_ended')
    jest.advanceTimersByTime(10_000)
    expect(h.writes.slice(-2)).toEqual([text('b'), '\r'])
  })

  test('a menu answered with arrow and Enter leaves no draft: the notice is still submitted', () => {
    const h = harness(); readyAndIdle(h)
    notice(h, 'a')
    jest.advanceTimersByTime(300)
    output(h, MENU)
    jest.advanceTimersByTime(1_000)
    type(h, '\x1b[B'); type(h, '\r')
    output(h, EMPTY_PROMPT)
    jest.advanceTimersByTime(2_000)
    expect(h.writes).toEqual([text('a'), '\x1b[B', '\r', '\r'])
  })

  for (const [name, replace] of [
    ['a permissions change', (h: H) => client.injectApplyNotice(h.agentId, 'other', h.manager)],
    ['a persona', (h: H) => send(h, { type: 'persona_apply', personaId: 'p1', systemPrompt: 'other' })],
  ] as Array<[string, (h: H) => void]>) {
    test(`${name} that replaces the pending Enter releases the held keys in order`, () => {
      const h = harness(); readyAndIdle(h)
      notice(h, 'a')
      jest.advanceTimersByTime(300)
      for (const key of 'xyz') type(h, key)
      expect(h.writes).toEqual([text('a')])
      replace(h)
      jest.advanceTimersByTime(10 * MINUTE)
      expect(h.writes.filter(w => /^[xyz]$/.test(w))).toEqual(['x', 'y', 'z'])
      expect(h.writes[1]).toContain('other')
    })
  }
})

describe('task payload is delivered as before', () => {
  const payload = (h: H, body: string) => send(h, { type: 'input', source: 'orchestrator', ownsSubmit: true, dispatchId: body, data: Buffer.from(body).toString('base64') })

  test('an idle panel gets it at once, also over a draft', () => {
    const h = harness(); readyAndIdle(h)
    type(h, 'draft')
    payload(h, 'task')
    jest.advanceTimersByTime(1_500)
    expect(h.writes).toEqual(['draft', 'task', '\r'])
  })

  test('payload that arrives while a notice Enter is pending follows as its own turn', () => {
    const h = harness(); readyAndIdle(h)
    notice(h, 'a')
    jest.advanceTimersByTime(300)
    payload(h, 'task')
    expect(h.writes).toEqual([text('a')])
    jest.advanceTimersByTime(1_000)
    output(h, 'working')
    jest.advanceTimersByTime(5_000)
    expect(h.writes).toEqual([text('a'), '\r', 'task', '\r'])
  })
})
