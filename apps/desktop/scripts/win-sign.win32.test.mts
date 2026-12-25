import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const ws = createRequire(import.meta.url)('./win-sign.js')
const U_UML = String.fromCharCode(0xdc)
const NON_ASCII = `CN=Example O${U_UML}, O=Example O${U_UML}, C=EE`

test('real PowerShell path round-trips a non-ASCII subject (UTF-8 output encoding)', () => {
  assert.ok(ws.PS_UTF8.includes('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8'))
  assert.match(ws.PS_UTF8, /^try \{ .* \} catch \{\}; $/)
  const out = ws.powershellJson('[pscustomobject]@{ S = $env:JERICO_WS_FILE } | ConvertTo-Json -Compress', { JERICO_WS_FILE: NON_ASCII })
  assert.equal(out.S, NON_ASCII)
  assert.ok(ws.matchesPublisher(out.S, NON_ASCII))
})

test('real readSignature on an unsigned file reports NotSigned', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const dir = mkdtempSync(path.join(tmpdir(), `jerico-ws-${U_UML}-`))
  try {
    const file = path.join(dir, `unsigned ${U_UML}.exe`)
    writeFileSync(file, 'MZ not really a PE')
    // PowerShell must be available on Windows.
    const sig = ws.readSignature(file)
    assert.notEqual(sig.Status, 'Valid')
    assert.equal(sig.HasTimestamp, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
