import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'

/** Same-directory rename keeps executing readers on a complete old or new file. */
export function writeHelperIfDifferent(file: string, content: string, mode = 0o700): boolean {
  try {
    if (readFileSync(file, 'utf8') === content) {
      chmodSync(file, mode)
      return false
    }
  } catch (error: any) { if (error.code !== 'ENOENT') throw error }
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${randomBytes(8).toString('hex')}.tmp`
  try {
    writeFileSync(temp, content, { flag: 'wx', mode })
    renameSync(temp, file)
  } finally {
    try { unlinkSync(temp) } catch (error: any) { if (error.code !== 'ENOENT') throw error }
  }
  return true
}
