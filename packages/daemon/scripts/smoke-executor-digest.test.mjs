import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { smokeExecutorDigest } from './smoke-executor-digest.mjs'
test('executor digest covers each shipped source and is absent on an incomplete build', () => {
 const root=mkdtempSync(join(tmpdir(),'executor-digest-'))
 try {
  assert.equal(smokeExecutorDigest(root,['a','b']),null)
  mkdirSync(join(root,'p'));writeFileSync(join(root,'p','a'),'one');writeFileSync(join(root,'p','b'),'two')
  const first=smokeExecutorDigest(root,['p/a','p/b']);assert.match(first,/^[a-f0-9]{64}$/)
  writeFileSync(join(root,'p','b'),'changed');assert.notEqual(smokeExecutorDigest(root,['p/a','p/b']),first)
 } finally {rmSync(root,{recursive:true,force:true})}
})
