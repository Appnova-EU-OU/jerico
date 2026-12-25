import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readCredentialKeychain, resolveCredential } from '../usage/credentials.js'

const saved = { ...process.env }
let dir: string
let calls: string
const service = 'Claude Code-credentials'
const secret = 'fake-secret-do-not-log'
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'quota-keychain-test-'))
  calls = join(dir, 'calls')
  const bin = join(dir, 'security')
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\nprintf '%s' '{"token":"${secret}"}'\n`, { mode: 0o700 })
  process.env.HOME = dir
  process.env.JERICO_TEST_KEYCHAIN_PLATFORM = 'darwin'
  process.env.JERICO_TEST_KEYCHAIN_STATUS = 'unlocked'
  process.env.JERICO_TEST_SECURITY_BIN = bin
  delete process.env.JERICO_TEST_SECURITY_ARGS
})
afterEach(() => {
  for (const k of ['HOME', 'JERICO_TEST_KEYCHAIN_PLATFORM', 'JERICO_TEST_KEYCHAIN_STATUS', 'JERICO_TEST_SECURITY_BIN', 'JERICO_TEST_SECURITY_ARGS', 'JERICO_TEST_KEYCHAIN_TIMEOUT_MS']) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]
  }
  rmSync(dir, { recursive: true, force: true })
})
test('unlocked background lookup uses a single deterministic service-only security query without logging secrets', async () => {
  const logs: unknown[] = [], log = console.log, error = console.error
  console.log = (...args) => { logs.push(args) }; console.error = (...args) => { logs.push(args) }
  try {
    const result = await resolveCredential({ file: '.claude/.credentials.json', keychainService: service, allowInteractive: false })
    expect(result).toMatchObject({ found: true, credential: { data: { token: secret }, source: 'keychain' } })
    expect(readFileSync(calls, 'utf8')).toBe('find-generic-password -s Claude Code-credentials -w\n')
    expect(JSON.stringify(logs)).not.toContain(secret)
  } finally { console.log = log; console.error = error }
})
for (const status of ['locked', 'unknown']) test(`${status} status defers without invoking security`, async () => {
  process.env.JERICO_TEST_KEYCHAIN_STATUS = status
  const result = await readCredentialKeychain(service, false)
  expect(result).toMatchObject({ found: false, reason: 'keychain_deferred' })
  expect(existsSync(calls)).toBe(false)
})
test('background provider uses the unlocked credential and sanitizes errors', async () => {
  const bin = process.env.JERICO_TEST_SECURITY_BIN!
  const payload = JSON.stringify({ claudeAiOauth: { accessToken: secret, scopes: ['user:profile'] } })
  writeFileSync(bin, `#!/bin/sh\nprintf '%s' '${payload}'\n`, { mode: 0o700 })
  const provider = new URL('../usage/providers/claude.ts', import.meta.url).href
  const script = `import {fetchClaudeUsage} from ${JSON.stringify(provider)}; globalThis.fetch = async (_url, init) => { if (init.headers.authorization !== 'Bearer ${secret}') throw Error('wrong token'); throw Error('${secret}') }; console.log(JSON.stringify(await fetchClaudeUsage({allowInteractive:false})))`
  const child = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env }, stdout: 'pipe', stderr: 'pipe' })
  const output = await new Response(child.stdout).text()
  const errors = await new Response(child.stderr).text()
  expect(await child.exited).toBe(0)
  expect(JSON.parse(output)).toMatchObject({ ok: false, code: 'network' })
  expect(output + errors).not.toContain(secret)
})
test('timeout kills the child and backs off subsequent background reads', async () => {
  const bin = process.env.JERICO_TEST_SECURITY_BIN!
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$$" >> '${calls}'\nexec /bin/sleep 5\n`, { mode: 0o700 })
  const credentials = new URL('../usage/credentials.ts', import.meta.url).href
  const script = `import { readCredentialKeychain } from ${JSON.stringify(credentials)};
    const first = await readCredentialKeychain(${JSON.stringify(service)}, false);
    const second = await readCredentialKeychain(${JSON.stringify(service)}, false);
    console.log(JSON.stringify({first, second}));`
  const child = Bun.spawn([process.execPath, '-e', script], {
    env: { ...process.env, JERICO_TEST_KEYCHAIN_TIMEOUT_MS: '1500' }, stdout: 'pipe', stderr: 'pipe',
  })
  try {
    const [output, errors, code] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ])
    expect({ code, errors }).toEqual({ code: 0, errors: '' })
    expect(JSON.parse(output)).toEqual({
      first: { found: false, reason: 'keychain_deferred', detail: 'background keychain read timed out; retry deferred' },
      second: { found: false, reason: 'keychain_deferred', detail: 'background keychain read deferred' },
    })
    const entries = readFileSync(calls, 'utf8').trim().split('\n')
    expect(entries).toHaveLength(1)
    const pid = Number(entries[0])
    expect(pid).toBeGreaterThan(0)
    const deadline = performance.now() + 3000
    let reaped = false
    while (performance.now() < deadline) {
      try { process.kill(pid, 0) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
        reaped = true
        break
      }
      await Bun.sleep(10)
    }
    expect(reaped).toBe(true)
  } finally {
    if (child.exitCode === null) child.kill()
    await child.exited
  }
}, 10_000)
