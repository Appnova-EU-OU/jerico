// A context reset that happens while the daemon's server socket is down must
// still reach the server (rules review R1: C3 / F6). Otherwise a compaction
// with nothing cached is never counted and the panel reads as fresh forever.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { RulesContextEventMessage, RulesInjection } from '@jerico/shared'
import { __test_clearPanelRules, setPanelRules } from '../rules/cache.js'
import {
  __test_clearPendingRulesContextEvents,
  acknowledgeRulesContextEvent,
  flushPendingRulesContextEvents,
  respondSessionStart,
  setRulesContextAcknowledgements,
} from '../hooks/session-start-rules.js'

const AGENT = 'claude-queued'
const INSTANCE = 3
const RULES: RulesInjection = {
  packId: 'builtin', packVersion: 1, digest: 'e'.repeat(64),
  text: '[JERICO RULES · builtin v1 · digest eeeeeeeeeeee · role orchestrator]\nQueued rule.', chars: 82,
}
const TEXT_DIGEST = createHash('sha256').update(RULES.text).digest('hex')

/** The hook response as the receiver hands it over: `end()` finishes it. */
class FakeResponse extends EventEmitter {
  writeHead(): this { return this }
  end(): void { this.emit('finish') }
}

const sent: RulesContextEventMessage[] = []
const socket = (readyState: number) => ({ readyState, send: (data: string) => { sent.push(JSON.parse(data) as RulesContextEventMessage) } })

function sessionStart(source: 'startup' | 'compact' | 'clear', ws: ReturnType<typeof socket>): void {
  respondSessionStart(new FakeResponse() as never, { agentId: AGENT, instanceId: INSTANCE, source, ws: ws as never })
}

beforeEach(() => {
  __test_clearPanelRules()
  __test_clearPendingRulesContextEvents()
  sent.length = 0
})

describe('context events while the server socket is down', () => {
  test('are queued and sent once the daemon is connected again', () => {
    setPanelRules(AGENT, RULES)
    sessionStart('compact', socket(3))
    expect(sent).toEqual([])
    expect(flushPendingRulesContextEvents(socket(1) as never, () => true)).toBe(1)
    expect(sent).toEqual([{ type: 'rules_context_event', agentId: AGENT, panelInstanceId: INSTANCE, source: 'compact', delivered: true, digest: RULES.digest, textDigest: TEXT_DIGEST, eventId: expect.any(String) }])
    expect(flushPendingRulesContextEvents(socket(1) as never, () => true)).toBe(0)
  })

  test('keep only the latest event per panel', () => {
    sessionStart('compact', socket(3))
    setPanelRules(AGENT, RULES)
    sessionStart('clear', socket(3))
    expect(flushPendingRulesContextEvents(socket(1) as never, () => true)).toBe(1)
    expect(sent.map(event => [event.source, event.delivered])).toEqual([['clear', true]])
  })

  test('drop an event for a PTY instance that is no longer live', () => {
    sessionStart('compact', socket(3))
    expect(flushPendingRulesContextEvents(socket(1) as never, (agentId, instance) => agentId === AGENT && instance === INSTANCE + 1)).toBe(0)
    expect(sent).toEqual([])
  })

  test('go straight out when the socket is open', () => {
    sessionStart('compact', socket(1))
    expect(sent).toHaveLength(1)
    expect(flushPendingRulesContextEvents(socket(1) as never, () => true)).toBe(0)
  })
})

// Review R2-03: an event the daemon sent can still be lost (the socket dies
// before the server applies it, or the server cannot place the panel yet).
// A server that says so at registration acknowledges every event it settles;
// until then the daemon keeps the event and sends it again after a reconnect,
// under the same id, which the server counts once.
describe('with server acknowledgements (rulesContextAckV1)', () => {
  beforeEach(() => setRulesContextAcknowledgements(true))
  afterEach(() => setRulesContextAcknowledgements(false))

  test('an event sent on an open socket is kept, and sent again after a reconnect, until acknowledged', () => {
    sessionStart('compact', socket(1))
    expect(sent).toHaveLength(1)
    const eventId = sent[0]!.eventId!
    expect(eventId).toMatch(/^[0-9a-f-]{36}$/)
    expect(flushPendingRulesContextEvents(socket(1) as never, () => true)).toBe(1)
    expect(sent[1]).toEqual(sent[0]!)
    expect(acknowledgeRulesContextEvent(AGENT, eventId)).toBe(true)
    expect(flushPendingRulesContextEvents(socket(1) as never, () => true)).toBe(0)
  })

  test('acknowledging an older event leaves the newer one queued', () => {
    sessionStart('compact', socket(1))
    const older = sent[0]!.eventId!
    sessionStart('clear', socket(1))
    expect(acknowledgeRulesContextEvent(AGENT, older)).toBe(false)
    expect(flushPendingRulesContextEvents(socket(1) as never, () => true)).toBe(1)
    expect(sent.at(-1)?.source).toBe('clear')
  })

  test('without them (an older server) an event is kept only until it is sent', () => {
    setRulesContextAcknowledgements(false)
    sessionStart('compact', socket(1))
    expect(flushPendingRulesContextEvents(socket(1) as never, () => true)).toBe(0)
  })
})

describe('client wiring (reachable from the production paths)', () => {
  const client = readFileSync(path.join(import.meta.dir, '..', 'ws', 'client.ts'), 'utf8')

  test('registration turns acknowledgements on from the server capability before the queue is flushed', () => {
    const at = client.indexOf("if (msg.type === 'daemon_registered') {")
    expect(at).toBeGreaterThan(-1)
    const end = client.indexOf('\n      }\n', at)
    expect(end).toBeGreaterThan(at)
    const block = client.slice(at, end)
    const enable = block.indexOf('setRulesContextAcknowledgements(msg.capabilities?.rulesContextAckV1 === true)')
    const flush = block.indexOf('flushPendingRulesContextEvents(currentWs')
    expect(enable).toBeGreaterThan(-1)
    expect(flush).toBeGreaterThan(enable)
  })

  test('the server acknowledgement reaches the queue', async () => {
    setRulesContextAcknowledgements(true)
    try {
      sessionStart('compact', socket(1))
      const eventId = sent[0]!.eventId!
      const { __test_handleMessage } = await import('../ws/client.js')
      const { PtyManager } = await import('../pty/manager.js')
      await __test_handleMessage({ type: 'rules_context_event_ack', agentId: AGENT, eventId } as never,
        socket(1) as never, new PtyManager(), {} as never, { getLivePanels: () => [] } as never)
      expect(flushPendingRulesContextEvents(socket(1) as never, () => true)).toBe(0)
    } finally {
      setRulesContextAcknowledgements(false)
    }
  })
})
