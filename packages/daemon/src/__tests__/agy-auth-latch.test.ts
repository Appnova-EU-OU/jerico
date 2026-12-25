import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  __test_deliverOrchestratorCommand as deliver,
  __test_observeTuiReadinessOutput as observe,
  __test_resetTuiStartupState as reset,
  __test_getTuiPendingInputCount as pending,
} from '../ws/client.js'

const unsigned = '\x1b[?2004hWelcome to the Antigravity CLI. You are currently not signed in.\nSelect login method:\n> 1. Google OAuth\n2. Use a Google Cloud project\n'
const signed = '\x1b[2J\x1b[HAntigravity CLI 1.3.3 (Google AI Pro)\nGemini 3.5 Flash (Medium)\n> \n? for shortcuts\n'
const realCapture = fs.readFileSync(path.join(import.meta.dir, '../__fixtures__/agy-1.3.3-authenticated-transient-login-menu.raw'))
const realRedraw = Buffer.from('\x1bM\x1b[J\x1b[H')
const redrawAt = realCapture.indexOf(realRedraw)
if (redrawAt < 0) throw new Error('real agy fixture has no observed redraw')
const realMenu = realCapture.subarray(0, redrawAt)
const realComposer = Buffer.from('Antigravity CLI 1.3.3 (Google AI Pro)\r\nGemini 3.8 Flash · medium\r\n> \r\n? for shortcuts\r\n')

let home: string
let previousHome: string | undefined
const ids: string[] = []

function harness() {
  const agentId = `agy-latch-${randomUUID()}`
  ids.push(agentId)
  const states: Array<Record<string, unknown>> = []
  const writes: string[] = []
  const ws = { readyState: 1, send: () => {} }
  const manager = {
    getAgentKey: () => 'agy',
    getPanelInstanceId: () => 1,
    getCurrentWs: () => ws,
    setPanelStartupGateState: (_id: string, state: Record<string, unknown>) => states.push(state),
    write: (_id: string, data: string) => { writes.push(Buffer.from(data, 'base64').toString('utf8')); return true },
  }
  const observation = { startupGateDetected: false }
  return {
    agentId, states, writes,
    queue: () => deliver(agentId, 'agy', 'held turn', manager as never, ws as never),
    output: (bytes: Buffer | string) => observe(agentId, 'agy', (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)).toString('base64'), manager as never, observation),
    pending: () => pending(agentId),
  }
}

beforeEach(() => {
  jest.useFakeTimers()
  previousHome = process.env.HOME
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-agy-latch-'))
  process.env.HOME = home
})

afterEach(() => {
  for (const id of ids.splice(0)) reset(id)
  jest.useRealTimers()
  if (previousHome === undefined) delete process.env.HOME
  else process.env.HOME = previousHome
  fs.rmSync(home, { recursive: true, force: true })
})

test('transient login menu releases only after a settled current authenticated composer', () => {
  const h = harness()
  h.queue()
  h.output(unsigned)
  expect(h.states.at(-1)).toMatchObject({ phase: 'blocked', reason: 'authentication_required', blockerId: 'agy-auth-unsigned-menu' })
  h.output(signed)
  jest.advanceTimersByTime(1_499)
  expect(h.writes).toEqual([])
  expect(h.pending()).toBe(1)
  jest.advanceTimersByTime(1_000)
  expect(h.states.at(-1)).toMatchObject({ phase: 'ready' })
  expect(h.writes).toHaveLength(1)
  expect(h.pending()).toBe(0)
})

test('persistent unsigned menu, including a leaked footer overlay, never releases', () => {
  const h = harness()
  h.queue()
  h.output(unsigned)
  h.output('Notice overlay\n? for shortcuts\nSelect login method:\n> 1. Google OAuth\n')
  jest.advanceTimersByTime(10_000)
  expect(h.states.at(-1)).toMatchObject({ phase: 'blocked', blockerId: 'agy-auth-unsigned-menu' })
  expect(h.writes).toEqual([])
  expect(h.pending()).toBe(1)
})

test('a footer in historical output cannot release without a full repaint', () => {
  const h = harness()
  h.queue()
  h.output(unsigned)
  h.output(signed.replace('\x1b[2J', ''))
  jest.advanceTimersByTime(3_000)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
})

test('menu reappearance cancels a candidate and a later repaint starts a new settle', () => {
  const h = harness()
  h.queue()
  h.output(unsigned)
  h.output(signed)
  jest.advanceTimersByTime(1_000)
  h.output('\x1b[2J\x1b[HSelect login method:\n> 1. Google OAuth\n? for shortcuts\n')
  jest.advanceTimersByTime(3_000)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
  h.output(signed)
  jest.advanceTimersByTime(2_500)
  expect(h.states.at(-1)?.phase).toBe('ready')
  expect(h.writes).toHaveLength(1)
})

test('same-chunk menu and later complete repaint use the post-menu frame', () => {
  const h = harness()
  h.queue()
  h.output(unsigned + signed)
  jest.advanceTimersByTime(2_500)
  expect(h.states.at(-1)?.phase).toBe('ready')
  expect(h.writes).toHaveLength(1)
})

test('real transient menu plus observed redraw alone still leaves login rows visible', () => {
  const h = harness()
  h.queue()
  h.output(realMenu)
  expect(h.states.at(-1)).toMatchObject({ phase: 'blocked', blockerId: 'agy-auth-unsigned-menu' })
  h.output(Buffer.concat([realRedraw, realComposer]))
  jest.advanceTimersByTime(2_500)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
  h.output(Buffer.concat([Buffer.from('\x1b[2J\x1b[H'), realComposer]))
  jest.advanceTimersByTime(2_500)
  expect(h.states.at(-1)?.phase).toBe('ready')
  expect(h.writes).toHaveLength(1)
})

test('erase-below before home cannot hide a login menu still on screen', () => {
  const h = harness()
  h.queue()
  h.output(unsigned.replace('Select login method:', '\n\nSelect login method:'))
  h.output('\x1b[J\x1b[HAntigravity CLI 1.3.3 (Google AI Pro)\nGemini 3.5 Flash (Medium)\n> \n? for shortcuts\n')
  jest.advanceTimersByTime(2_600)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
})

test('erasing the current composer during settlement cancels release', () => {
  const h = harness()
  h.queue()
  h.output(unsigned)
  h.output(signed)
  jest.advanceTimersByTime(700)
  h.output('\x1b[3;1H\x1b[2KLoading, no composer')
  jest.advanceTimersByTime(2_600)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
})

test('erase-above removes signed composer evidence before settlement', () => {
  const h = harness()
  h.queue()
  h.output(unsigned)
  h.output(signed)
  jest.advanceTimersByTime(700)
  h.output('\x1b[4;1H\x1b[1J')
  jest.advanceTimersByTime(2_600)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
  expect(h.pending()).toBe(1)
})

test('unmodeled display controls invalidate composer evidence until a full repaint', () => {
  // Round 4: the screen is a real terminal emulator now, so only a control that
  // actually changes the visible viewport invalidates the composer. The others
  // (save cursor, IND, a leave with no enter, ignored 9J/9K, window op, OSC 1337)
  // leave the authenticated composer on screen and are covered by the next test.
  for (const control of ['\x1b[?1047h']) {
    const h = harness()
    h.queue()
    h.output(unsigned)
    h.output(signed)
    h.output(control)
    jest.advanceTimersByTime(2_600)
    expect(h.states.at(-1)?.phase).toBe('blocked')
    expect(h.writes).toEqual([])
    h.output(signed)
    jest.advanceTimersByTime(2_600)
    expect(h.states.at(-1)?.phase).toBe('ready')
    expect(h.writes).toHaveLength(1)
  }
})

test('controls that leave the viewport unchanged do not invalidate the composer', () => {
  for (const control of ['\x1b7', '\x1bD', '\x1b[?1049l', '\x1b[9J', '\x1b[9K', '\x1b[1t', '\x1b]1337;File=inline=1\x07']) {
    const h = harness()
    h.queue()
    h.output(unsigned)
    h.output(signed)
    h.output(control)
    jest.advanceTimersByTime(2_600)
    expect({ control, phase: h.states.at(-1)?.phase, writes: h.writes.length }).toEqual({ control, phase: 'ready', writes: 1 })
  }
})

test('erase-scrollback alone does not clear the visible login menu', () => {
  const h = harness()
  h.queue()
  h.output(unsigned)
  h.output('\x1b[3J\x1b[HAntigravity CLI 1.3.3 (Google AI Pro)\nGemini 3.5 Flash (Medium)\n> \n? for shortcuts\n')
  jest.advanceTimersByTime(2_600)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
})

test('home then erase-below also forms a post-menu redraw', () => {
  const h = harness()
  h.queue()
  h.output(realMenu)
  h.output(Buffer.concat([Buffer.from('\x1b[H\x1b[0J'), realComposer]))
  jest.advanceTimersByTime(2_500)
  expect(h.states.at(-1)?.phase).toBe('ready')
  expect(h.writes).toHaveLength(1)
})

test('one redraw marker or a distant pair cannot release the menu', () => {
  // The third shape (home, 33 blanks, erase-below) is NOT here any more: on a real
  // terminal it wipes row 0 and everything below, so the menu really is gone
  // (covered as a release control in agy-auth-latch-15x.test.ts).
  for (const redraw of ['\x1b[H', '\x1b[J']) {
    const h = harness()
    h.queue()
    h.output(realMenu)
    h.output(Buffer.concat([Buffer.from(redraw), realComposer]))
    jest.advanceTimersByTime(5_000)
    expect(h.states.at(-1)?.phase).toBe('blocked')
    expect(h.writes).toEqual([])
  }
})

test('real capture as-is stays blocked on the workspace trust prompt', () => {
  const h = harness()
  h.queue()
  h.output(realCapture)
  jest.advanceTimersByTime(5_000)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
})

test('real redraw survives chunk splits but a split trust prompt stays blocked', () => {
  for (const width of [1, 2, 3, 5, 11, 29]) {
    const recovered = harness()
    const trust = harness()
    recovered.queue()
    trust.queue()
    const signedStream = Buffer.concat([realMenu, realRedraw, Buffer.from('\x1b[2J\x1b[H'), realComposer])
    for (let i = 0; i < signedStream.length; i += width) recovered.output(signedStream.subarray(i, i + width))
    for (let i = 0; i < realCapture.length; i += width) trust.output(realCapture.subarray(i, i + width))
    jest.advanceTimersByTime(2_500)
    expect(recovered.states.at(-1)?.phase).toBe('ready')
    expect(recovered.writes).toHaveLength(1)
    expect(trust.states.at(-1)?.phase).toBe('blocked')
    expect(trust.writes).toEqual([])
  }
})

test('random byte partitions preserve signed recovery and unsigned refusal', () => {
  for (let seed = 1; seed <= 16; seed++) {
    const signedHarness = harness()
    const unsignedHarness = harness()
    signedHarness.queue()
    unsignedHarness.queue()
    const stream = Buffer.from(unsigned + signed)
    let offset = 0
    let state = seed
    while (offset < stream.length) {
      state = (state * 1103515245 + 12345) & 0x7fffffff
      const end = Math.min(stream.length, offset + 1 + state % 13)
      signedHarness.output(stream.subarray(offset, end))
      offset = end
    }
    offset = 0
    const unsignedStream = Buffer.from(unsigned)
    while (offset < unsignedStream.length) {
      state = (state * 1103515245 + 12345) & 0x7fffffff
      const end = Math.min(unsignedStream.length, offset + 1 + state % 13)
      unsignedHarness.output(unsignedStream.subarray(offset, end))
      offset = end
    }
    jest.advanceTimersByTime(2_500)
    expect(signedHarness.states.at(-1)?.phase).toBe('ready')
    expect(signedHarness.writes).toHaveLength(1)
    expect(unsignedHarness.states.at(-1)?.phase).toBe('blocked')
    expect(unsignedHarness.writes).toEqual([])
  }
})
