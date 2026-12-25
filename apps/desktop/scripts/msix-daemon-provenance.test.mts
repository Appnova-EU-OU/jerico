import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkDaemonProvenance } from './lib/msix-daemon-provenance.mjs'

const head = 'a'.repeat(40)
const valid = { version: '1.2.3', commit: head, platform: 'win32', arch: 'x64', packaged: true, storeCopyProtocol: 1 }
function probe(info: unknown = valid, options: { status?: number, dirty?: string, raw?: string } = {}) {
  const spawn = (file: string, args: string[], opts: any) => {
    if (file === 'git') return { status: 0, stdout: args[0] === 'rev-parse' ? head : (options.dirty ?? '') }
    assert.equal(args[0], '__msix-build-info')
    assert.equal(opts.env.PKG_EXECPATH, '')
    assert.equal(opts.env.HOME, opts.env.USERPROFILE)
    assert.equal(opts.env.BRIDGE_PROFILE, undefined)
    return { status: options.status ?? 0, stdout: options.raw ?? JSON.stringify(info) }
  }
  return () => checkDaemonProvenance({ daemon: 'candidate.exe', root: '/checkout', version: '1.2.3', spawn })
}
test('accepts a stamped compatible checkout build', () => assert.deepEqual(probe()(), valid))
test('rejects old binaries and invalid responses', () => {
  assert.throws(probe(valid, { status: 1 }), /probe failed/)
  assert.throws(probe(valid, { raw: 'unknown command' }), /not JSON/)
  assert.throws(probe(null), /invalid/)
})
test('rejects dirty checkout and every incompatible metadata field', () => {
  assert.throws(probe(valid, { dirty: ' M source' }), /dirty/)
  for (const [field, value] of Object.entries({ version: '0', commit: null, platform: 'linux', arch: 'arm64', packaged: false, storeCopyProtocol: 0 })) {
    assert.throws(probe({ ...valid, [field]: value }), undefined, field)
  }
  assert.throws(probe({ ...valid, commit: 'b'.repeat(40) }), /commit mismatch/)
})
