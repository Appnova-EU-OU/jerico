import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  execCreateEntry,
  execCreateEntryAsync,
  execUpdateEntry,
  execUpdateEntryAsync,
  setKeychainExecForTest,
  setSecurityBinForTest,
  type KeychainExecResult,
} from '../keychain-cli.js'
import { FakeKeychain, parseSecurityInput, secretFromArgs } from './token-custody-fake.js'

// The secret reaches the security tool on standard input only. These tests start
// a real child process, but always a script in a temporary folder.
const TOKENS = {
  plain: 'brg_0123456789abcdef',
  quotes: `a"b'c`,
  spaces: ' lead  and trail ',
  shell: 'back\\slash $HOME `id` $(id) ; # !',
  newlines: 'one\ntwo\r\nthree',
  unicode: 'ğüşİ-日本-🔑',
}

let dir: string
let bin: string

function fake(tail: string): void {
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${dir}/argv'\n${tail}\n`)
  chmodSync(bin, 0o700)
}

const writers: Array<[string, boolean, (account: string, token: string) => KeychainExecResult | Promise<KeychainExecResult>]> = [
  ['create', false, execCreateEntry],
  ['update', true, execUpdateEntry],
  ['create async', false, execCreateEntryAsync],
  ['update async', true, execUpdateEntryAsync],
]

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'jerico-keychain-stdin-'))
  bin = path.join(dir, 'fake-tool')
  setSecurityBinForTest(bin)
})

afterEach(() => {
  setSecurityBinForTest(null)
  setKeychainExecForTest(null)
  delete process.env['BRIDGE_KEYCHAIN_OPERATION_TIMEOUT_MS']
  rmSync(dir, { recursive: true, force: true })
})

for (const [name, update, write] of writers) {
  describe(name, () => {
    for (const [kind, token] of Object.entries(TOKENS)) {
      test(`sends a ${kind} token on standard input only`, async () => {
        fake(`cat > '${dir}/stdin'`)
        expect(await write('profile:default', token)).toEqual({ stdout: '', stderr: '', exitCode: 0 })
        expect(readFileSync(path.join(dir, 'argv'), 'utf8')).toBe('-i\n')
        const args = parseSecurityInput(readFileSync(path.join(dir, 'stdin'), 'utf8'))
        expect(args[0]).toBe('add-generic-password')
        expect(args.includes('-U')).toBe(update)
        expect(args.includes('-T')).toBe(false)
        expect(args[args.indexOf('-a') + 1]).toBe('profile:default')
        expect(secretFromArgs(args)).toBe(token)
      })
    }

    test('treats exit 0 with an error message as a failure and does not repeat the input', async () => {
      fake('cat >&2')
      const res = await write('default', TOKENS.plain)
      expect(res.exitCode).not.toBe(0)
      expect(res.exitCode).not.toBeNull()
      expect(JSON.stringify(res)).not.toContain(TOKENS.plain)
      expect(JSON.stringify(res)).not.toContain(Buffer.from(TOKENS.plain).toString('hex'))
    })

    test('a prompt is not an error, and output is not returned', async () => {
      fake(`cat; printf 'security> ' >&2`)
      expect(await write('default', TOKENS.plain)).toEqual({ stdout: '', stderr: '', exitCode: 0 })
    })

    test('keeps a real exit code', async () => {
      fake('cat > /dev/null; exit 45')
      expect((await write('default', TOKENS.plain)).exitCode).toBe(45)
    })

    test('a timeout has no exit code', async () => {
      process.env['BRIDGE_KEYCHAIN_OPERATION_TIMEOUT_MS'] = '300'
      fake('exec sleep 20')
      expect((await write('default', TOKENS.plain)).exitCode).toBeNull()
    })

    test('a tool that cannot start is a failure', async () => {
      expect((await write('default', TOKENS.plain)).exitCode).not.toBe(0)
    })

    test('refuses a line that the tool would cut, before starting it', async () => {
      fake('cat > /dev/null')
      expect((await write('default', 'x'.repeat(1900))).exitCode).toBe(0)
      rmSync(path.join(dir, 'argv'))
      expect((await write('default', 'x'.repeat(2100))).exitCode).toBeNull()
      expect((await write('two\nlines', 'x')).exitCode).toBeNull()
      expect(existsSync(path.join(dir, 'argv'))).toBe(false)
    })
  })
}

test('quotes the account so that it stays one argument', () => {
  const kc = new FakeKeychain()
  setKeychainExecForTest(kc.exec)
  const account = `a "b" 'c' \\d -U #e`
  expect(execCreateEntry(account, 'T').exitCode).toBe(0)
  expect(kc.entries.get(account)).toBe('T')
  expect(kc.calls[0]!.argv).toEqual(['-i'])
})

test('the test tool can never be the system tool', () => {
  expect(() => setSecurityBinForTest('/usr/bin/security')).toThrow()
  const saved = process.env['NODE_ENV']
  process.env['NODE_ENV'] = 'production'
  try {
    expect(() => setSecurityBinForTest(bin)).toThrow()
  } finally {
    process.env['NODE_ENV'] = saved
  }
})
