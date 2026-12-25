import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readSignature, verifyWithUpdater } from './verify-win-signature.mjs'

const scratch = mkdtempSync(path.join(tmpdir(), 'jerico-verify-sig-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

test('electron-updater verifier on a Microsoft-signed file: DN subset and CN accept, mismatches reject', async () => {
  const file = path.join(scratch, 'cmd copy.exe')
  copyFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'), file)
  const sig = readSignature(file)
  assert.equal(sig.Status, 'Valid', 'Microsoft fixture must have a valid signature')
  assert.match(String(sig.Subject), /CN=Microsoft Windows/)
  assert.equal(await verifyWithUpdater(['Microsoft Windows'], file), null)
  assert.equal(await verifyWithUpdater(['CN=Microsoft Windows, O=Microsoft Corporation, C=US'], file), null)
  assert.notEqual(await verifyWithUpdater(['CN=Microsoft Windows, O=Microsoft Corporation, L=Seattle'], file), null)
  assert.notEqual(await verifyWithUpdater(['Jerico'], file), null)
  // An array is OR-ed: the transition release that lists old and new names accepts either.
  assert.equal(await verifyWithUpdater(['Jerico', 'Microsoft Windows'], file), null)
})
