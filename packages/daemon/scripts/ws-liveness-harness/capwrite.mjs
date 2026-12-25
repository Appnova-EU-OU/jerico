// stdin -> file, truncated at a byte cap. After the cap it keeps draining stdin
// and discards, so the writer upstream never sees EPIPE.
// usage: node capwrite.mjs <file> <capBytes>
import { openSync, writeSync } from 'node:fs'

const [file, capArg] = process.argv.slice(2)
const cap = Number(capArg)
const fd = openSync(file, 'w')
let written = 0
let capped = false

process.stdin.on('data', (chunk) => {
  if (capped) return
  const room = cap - written
  if (chunk.length <= room) {
    writeSync(fd, chunk)
    written += chunk.length
    return
  }
  writeSync(fd, chunk.subarray(0, Math.max(0, room)))
  writeSync(fd, `\n{"ts":${Date.now()},"event":"harness.log_capped","capBytes":${cap}}\n`)
  capped = true
})
process.on('SIGTERM', () => process.exit(0))
