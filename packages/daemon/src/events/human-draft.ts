/**
 * Tracks whether a human has unsubmitted text in a panel's composer, from the
 * bytes the human sent. The screen is never consulted for this: an empty
 * composer with a footer and a draft that ends in `80%` cannot be told apart
 * there. Unknown keys count as a draft, so an error holds a notice instead of
 * breaking a sentence.
 *
 * Pure: no PTY, no socket, no clock.
 */

/** Sequences a terminal sends on its own: no human typed them. */
// Cursor position, device attributes, status, mode and window reports, kitty query reply.
const REPORT_CSI = /^\x1b\[(?:\??\d+;\d+(?:;\d+)?R|[?>=][\d;]*c|\??[\d;]*n|\??[\d;]*\$y|[\d;]*t|\?\d*u|[IO]|<[\d;]*[Mm])$/

type Token =
  | { kind: 'report' | 'neutral' | 'edit' | 'paste_start' | 'paste_end' | 'escape' | 'newline' | 'enter' | 'clear' | 'erase' }
  | { kind: 'text'; char: string }

export interface DraftInput {
  /** Whether a menu or permission prompt owns the keyboard. Evaluated only when it matters. */
  menuOpen?: () => boolean
}

export class HumanDraft {
  /** Characters a plain backspace run can remove. `null` when the content is not countable. */
  private chars: number | null = 0
  private inPaste = false
  private afterBackslash = false
  private partial = ''
  /** The draft began while a menu was open, so its keys belong to that menu. */
  private inMenu = false
  /** A menu key was ignored; if text follows, the count cannot be trusted. */
  private ignoredKey = false

  get open(): boolean {
    return this.inPaste || this.chars === null || this.chars > 0
  }

  /** The composer was submitted by a path that does not pass through `feed`. */
  submitted(): void { this.clean() }

  /** Feed one human input message. Returns true when the human may have started a turn. */
  feed(data: string, opts: DraftInput = {}): boolean {
    const { tokens, rest } = tokenize(this.partial + data, this.inPaste)
    this.partial = rest
    const lone = tokens.length === 1
    let submitted = false
    for (const token of tokens) {
      if (token.kind === 'report' || token.kind === 'neutral') continue
      if (token.kind === 'paste_start') { this.begin(opts); this.inPaste = true; this.chars = null; continue }
      if (token.kind === 'paste_end') { this.inPaste = false; this.chars = null; continue }
      if (this.inPaste) continue
      const backslash = this.afterBackslash
      this.afterBackslash = false
      switch (token.kind) {
        case 'enter':
          if (backslash) { this.chars = null; break }
          if (this.open && !this.inMenu && opts.menuOpen?.()) break   // the menu took the key, the draft is still there
          this.clean()
          submitted = true
          break
        case 'clear':
          if (this.open && !this.inMenu && opts.menuOpen?.()) break
          this.clean()
          break
        case 'escape':
          if (this.open && this.inMenu && opts.menuOpen?.()) this.clean()
          break
        case 'erase':
          if (this.chars !== null && this.chars > 0) { this.chars--; if (this.chars === 0) this.clean() }
          break
        case 'edit': case 'newline':
          this.begin(opts)
          this.chars = null
          break
        case 'text':
          // A single key can answer a menu without Enter.
          if (!this.open && lone && /^[0-9yn]$/i.test(token.char) && opts.menuOpen?.()) { this.ignoredKey = true; break }
          this.begin(opts)
          // A character outside the BMP may take one or two erase keys.
          if (this.chars !== null) this.chars = this.ignoredKey || token.char.length > 1 ? null : this.chars + 1
          this.afterBackslash = token.char === '\\'
          break
      }
    }
    return submitted
  }

  private begin(opts: DraftInput): void {
    if (!this.open) this.inMenu = opts.menuOpen?.() ?? false
  }

  private clean(): void {
    this.chars = 0
    this.inPaste = false
    this.afterBackslash = false
    this.inMenu = false
    this.ignoredKey = false
  }
}

/** True when the whole message is terminal replies, which must never be delayed. */
export function isTerminalReport(data: string): boolean {
  const { tokens, rest } = tokenize(data, false)
  return rest === '' && tokens.length > 0 && tokens.every(token => token.kind === 'report')
}

const PASTE_END = '\x1b[201~'

function tokenize(input: string, startInPaste: boolean): { tokens: Token[]; rest: string } {
  const tokens: Token[] = []
  let inPaste = startInPaste
  let i = 0
  while (i < input.length) {
    if (inPaste) {
      const end = input.indexOf(PASTE_END, i)
      if (end < 0) {
        // Keep a possible split terminator for the next message.
        let keep = Math.min(PASTE_END.length - 1, input.length - i)
        while (keep > 0 && !PASTE_END.startsWith(input.slice(input.length - keep))) keep--
        return { tokens, rest: keep > 0 ? input.slice(input.length - keep) : '' }
      }
      tokens.push({ kind: 'paste_end' })
      inPaste = false
      i = end + PASTE_END.length
      continue
    }
    const char = input[i]!
    if (char === '\x1b') {
      const next = input[i + 1]
      if (next === undefined) { tokens.push({ kind: 'escape' }); i++; continue }
      if (next === '[') {
        // X10 mouse: three raw bytes follow.
        if (input[i + 2] === 'M') {
          if (input.length < i + 6) return { tokens, rest: input.slice(i) }
          tokens.push({ kind: 'report' }); i += 6; continue
        }
        const match = /^\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]/.exec(input.slice(i, i + 64))
        if (!match) {
          if (/^\x1b\[[\x20-\x3f]*$/.test(input.slice(i)) && input.length - i < 64) return { tokens, rest: input.slice(i) }
          tokens.push({ kind: 'edit' }); i += 2; continue
        }
        const seq = match[0]
        i += seq.length
        if (seq === '\x1b[200~') { tokens.push({ kind: 'paste_start' }); inPaste = true }
        else if (REPORT_CSI.test(seq)) tokens.push({ kind: 'report' })
        else if (seq === '\x1b[Z' || /^\x1b\[[56](?:;\d+)?~$/.test(seq)) tokens.push({ kind: 'neutral' })
        else tokens.push({ kind: 'edit' })
        continue
      }
      if (next === ']' || next === 'P' || next === '_' || next === '^') {
        const match = /^\x1b[\]P_^][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(input.slice(i))
        if (match) { tokens.push({ kind: 'report' }); i += match[0].length; continue }
        // An unfinished reply. Bounded, so a stray Alt-] cannot swallow later keys.
        if (next !== '^' && input.length > i + 2 && input.length - i < 4_096 && /^\x1b(?:\]\d|P[\d!$+>=?]|_G)/.test(input.slice(i, i + 3))) {
          return { tokens, rest: input.slice(i) }
        }
        tokens.push({ kind: 'edit' }); i += 2; continue
      }
      if (next === 'O') { tokens.push({ kind: 'edit' }); i += input[i + 2] === undefined ? 2 : 3; continue }
      if (next === '\r' || next === '\n') { tokens.push({ kind: 'newline' }); i += 2; continue }
      if (next === '\x1b') { tokens.push({ kind: 'escape' }); i++; continue }
      tokens.push({ kind: 'edit' }); i += 2; continue
    }
    const point = String.fromCodePoint(input.codePointAt(i)!)
    i += point.length
    if (char === '\r') tokens.push({ kind: 'enter' })
    else if (char === '\n') tokens.push({ kind: 'newline' })
    else if (char === '\x03') tokens.push({ kind: 'clear' })
    else if (char === '\x7f' || char === '\b') tokens.push({ kind: 'erase' })
    else if (char < ' ') tokens.push({ kind: 'edit' })
    else tokens.push({ kind: 'text', char: point })
  }
  return { tokens, rest: '' }
}
