import { describe, it } from 'node:test'
import assert from 'node:assert'
import { aliasToNativePath } from '../tools/codegraph.js'

describe('aliasToNativePath', () => {
  const win = process.platform === 'win32'

  it('converts the /c/... wire alias to a native path on win32 and is the identity elsewhere', () => {
    assert.strictEqual(
      aliasToNativePath('/c/Users/me/proj'),
      win ? 'C:\\Users\\me\\proj' : '/c/Users/me/proj',
    )
    assert.strictEqual(aliasToNativePath('/d'), win ? 'D:\\' : '/d')
  })

  it('leaves native, relative and non-alias paths alone', () => {
    assert.strictEqual(aliasToNativePath('C:\\Users\\me'), 'C:\\Users\\me')
    assert.strictEqual(aliasToNativePath('src/index.ts'), 'src/index.ts')
    assert.strictEqual(aliasToNativePath('/usr/local/bin'), '/usr/local/bin')
  })
})
