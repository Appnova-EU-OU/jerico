import { describe, expect, test } from 'bun:test'
import { HumanDraft, isTerminalReport } from '../events/human-draft.js'

function after(...inputs: string[]): boolean {
  const draft = new HumanDraft()
  for (const input of inputs) draft.feed(input)
  return draft.open
}

describe('HumanDraft', () => {
  test('text opens a draft whatever it ends with', () => {
    for (const text of ['raise coverage to 80%', 'rename a -> b, then x >', 'cost is 5$', '❯', ' ', 'ş']) expect(after(text)).toBe(true)
  })

  test('Enter and Ctrl-C close it, and only Enter starts a turn', () => {
    const draft = new HumanDraft()
    expect(draft.feed('hello')).toBe(false)
    expect(draft.feed('\r')).toBe(true)
    expect(draft.open).toBe(false)
    draft.feed('hello')
    expect(draft.feed('\x03')).toBe(false)
    expect(draft.open).toBe(false)
  })

  test('newline chords keep the draft', () => {
    expect(after('a', '\x1b\r')).toBe(true)
    expect(after('a\\', '\r')).toBe(true)
    expect(after('a', '\\', '\r')).toBe(true)
    expect(after('a', '\n')).toBe(true)
    expect(after('a', '\x1b[13;2u')).toBe(true)
  })

  test('a plain draft deleted to zero is clean, one character short is not', () => {
    expect(after('abc', '\x7f', '\x7f')).toBe(true)
    expect(after('abc', '\x7f', '\x7f', '\x7f')).toBe(false)
    expect(after('\x7f')).toBe(false)
  })

  test('content that cannot be counted stays a draft under backspace', () => {
    for (const text of ['😀', '\x1b[A', '\x1b[200~xy\x1b[201~', '\t', '\x12']) expect(after(text, '\x7f', '\x7f', '\x7f')).toBe(true)
  })

  test('an Enter inside a paste does not submit, also when the paste is split', () => {
    expect(after('\x1b[200~one\rtwo\x1b[201~')).toBe(true)
    const draft = new HumanDraft()
    expect(draft.feed('\x1b[200~one\r')).toBe(false)
    expect(draft.feed('two\r\x1b[20')).toBe(false)
    expect(draft.feed('1~')).toBe(false)
    expect(draft.open).toBe(true)
    expect(draft.feed('\r')).toBe(true)
    expect(draft.open).toBe(false)
  })

  const REPORTS = {
    'focus in': '\x1b[I', 'focus out': '\x1b[O', 'cursor position': '\x1b[40;1R', 'DA1': '\x1b[?1;2c', 'DA2': '\x1b[>0;276;0c',
    'status': '\x1b[0n', 'mode report': '\x1b[?2004;1$y', 'SGR mouse': '\x1b[<0;10;5M', 'SGR release': '\x1b[<0;10;5m',
    'X10 mouse': '\x1b[M !!', 'OSC colour': '\x1b]11;rgb:0000/0000/0000\x1b\\', 'OSC BEL': '\x1b]10;rgb:ff/ff/ff\x07', 'DCS': '\x1bP>|xterm(1)\x1b\\',
  }
  for (const [name, bytes] of Object.entries(REPORTS)) {
    test(`${name} is a terminal report: no draft, and a draft is kept`, () => {
      expect(after(bytes)).toBe(false)
      expect(after('x', bytes)).toBe(true)
      expect(isTerminalReport(bytes)).toBe(true)
    })
  }

  test('keys that cannot change text are neutral, but are not terminal reports', () => {
    for (const key of ['\x1b', '\x1b[Z', '\x1b[5~', '\x1b[6~']) {
      expect(after(key)).toBe(false)
      expect(isTerminalReport(key)).toBe(false)
    }
    expect(isTerminalReport('')).toBe(false)
    expect(isTerminalReport('\x1b[Ix')).toBe(false)
  })

  test('a split report does not become a draft', () => {
    expect(after('\x1b[40;', '1R')).toBe(false)
    expect(after('\x1b]11;rgb:00', '00/0000/0000\x07')).toBe(false)
  })

  describe('with a menu on screen', () => {
    const menu = { menuOpen: () => true }
    test('a single-key answer leaves no draft; the same key without a menu does', () => {
      const draft = new HumanDraft()
      draft.feed('1', menu)
      expect(draft.open).toBe(false)
      draft.feed('1')
      expect(draft.open).toBe(true)
    })
    test('arrows and Enter that answer the menu leave no draft', () => {
      const draft = new HumanDraft()
      draft.feed('\x1b[B', menu)
      expect(draft.open).toBe(true)
      draft.feed('\r', menu)
      expect(draft.open).toBe(false)
    })
    test('a draft typed before the menu opened survives the Enter that answers it', () => {
      const draft = new HumanDraft()
      draft.feed('half a sent')
      expect(draft.feed('\r', menu)).toBe(false)
      expect(draft.open).toBe(true)
      draft.feed('\r')
      expect(draft.open).toBe(false)
    })
  })
})
