/**
 * Answers one question about a panel: does a menu or permission prompt own the
 * keyboard right now? Enter would then choose an option, so no notice may be
 * written.
 *
 * The recent output is replayed into a terminal emulator only when the question
 * is asked. Matching the raw stream instead would keep finding a menu that was
 * answered and erased long ago.
 */
import { Terminal } from '@xterm/headless'

/** Recent raw output kept per panel: a full repaint of a large screen fits. */
export const SCREEN_TAIL_BYTES = 32_768
const WINDOW = 16
const FOOTER = 4

const NUMBERED_CHOICE = /^[❯›>●]\s*\d+[.)]\s+\S/
const NUMBERED_SIBLING = /^\d+[.)]\s+\S/
const WORD_CHOICE = /^[❯›●]\s+\S/
const COMPOSER = /^[❯›>](?:\s|$)/
const RULE = /^[╭╰┌└]?[─━═]{3}/
const FOOTER_HINT = /\besc(?:ape)? to cancel\b|\benter to (?:confirm|submit|select|continue)\b|\bpress enter to (?:continue|confirm)\b|\(y\/n\)|\by\/n\?|\[y\/n\]|\benter (?:confirm|select)\b|[⏎↵] (?:select|confirm)/i
const NAVIGATION_HINT = /↑\s*\/?\s*↓/
const BRACKETED_KEY = /^\[[A-Za-z0-9]\]\s+\S/

/**
 * The last composer row, or -1. With text in it (a placeholder), a composer looks
 * like a selected word choice. A choice has another option directly above or
 * below it; a composer stands alone, between two rules or two blank rows.
 */
function lastComposer(rows: string[]): number {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!
    if (!COMPOSER.test(row) || NUMBERED_CHOICE.test(row)) continue
    if (row.length === 1) return i
    const around = [rows[i - 1] ?? '', rows[i + 1] ?? '']
    if (around.every(line => RULE.test(line))) return i
    // Options can be spaced by blank rows too; their navigation hint gives them away.
    if (around.every(line => line === '' || RULE.test(line)) && !rows.slice(i + 1).some(line => NAVIGATION_HINT.test(line))) return i
  }
  return -1
}

/** Screen rows, top to bottom. Stricter than the server's advisory matcher, because here a match holds a wake-up. */
export function menuOwnsKeyboard(screen: string[]): boolean {
  const rows = screen.map(row => row.replace(/[│┃║]/g, ' ').replace(/\u00a0/g, ' ').trim())
  // Text above the composer is history or an answer: only what is below it can be a menu.
  const lines = rows.slice(lastComposer(rows) + 1).filter(Boolean).slice(-WINDOW)
  const footer = lines.slice(-FOOTER)
  if (footer.some(line => FOOTER_HINT.test(line))) return true
  if (lines.slice(-FOOTER - 1).filter(line => BRACKETED_KEY.test(line)).length >= 2) return true

  let choice = -1
  for (let i = lines.length - 1; i >= 0 && choice < 0; i--) if (NUMBERED_CHOICE.test(lines[i]!) || WORD_CHOICE.test(lines[i]!)) choice = i
  if (choice < 0) return false
  if (footer.some(line => NAVIGATION_HINT.test(line))) return true
  return NUMBERED_CHOICE.test(lines[choice]!)
    && [lines[choice - 1], lines[choice + 1]].some(line => line !== undefined && NUMBERED_SIBLING.test(line))
}

export class MenuScreen {
  private chunks: Buffer[] = []
  private bytes = 0
  private cached: { key: string; open: boolean } | null = null
  private version = 0

  note(chunk: Buffer): void {
    this.chunks.push(chunk)
    this.bytes += chunk.length
    this.version++
    while (this.chunks.length > 1 && this.bytes - this.chunks[0]!.length >= SCREEN_TAIL_BYTES) this.bytes -= this.chunks.shift()!.length
  }

  menuOpen(size: { cols: number; rows: number } = { cols: 120, rows: 40 }): boolean {
    const key = `${this.version}:${size.cols}x${size.rows}`
    if (this.cached?.key !== key) this.cached = { key, open: menuOwnsKeyboard(this.render(size)) }
    return this.cached.open
  }

  private render(size: { cols: number; rows: number }): string[] {
    if (this.bytes === 0) return []
    const term = new Terminal({ cols: size.cols, rows: size.rows, scrollback: 0, allowProposedApi: true, logLevel: 'off' })
    try {
      // The public write() applies bytes on a later tick. The answer is needed
      // between a decision and a PTY write, so the same parser runs at once.
      const core = (term as unknown as { _core: { writeSync(data: Uint8Array): void } })._core
      core.writeSync(Buffer.concat(this.chunks))
      const buffer = term.buffer.active
      const rows: string[] = []
      for (let i = 0; i < term.rows; i++) rows.push(buffer.getLine(buffer.viewportY + i)?.translateToString(true, 0, term.cols) ?? '')
      return rows
    } finally {
      term.dispose()
    }
  }
}
