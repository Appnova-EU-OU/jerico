import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { CODEX_HOOKS_REVIEW_TRANSCRIPT } from '../__fixtures__/codex-v0.163.0-hooks-review.js'
import { CLAUDE_21316_POSTTURN_SANITIZED } from '../__fixtures__/duty-claude-2.1.316-postturn-80x24.js'
import { MenuScreen, SCREEN_TAIL_BYTES, menuOwnsKeyboard } from '../events/menu-screen.js'

const CLAUDE_PERMISSION = ['⏺ Bash(rm build.log)', '╭────╮', '│ Bash command', '│ Do you want to proceed?', '│ ❯ 1. Yes', '│   2. Yes, and don\'t ask again', '│   3. No, and tell Claude what to do differently (esc)', '╰────╯']
const CODEX_APPROVAL = ['Would you like to run the following command?', '› 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)', 'Press enter to confirm or esc to cancel']

describe('menuOwnsKeyboard', () => {
  test('permission prompts and confirmations match', () => {
    for (const rows of [
      CLAUDE_PERMISSION, CODEX_APPROVAL, ['Overwrite file? (y/n)'],
      ['Permission required', 'Allow once   Allow always   Reject', '⇆ select  enter confirm'],
      ['[u] Update now', '[s] Skip this version'],
      ['Migrate?', '❯ Migrate now', '  Later', '↑/↓ move'],
    ]) expect(menuOwnsKeyboard(rows)).toBe(true)
  })

  test('a finished answer with a list, a question and a composer does not match', () => {
    for (const composer of ['❯', '❯ Check the outcome', '› ']) {
      expect(menuOwnsKeyboard(['❯ what is left?', '⏺ Two things:', '1. Review the diff', '2. Merge', 'Which one first?', '────', composer, '────', '  ? for shortcuts'])).toBe(false)
    }
    expect(menuOwnsKeyboard([])).toBe(false)
    expect(menuOwnsKeyboard('\nuser@mac jerico % '.split('\n'))).toBe(false)
  })
})

// Idle layouts. Claude 2.1.316 and agy 1.5.4 are the rows of the captures in
// __fixtures__. Codex: the composer text of codex-v0.163.0-hooks-review.ts, its
// blank rows and status row are written by hand.
const RULE = '─'.repeat(80)
const IDLE: Record<string, (composer?: string) => string[]> = {
  claude: (composer = '❯ ') => ['', '✻ Baked for 1s · done 3:42 PM', '', RULE, composer, RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)'],
  'claude, no status rows': (composer = '❯ Try "edit <filepath> to..."') => ['', RULE, composer, RULE],
  agy: (composer = '>') => ['', RULE, composer, RULE, '? for shortcuts                                          Gemini 3.8 Flash · high'],
  codex: (composer = '› Ask Codex to do anything') => ['', '', composer, '', '  gpt-6.1-sol high · ~/project'],
}

describe('a composer below the matching text: no menu', () => {
  for (const [name, idle] of Object.entries(IDLE)) {
    for (const answer of [
      ['⏺ All green:', '[x] Build passed', '[x] Tests passed'],
      ['• Shall I continue? (y/n)'],
      ['• The dialog says: press enter to confirm or esc to cancel'],
      ['> 1. First', '2. Second'],
    ]) {
      test(`${name}: an answer that ends with "${answer.at(-1)}"`, () => {
        expect(menuOwnsKeyboard([...answer, ...idle()])).toBe(false)
        expect(menuOwnsKeyboard([...answer, ...idle(name === 'agy' ? '> Type your message' : undefined)])).toBe(false)
      })
    }
  }

  test('a menu below an older message or composer still blocks', () => {
    for (const rows of [
      ['❯ please clean up', '', ...CLAUDE_PERMISSION],
      ['', '› Ask Codex to do anything', '', ...CODEX_APPROVAL],
      CODEX_HOOKS_REVIEW_TRANSCRIPT.replace('\x1b[?2004h', '').split('\n'),
      ['Continue? (y/n)', '❯ Yes', '  No'], ['Continue? (y/n)', '  Yes', '❯ No'],
      ['Migrate?', '', '❯ Migrate now', '', '  Later', '', '↑/↓ move'],
    ]) expect(menuOwnsKeyboard(rows)).toBe(true)
  })

  test('captured screens: the agy 1.3.3 trust menu blocks, the idle agy and Claude screens do not', () => {
    const open = (data: Buffer, cols: number, rows: number) => { const screen = new MenuScreen(); screen.note(data); return screen.menuOpen({ cols, rows }) }
    const fixture = (name: string) => readFileSync(new URL(`../__fixtures__/${name}`, import.meta.url))
    expect(open(fixture('agy-1.3.3-authenticated-transient-login-menu.raw'), 120, 40)).toBe(true)
    expect(open(fixture('agy-1.5.4-login-transition.raw'), 120, 40)).toBe(false)
    expect(open(CLAUDE_21316_POSTTURN_SANITIZED, 80, 24)).toBe(false)
  })
})

describe('MenuScreen', () => {
  const draw = (rows: string[]) => Buffer.from('\x1b[2J\x1b[H' + rows.join('\r\n'))

  test('sees a drawn menu and stops seeing it once it is erased', () => {
    const screen = new MenuScreen()
    expect(screen.menuOpen()).toBe(false)
    screen.note(draw(CLAUDE_PERMISSION))
    expect(screen.menuOpen()).toBe(true)
    screen.note(draw(['⏺ Done', '❯', '  ? for shortcuts']))
    expect(screen.menuOpen()).toBe(false)
  })

  test('a menu painted by cursor addressing is seen', () => {
    const screen = new MenuScreen()
    screen.note(Buffer.from('\x1b[2J\x1b[12;3H2. No\x1b[11;1H❯ 1. Yes\x1b[10;1HProceed?'))
    expect(screen.menuOpen({ cols: 80, rows: 24 })).toBe(true)
  })

  test('keeps a bounded tail', () => {
    const screen = new MenuScreen()
    for (let i = 0; i < 100; i++) screen.note(Buffer.alloc(4_096, 'x'))
    expect((screen as unknown as { bytes: number }).bytes).toBeLessThan(SCREEN_TAIL_BYTES + 4_096)
    screen.note(draw(CODEX_APPROVAL))
    expect(screen.menuOpen()).toBe(true)
  })
})
