// Text rules that the supervisor, the model process and the file child share.
import { PI_LIMITS } from '@jerico/shared'

/** Control characters that could drive a terminal. Tab and line feed stay. */
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g

export function terminalText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(CONTROL, '')
}

export interface LimitedText { text: string; truncated: boolean }

/**
 * Bounds one file tool result. Control characters are replaced first: JSON
 * writes each as 6 bytes, which could push an allowed text over the frame limit.
 */
export function limitResult(text: string, truncated = false): LimitedText {
  let out = text.replace(/\r\n/g, '\n').replace(CONTROL, '�')
  let end = -1
  for (let line = 0; line < PI_LIMITS.fileResultLines; line++) {
    end = out.indexOf('\n', end + 1)
    if (end < 0) break
  }
  if (end >= 0 && end < out.length - 1) { out = out.slice(0, end + 1); truncated = true }
  const bytes = Buffer.from(out, 'utf8')
  if (bytes.length > PI_LIMITS.fileResultBytes) {
    let cut: number = PI_LIMITS.fileResultBytes
    // Never cut inside a character.
    while (cut > 0 && (bytes[cut]! & 0xc0) === 0x80) cut--
    out = bytes.subarray(0, cut).toString('utf8')
    truncated = true
  }
  return { text: out, truncated }
}
