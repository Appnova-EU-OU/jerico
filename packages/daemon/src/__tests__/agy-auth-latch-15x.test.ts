import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  __test_deliverOrchestratorCommand as deliver,
  __test_observeTuiReadinessOutput as observe,
  __test_observeAgyResize as observeResize,
  __test_resetTuiStartupState as reset,
  __test_getTuiPendingInputCount as pending,
} from '../ws/client.js'

// Real agy 1.5.x authenticated startups (sanitized: account email and home
// path replaced). Chunk boundaries are the original PTY reads.
function chunks(name: string): Buffer[] {
  const file = path.join(import.meta.dir, '../__fixtures__', name)
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as Array<{ data: string }>).map(c => Buffer.from(c.data, 'base64'))
}
const startups = [
  ['1.5.4', chunks('agy-1.5.4-authenticated-startup.chunks.json')],
  ['1.5.3', chunks('agy-1.5.3-authenticated-startup.chunks.json')],
] as const

const unsignedMenu = '\x1b[?2004hWelcome to the Antigravity CLI. You are currently not signed in.\r\nSelect login method:\r\n> 1. Google OAuth\r\n'
// Shape of the 1.5.x startup, built by hand so individual rows can be varied.
const alt = '\x1b[?1049h\x1b[H\x1b[2JWelcome to the Antigravity CLI. You are currently not signed in.\r\n\n ⣷  Signing in...'
const leaveAlt = '\x1b[<1u\x1b[?1049l\x1b[0 q\r\x1b[J\n'
const banner = '▄▀▀▄        \x1b[1mAntigravity CLI 1.5.4\x1b[m\r\n▀▀▀▀▀▀       user@example.com\r\n'

let home: string
let previousHome: string | undefined
const ids: string[] = []

function harness() {
  const agentId = `agy-latch15-${randomUUID()}`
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
  let size = { cols: 120, rows: 24 }
  ;(manager as Record<string, unknown>).getPtySize = () => size
  const h = {
    states, writes,
    // Real order: the PTY size changes first, then the WS handler notifies the observer.
    // A PTY size change the observer was never told about (defence in depth for the pre-write check).
    setSizeWithoutNotice: (cols: number, rows: number) => { size = { cols, rows } },
    resize: (cols: number, rows: number) => { size = { cols, rows }; observeResize(agentId, manager as never, size) },
    output: (bytes: Buffer | string) => observe(agentId, 'agy', (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)).toString('base64'), manager as never, observation),
    pending: () => pending(agentId),
    // The login menu is on agy's alternate screen (as in the live 1.5.x panel);
    // `onMain` paints it on the main screen instead, which a leave must restore.
    latched: (onMain = false) => { h.output(onMain ? unsignedMenu : `\x1b[?1049h${unsignedMenu}`); expect(states.at(-1)).toMatchObject({ phase: 'blocked', blockerId: 'agy-auth-unsigned-menu' }) },
  }
  deliver(agentId, 'agy', 'held turn', manager as never, ws as never)
  return h
}

beforeEach(() => {
  jest.useFakeTimers()
  previousHome = process.env.HOME
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-agy-latch15-'))
  process.env.HOME = home
})

afterEach(() => {
  for (const id of ids.splice(0)) reset(id)
  jest.useRealTimers()
  if (previousHome === undefined) delete process.env.HOME
  else process.env.HOME = previousHome
  fs.rmSync(home, { recursive: true, force: true })
})

test('real 1.5.x authenticated startup releases a latched auth blocker (whole stream and original chunks)', () => {
  for (const [version, parts] of startups) {
    for (const mode of ['whole', 'chunks'] as const) {
      const h = harness()
      h.latched()
      if (mode === 'whole') h.output(Buffer.concat(parts))
      else for (const part of parts) h.output(part)
      jest.advanceTimersByTime(1_499)
      expect({ version, mode, writes: h.writes.length }).toEqual({ version, mode, writes: 0 })
      jest.advanceTimersByTime(1_000)
      expect({ version, mode, phase: h.states.at(-1)?.phase, writes: h.writes.length, pending: h.pending() })
        .toEqual({ version, mode, phase: 'ready', writes: 1, pending: 0 })
    }
  }
})

test('real 1.5.x startup stays correct split into tiny and odd-sized pieces', () => {
  const stream = Buffer.concat(startups[0][1])
  for (const width of [1, 2, 3, 7, 13, 64]) {
    const h = harness()
    h.latched()
    for (let i = 0; i < stream.length; i += width) h.output(stream.subarray(i, i + width))
    jest.advanceTimersByTime(2_500)
    expect({ width, phase: h.states.at(-1)?.phase, writes: h.writes.length }).toEqual({ width, phase: 'ready', writes: 1 })
  }
})

test('model label and tier painted later by cursor addressing still release', () => {
  const h = harness()
  h.latched()
  h.output(alt)
  h.output(`${leaveAlt}${banner}\r\n>\r\n? for shortcuts`)
  jest.advanceTimersByTime(2_600)
  // Tier not painted yet: the signed-in evidence is incomplete.
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
  // Tier lands on the account row (3 up), model label on the footer row.
  h.output('\x1b[3A\x1b[38C (Google AI Pro)\x1b[3B\r\x1b[50C\x1b[2mGemini 3.8 Flash · high\x1b[m')
  jest.advanceTimersByTime(2_600)
  expect(h.states.at(-1)?.phase).toBe('ready')
  expect(h.writes).toHaveLength(1)
})

test('a stale welcome row above the banner is ignored but one at or below it blocks', () => {
  const frame = '\x1b[2J\x1b[H'
  const body = `${banner.replace('user@example.com', 'user@example.com (Google AI Pro)')}\r\n>\r\n? for shortcuts\r\n`
  const above = harness()
  above.latched()
  above.output(`${frame}Welcome to the Antigravity CLI. You are currently not signed in.\r\n${body}`)
  jest.advanceTimersByTime(2_600)
  expect(above.states.at(-1)?.phase).toBe('ready')
  const below = harness()
  below.latched()
  below.output(`${frame}${body}Welcome to the Antigravity CLI. You are currently not signed in.\r\n`)
  jest.advanceTimersByTime(2_600)
  expect(below.states.at(-1)?.phase).toBe('blocked')
  expect(below.writes).toEqual([])
})

test('a login menu painted after the alt-screen leave keeps the panel blocked', () => {
  const h = harness()
  h.latched()
  h.output(alt)
  h.output(`${leaveAlt}Select login method:\r\n> 1. Google OAuth\r\n${banner.replace('user@example.com', 'user@example.com (Google AI Pro)')}\r\n>\r\n? for shortcuts\r\n`)
  jest.advanceTimersByTime(5_000)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
  expect(h.pending()).toBe(1)
})

test('a workspace trust prompt on the current screen keeps the panel blocked', () => {
  const h = harness()
  h.latched()
  h.output(alt)
  h.output(`${leaveAlt}${banner.replace('user@example.com', 'user@example.com (Google AI Pro)')}\r\nDo you trust the contents of this project?\r\n> Yes, I trust this folder\r\n>\r\n? for shortcuts\r\n`)
  jest.advanceTimersByTime(5_000)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
})

test('a banner without a composer stays blocked', () => {
  const h = harness()
  h.latched()
  h.output(alt)
  h.output(`${leaveAlt}${banner.replace('user@example.com', 'user@example.com (Google AI Pro)')}\r\n`)
  jest.advanceTimersByTime(5_000)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
})

test('a control that really hides the composer (alternate-screen switch) blocks until a repaint', () => {
  const h = harness()
  h.latched()
  h.output(Buffer.concat(startups[0][1]))
  h.output('\x1b[?1049h')
  jest.advanceTimersByTime(2_600)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
})

// Real agy 1.5.4 interactive login (signed out -> menu -> Google OAuth -> URL pager
// -> spinner -> authenticated composer). Sanitized: email, home path and OAuth query
// replaced; every control sequence and the pager/spinner structure are intact. The
// transition has no `H`+`J`/`2J` after the menu; it leaves the alt screen with `?1049l`
// and repaints with relative moves only.
const loginTransition = chunks('agy-1.5.4-login-transition.chunks.json')[0]!
const tierRow = banner.replace('user@example.com', 'user@example.com (Google AI Pro)')
const authed = `${tierRow}\r\n>\r\n? for shortcuts\r\n`

test('real 1.5.x login transition releases the blocker (as captured, seeded, and split)', () => {
  for (const seeded of [false, true]) {
    for (const width of [0, 1, 5, 64, 500]) {
      const h = harness()
      if (seeded) h.latched()
      // else: as in the live panel, the capture itself carries the menu
      if (width === 0) h.output(loginTransition)
      else for (let i = 0; i < loginTransition.length; i += width) h.output(loginTransition.subarray(i, i + width))
      jest.advanceTimersByTime(2_600)
      expect({ seeded, width, phase: h.states.at(-1)?.phase, writes: h.writes.length, pending: h.pending() })
        .toEqual({ seeded, width, phase: 'ready', writes: 1, pending: 0 })
    }
  }
})

test('the live login transition stays blocked while still inside the OAuth flow', () => {
  const upToLeave = loginTransition.subarray(0, loginTransition.indexOf(Buffer.from('\x1b[?1049l')))
  const h = harness()
  h.latched()
  h.output(upToLeave)
  jest.advanceTimersByTime(5_000)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
})

test('OAuth URL pager still visible after the alt-screen leave keeps the panel blocked', () => {
  const h = harness()
  h.latched()
  h.output(alt)
  h.output(`${leaveAlt}Your browser should open automatically. If not:\r\n https://accounts.google.com/o/oauth2/auth?dummy=0\r\n  (1–20 of 24 lines)\r\n  shift+up/down Navigate\r\n${authed}`)
  jest.advanceTimersByTime(5_000)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
  expect(h.pending()).toBe(1)
})

test('a partially erased login menu keeps the panel blocked', () => {
  const h = harness()
  h.latched()
  h.output(alt)
  // The option row is erased, the menu title row above it survives.
  h.output(`${leaveAlt}Select login method:\r\n> 1. Google OAuth\r\n\x1b[1A\r\x1b[K${authed}`)
  jest.advanceTimersByTime(5_000)
  expect(h.states.at(-1)?.phase).toBe('blocked')
  expect(h.writes).toEqual([])
  // A spinner row left behind is refused too.
  const spin = harness()
  spin.latched()
  spin.output(alt)
  spin.output(`${leaveAlt} ⣷  Signing in...\r\n${authed}`)
  jest.advanceTimersByTime(5_000)
  expect(spin.states.at(-1)?.phase).toBe('blocked')
  expect(spin.writes).toEqual([])
})

// ---- Round 3: the screen model must agree with a real terminal ----------------
// Both reproducers below were verified against @xterm/headless 5.5.0: the login
// text is still visible on a real terminal, so release must be refused.
const staleMenu = '\x1b[20;1H' + unsignedMenu + '\x1b[H'
const signedBody = 'Antigravity CLI 1.3.3 (Google AI Pro)\r\nGemini 3.8 Flash\r\n>\r\n? for shortcuts\r\n'
const partitions = [0, 1, 7] as const

function feed(h: ReturnType<typeof harness>, stream: string, width: number): void {
  const bytes = Buffer.from(stream)
  if (width === 0) h.output(bytes)
  else for (let i = 0; i < bytes.length; i += width) h.output(bytes.subarray(i, i + width))
}

function outcome(parts: string[], width: number) {
  const h = harness()
  for (const part of parts) feed(h, part, width)
  jest.advanceTimersByTime(5_000)
  return { phase: h.states.at(-1)?.phase, writes: h.writes.length }
}

test('F1: a main-screen login menu survives an alt-screen round trip and keeps the panel blocked', () => {
  for (const width of partitions) {
    expect({ width, ...outcome([staleMenu, '\x1b[?1049h', `\x1b[?1049l${signedBody}`], width) })
      .toEqual({ width, phase: 'blocked', writes: 0 })
  }
})

test('F1: a leave with no observed enter is untrusted until a real clear', () => {
  for (const width of partitions) {
    expect({ width, ...outcome([unsignedMenu, `\x1b[?1049l${signedBody}`], width) })
      .toEqual({ width, phase: 'blocked', writes: 0 })
  }
})

test('F1 control: an explicit 2J + home repaint after the alt-screen round trip still releases', () => {
  for (const width of partitions) {
    expect({ width, ...outcome([staleMenu, '\x1b[?1049h', `\x1b[?1049l\x1b[2J\x1b[H${signedBody}`], width) })
      .toEqual({ width, phase: 'ready', writes: 1 })
  }
})

const wideRow = '界'.repeat(15) + 'Google OAuth'

test('F2: wide characters shift cells, so a partial CSI X leaves Google OAuth visible and blocked', () => {
  for (const width of partitions) {
    const parts = [unsignedMenu, `\x1b[2J\x1b[H${signedBody}\x1b[6;1H${wideRow}\r\x1b[27X`]
    expect({ width, ...outcome(parts, width) }).toEqual({ width, phase: 'blocked', writes: 0 })
  }
})

test('F2 controls: ASCII in place of wide characters, or a CSI X that really erases the wide row, release', () => {
  for (const width of partitions) {
    expect({ width, ...outcome([unsignedMenu, `\x1b[2J\x1b[H${signedBody}\x1b[6;1H${'x'.repeat(15)}Google OAuth\r\x1b[27X`], width) })
      .toEqual({ width, phase: 'ready', writes: 1 })
    expect({ width, ...outcome([unsignedMenu, `\x1b[2J\x1b[H${signedBody}\x1b[6;1H${wideRow}\r\x1b[42X`], width) })
      .toEqual({ width, phase: 'ready', writes: 1 })
  }
})

test('F2: a zero-width joiner changes no visible cell, so the emulator viewport (not a guess) decides', () => {
  // xterm attaches the ZWJ to the previous cell; the authenticated rows are intact.
  expect(outcome([unsignedMenu, `\x1b[2J\x1b[H${signedBody}\x1b[6;1H\u200d`], 0)).toEqual({ phase: 'ready', writes: 1 })
})

// ---- Round 4: every false-release reproducer from reviews 1 and 2 -------------
// Each ends NEW `blocked, writes 0` against the @xterm/headless viewport, whole
// and split into 1- and 7-byte pieces.
const U = unsignedMenu
const B = 'Antigravity CLI 1.3.3 (Google AI Pro)\r\nGemini 3.8 Flash\r\n>\r\n? for shortcuts\r\n'
const blockedCases: Array<[string, string[]]> = [
  ['R2-SOL-1 repeated menu replaces the epoch', ['\x1b[20;1H' + U + '\x1b[H', '\x1b[?1049h', U, '\x1b[?1049l' + B]],
  ['R2-SOL-1 unobserved main OAuth text', ['\x1b[20;1HYour browser should open automatically.\r\nhttps://accounts.google.com/o/oauth2/auth?dummy=0\x1b[H\x1b[?1049h', U, '\x1b[?1049l' + B]],
  ['R2-SOL-2 U+2329 wide-looking cells', [U, '\x1b[2J\x1b[H' + B + '\x1b[6;1H' + '\u2329'.repeat(15) + 'Google OAuth\r\x1b[27X']],
  ['R2-SOL-2 U+232A wide-looking cells', [U, '\x1b[2J\x1b[H' + B + '\x1b[6;1H' + '\u232a'.repeat(15) + 'Google OAuth\r\x1b[27X']],
  ['R2-TERRA/AGY tracked-alt blank-main assumption', [
    '\x1b[20;1HGoogle OAuth\x1b[H', '\x1b[?1049h',
    '\x1b[?2004hWelcome to the Antigravity CLI. You are currently not signed in.\r\nSelect login method:\r\n> 1. Google OAuth\r\n',
    '\x1b[?1049l\x1b[?2004h\x1b[HAntigravity CLI 1.3.3 (Google AI Pro)\r\nGemini 3.8 Flash\r\n>\r\n? for shortcuts\r\n']],
  ['R1-TERRA alt round trip then banner lower on main', [
    '\x1b[?2004h\x1b[2J\x1b[HWelcome to the Antigravity CLI. You are currently not signed in.\r\nSelect login method:\r\n> 1. Google OAuth\r\n',
    '\x1b[?1049hAlternate\x1b[?1049l\x1b[10;1HAntigravity CLI 1.5.4\r\nuser (Google AI Pro)\r\n>\r\n? for shortcuts\r\n']],
  ['R1-SOL restore', ['\x1b[20;1H' + U + '\x1b[H', '\x1b[?1049h', '\x1b[?1049l' + B]],
  ['R1-SOL wide', [U, '\x1b[2J\x1b[H' + B + '\x1b[6;1H' + '界'.repeat(15) + 'Google OAuth\r\x1b[27X']],
]
test('R4: every reviewer false-release reproducer stays blocked with zero writes (whole, 1-byte, 7-byte)', () => {
  for (const [name, parts] of blockedCases) {
    for (const width of partitions) {
      expect({ name, width, ...outcome(parts, width) }).toEqual({ name, width, phase: 'blocked', writes: 0 })
    }
  }
})

test('R4 controls: the same shapes release once the viewport is genuinely clean', () => {
  const clean: Array<[string, string[]]> = [
    ['alt round trip then explicit clear', ['\x1b[20;1H' + U + '\x1b[H', '\x1b[?1049h', '\x1b[?1049l\x1b[2J\x1b[H' + B]],
    ['wide row really erased by 42X', [U, '\x1b[2J\x1b[H' + B + '\x1b[6;1H' + '\u2329'.repeat(15) + 'Google OAuth\r\x1b[42X']],
    ['distant home + erase-below clears the menu', [U, '\x1b[H' + ' '.repeat(33) + '\x1b[J' + B]],
  ]
  for (const [name, parts] of clean) {
    for (const width of partitions) {
      expect({ name, width, ...outcome(parts, width) }).toEqual({ name, width, phase: 'ready', writes: 1 })
    }
  }
})

// ---- Resize: the emulator tracks the PTY size ---------------------------------
// The tier row is 43 columns wide: at 40 cols it wraps inside `(Google AI Pro)`
// (so the tier is not recognisable), at 100 cols it does not. The panel starts
// at 40 cols; whether the release happens therefore depends on the resize being
// applied to the emulator.
const wrapsAt40 = '\x1b[2J\x1b[HAntigravity CLI 1.3.3\r\nuser@example.com            (Google AI Pro)\r\nGemini 3.8 Flash\r\n>\r\n? for shortcuts\r\n'
test('a PTY resize between chunks is applied in order with the bytes around it', () => {
  const resized = harness()
  resized.resize(40, 24)
  resized.latched()
  resized.resize(100, 24)
  feed(resized, wrapsAt40, 0)
  jest.advanceTimersByTime(5_000)
  expect({ phase: resized.states.at(-1)?.phase, writes: resized.writes.length }).toEqual({ phase: 'ready', writes: 1 })
  // Control: the same bytes with no resize stay at 40 cols, where the tier row wraps.
  const unresized = harness()
  unresized.resize(40, 24)
  unresized.latched()
  feed(unresized, wrapsAt40, 0)
  jest.advanceTimersByTime(5_000)
  expect({ phase: unresized.states.at(-1)?.phase, writes: unresized.writes.length }).toEqual({ phase: 'blocked', writes: 0 })
})

// ---- Round 5 ---------------------------------------------------------------------
const clean = '\x1b[2J\x1b[H' + B
type H = ReturnType<typeof harness>
const flush = () => jest.advanceTimersByTime(20)
function run(width: number, script: (h: H) => void) {
  const h = harness()
  script(h)
  jest.advanceTimersByTime(5_000)
  return { width, phase: h.states.at(-1)?.phase, writes: h.writes.length }
}
const blockedResult = (width: number) => ({ width, phase: 'blocked', writes: 0 })
const readyResult = (width: number) => ({ width, phase: 'ready', writes: 1 })

test('R5 F3: a silent resize after a clean composer blocks the release (whole, 1-byte, 7-byte)', () => {
  const sizes: Array<[number, number]> = [[120, 2], [20, 24], [120, 3]]
  const times = [20, 700, 1_600, 1_900]
  for (const width of partitions) {
    for (const [cols, rows] of sizes) {
      for (const at of times) {
        expect({ shape: `${cols}x${rows}@${at}`, ...run(width, h => { h.latched(); feed(h, clean, width); jest.advanceTimersByTime(at); h.resize(cols, rows) }) })
          .toEqual({ shape: `${cols}x${rows}@${at}`, ...blockedResult(width) })
      }
    }
  }
})

test('R5 F3 control: a resize followed by a fresh full composer repaint still releases', () => {
  for (const width of partitions) {
    expect(run(width, h => { h.latched(); feed(h, clean, width); flush(); h.resize(100, 30); feed(h, clean, width) }))
      .toEqual(readyResult(width))
  }
})

test('R5 F2: unsafe output after the candidate (1.6 s, inside the 500 ms release window) cancels the release', () => {
  const unsafe = ['\x1b[10;1HGoogle OAuth', '\x1b[H\x1b[J', '\x1b[10;1HSelect login method:', '\x1b[3;1HDo you trust the contents of this project?']
  for (const width of partitions) {
    for (const text of unsafe) {
      for (const at of [1_600, 1_501, 1_750, 1_900, 1_990]) {
        expect(run(width, h => { h.latched(); feed(h, clean, width); jest.advanceTimersByTime(at); feed(h, text, width) }))
          .toEqual(blockedResult(width))
      }
    }
  }
})

test('R5 F2 control: unsafe text that is erased before the settle completes releases later', () => {
  for (const width of partitions) {
    expect(run(width, h => {
      h.latched(); feed(h, clean, width); jest.advanceTimersByTime(1_600)
      feed(h, '\x1b[10;1HGoogle OAuth', width); feed(h, '\x1b[10;1H\x1b[2K', width)
    })).toEqual(readyResult(width))
  }
})

test('R5 F1: negative evidence soft-wrapped across a row boundary keeps the panel blocked', () => {
  const wrapped = ['\x1b[10;115HGoogle OAuth', '\x1b[10;100HDo you trust the contents of this project?']
  for (const width of partitions) {
    for (const text of wrapped) {
      expect({ text, ...run(width, h => { h.latched(); feed(h, clean + text, width) }) }).toEqual({ text, ...blockedResult(width) })
    }
  }
})

test('R5 F1 control: wrapped Google OAuth that is erased before the settle releases', () => {
  for (const width of partitions) {
    expect(run(width, h => {
      h.latched(); feed(h, clean + '\x1b[10;115HGoogle OAuth', width); flush()
      feed(h, '\x1b[10;1H\x1b[J\x1b[11;1H\x1b[J', width)
    })).toEqual(readyResult(width))
  }
})

test('R5 authority: a PTY size change the observer missed still blocks the write (re-checked at release time)', () => {
  for (const width of partitions) {
    for (const at of [20, 1_600, 1_900]) {
      expect({ at, ...run(width, h => { h.latched(); feed(h, clean, width); jest.advanceTimersByTime(at); h.setSizeWithoutNotice(120, 2) }) })
        .toEqual({ at, ...blockedResult(width) })
    }
  }
})

// ---- Round 6 ---------------------------------------------------------------------
const wrappedUnsigned = '\x1b[10;110HYou are currently not signed in'
const terraStream = '\x1b[2J\x1b[HAntigravity CLI 1.5.4\r\nuser (Google AI Pro)\r\n>\r\n? for shortcuts' + wrappedUnsigned

test('R6: a wrapped unsigned welcome at or below the banner blocks (whole, 1-byte, 7-byte)', () => {
  for (const width of partitions) {
    expect({ case: 'terra', ...run(width, h => { h.latched(); feed(h, terraStream, width) }) }).toEqual({ case: 'terra', ...blockedResult(width) })
    expect({ case: 'after-1.5.4-startup', ...run(width, h => {
      h.latched(); feed(h, Buffer.concat(startups[0][1]).toString('utf8'), width); feed(h, wrappedUnsigned, width)
    }) }).toEqual({ case: 'after-1.5.4-startup', ...blockedResult(width) })
    expect({ case: 'unwrapped-control', ...run(width, h => { h.latched(); feed(h, clean + '\x1b[10;1HYou are currently not signed in', width) }) })
      .toEqual({ case: 'unwrapped-control', ...blockedResult(width) })
  }
})

test('R6: a wrapped unsigned welcome entirely above the banner is stale and ignored', () => {
  const staleWrapped = '\x1b[2J\x1b[H\x1b[1;110HYou are currently not signed in\x1b[4;1H' + B
  for (const width of partitions) {
    expect(run(width, h => { h.latched(); feed(h, staleWrapped, width) })).toEqual(readyResult(width))
  }
})

test('R6: a logical line straddling the banner row refuses (fail closed)', () => {
  // The welcome ends exactly at column 120 of row 1 and the banner text continues
  // onto (soft-wrapped) row 2, so one logical line spans rows 1-2 and the banner row is 2.
  const straddle = '\x1b[2J\x1b[H\x1b[1;90HYou are currently not signed inAntigravity CLI 1.3.3 (Google AI Pro)\r\nGemini 3.8 Flash\r\n>\r\n? for shortcuts\r\n'
  for (const width of partitions) {
    expect(run(width, h => { h.latched(); feed(h, straddle, width) })).toEqual(blockedResult(width))
  }
})
