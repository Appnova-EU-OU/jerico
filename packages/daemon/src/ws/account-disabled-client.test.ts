import { expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'

test('main and control refusals kill work and retain the long disabled backoff', async () => {
  for (const scenario of ['main-4003', 'main-403', 'control-4003', 'control-403']) {
    const home = mkdtempSync('/tmp/jerico-disabled-daemon-test-')
    const child = Bun.spawn(['bun', join(import.meta.dir, '__tests__/account-disabled-client.fixture.ts'), scenario], {
      env: { ...process.env, HOME: home, TMPDIR: '/tmp' }, stdout: 'pipe', stderr: 'pipe',
    })
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    expect({ scenario, code, err }).toMatchObject({ scenario, code: 0 })
    const line = out.split('\n').find(line => line.startsWith('TEST_RESULT '))
    expect(line).toBeDefined()
    const result = JSON.parse(line!.slice('TEST_RESULT '.length))
    expect(result.kills).toBe(1)
    expect(result.resumes).toBe(0)
    expect(result.retryDelays.some((delay: number) => delay >= 299_000 && delay <= 330_000)).toBe(true)
    expect(result.forced).toBe(false)
    expect(result.authFlag).toBe(false)
    expect(result.sockets).toBe(scenario.startsWith('control') ? 2 : 1)
  }
}, 30_000)
