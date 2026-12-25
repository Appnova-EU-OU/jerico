/**
 * Regression test for #635: a synchronous keychain read must never block the
 * daemon's main thread, and a whole refresh cycle must never be swallowed by
 * a handful of stuck agents.
 *
 * This file deliberately does NOT mock `node:child_process` at all.
 * (Naming that function literally here trips scripts/check-mock-module-restore.mjs,
 * which matches on text rather than on the AST — hence the paraphrase.)
 * Mocking a `node:` builtin in Bun poisons named-export resolution for every
 * later test file in the same process — `git-snapshot.test.ts` then dies with
 * "Export named 'spawnSync' not found in module 'node:child_process'" — and no
 * restore shape fixes it (require-snapshot spread, direct object, restore
 * before or after re-registration: all still leak). So the slow subprocess
 * here is a real one, reached through the `JERICO_TEST_SECURITY_BIN` seam.
 */

import { describe, expect, test } from 'bun:test'
import { createServer } from 'node:http'

describe('#635 keychain read does not block the event loop', () => {
  test('services the child request while the keychain lookup is pending', async () => {
    const { readCredentialKeychain } = await import('../usage/credentials.js')
    let settled = false
    let servicedWhilePending = false
    const server = createServer((_req, res) => {
      servicedWhilePending = !settled
      res.end('ready')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const program = `fetch('http://127.0.0.1:${port}/',{signal:AbortSignal.timeout(2000)}).then(r=>r.text()).then(()=>process.stdout.write(JSON.stringify({marker:'handshake'}))).catch(()=>process.exit(1))`
    const encoded = Buffer.from(program).toString('base64')
    const keys = ['JERICO_TEST_SECURITY_BIN', 'JERICO_TEST_SECURITY_ARGS', 'JERICO_TEST_KEYCHAIN_PLATFORM'] as const
    const saved = keys.map(key => process.env[key])
    try {
      process.env.JERICO_TEST_SECURITY_BIN = process.execPath
      process.env.JERICO_TEST_SECURITY_ARGS = `-e eval(Buffer.from('${encoded}','base64').toString())`
      process.env.JERICO_TEST_KEYCHAIN_PLATFORM = 'darwin'
      const lookup = readCredentialKeychain('jerico-test-keychain-stall-635', true).finally(() => { settled = true })
      expect(await lookup).toEqual({ found: true, credential: { data: { marker: 'handshake' }, source: 'keychain', describe: 'keychain: jerico-test-keychain-stall-635' } })
      expect(servicedWhilePending).toBe(true)
    } finally {
      keys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i] })
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  }, 10_000)

  test('several hanging agents do not exceed the total refresh budget', async () => {
    const HANG_MS = 5_000
    const BUDGET_MS = 200
    const AGENTS = ['agent-a', 'agent-b', 'agent-c', 'agent-d', 'agent-e']

    const { __test_runAgentsWithBudget } = await import('../usage/refresher.js')

    const started: string[] = []
    const start = Date.now()
    await __test_runAgentsWithBudget(AGENTS, BUDGET_MS, async (agent) => {
      started.push(agent)
      await new Promise((resolve) => setTimeout(resolve, HANG_MS))
    })
    const elapsed = Date.now() - start

    // Every agent hangs for 5s; five of them run to completion would be 25s.
    // The budgeted loop must stay near its own ceiling instead.
    expect(elapsed).toBeLessThan(BUDGET_MS + 500)
    // The loop must give up rather than silently skip everyone or run once —
    // it should have STARTED at least the first agent before the budget ran out.
    expect(started.length).toBeGreaterThan(0)
    expect(started.length).toBeLessThan(AGENTS.length)
  }, 10_000)

  test('a budget-abandoned attempt cannot overwrite a newer one', async () => {
    // Review (astra) reproduced this through two sequential refreshUsageNow
    // calls: the newer fetch wrote snapshot 2, then the abandoned older fetch
    // settled and wrote snapshot 1 back over it. The loop cannot prevent that
    // — it does not cancel the promise — so the write itself must refuse.
    const { __test_startAttempt, isCurrentAttempt } = await import('../usage/refresher.js')

    const agent = 'jerico-test-agent-635'
    const older = __test_startAttempt(agent)
    const newer = __test_startAttempt(agent)

    // The newest attempt commits.
    expect(isCurrentAttempt(agent, newer)).toBe(true)
    // The abandoned one, settling later, must not.
    expect(isCurrentAttempt(agent, older)).toBe(false)
    // A different agent's bookkeeping is untouched.
    expect(isCurrentAttempt('some-other-agent', 1)).toBe(false)
  })

  test('refreshOne itself keeps the newer result when an older attempt settles late', async () => {
    // The previous test proves the guard primitive. This one proves it is
    // WIRED: delete the `isCurrentAttempt` call from refreshOne and the
    // primitive still passes its own test while the cache regresses again.
    const { __test_refreshOne, __test_setFetchOverride, usageForHealth } =
      await import('../usage/refresher.js')

    const agent = 'claude'
    let releaseOlder: (() => void) | null = null

    const snapshotAt = (ts: number) => ({
      ok: true as const,
      snapshot: {
        identity: { plan: `plan-${ts}`, account: null },
        windows: [],
        fetchedAt: ts,
      },
    })

    __test_setFetchOverride(async () => {
      // First call (the older attempt) parks until released; every later call
      // resolves immediately.
      if (!releaseOlder) {
        await new Promise<void>((resolve) => { releaseOlder = resolve })
        return snapshotAt(1) as never
      }
      return snapshotAt(2) as never
    })

    try {
      const older = __test_refreshOne(agent)
      // Let the override park the first call before starting the second.
      await new Promise((r) => setTimeout(r, 10))
      await __test_refreshOne(agent)

      const afterNewer = usageForHealth().find((e) => e.agent === agent)
      expect(afterNewer?.plan).toBe('plan-2')

      releaseOlder?.()
      await older

      const afterOlderSettles = usageForHealth().find((e) => e.agent === agent)
      // The abandoned older attempt must not roll the cache back.
      expect(afterOlderSettles?.plan).toBe('plan-2')
    } finally {
      __test_setFetchOverride(null)
    }
  })

  test('a deferred keychain read keeps only a keychain snapshot, visibly aged', async () => {
    const { __test_refreshOne, __test_setFetchOverride, usageForHealth } = await import('../usage/refresher.js')
    const agent = 'jerico-test-keychain-deferred'
    let call = 0
    __test_setFetchOverride(async () => {
      call += 1
      if (call === 1) {
        return {
          ok: true as const,
          snapshot: { agent, windows: [], cost: null, identity: { plan: null, loginMethod: null, accountId: null }, fetchedAt: 42, source: 'keychain: test', credentialSource: 'keychain' },
        } as never
      }
      return { ok: false as const, code: 'keychain_deferred', detail: 'deliberately skipped', at: Date.now() } as never
    })
    try {
      await __test_refreshOne(agent)
      await __test_refreshOne(agent)
      const entry = usageForHealth().find((item) => item.agent === agent)
      expect(entry?.fetchedAt).toBe(42)
      expect(entry?.stale).toBe(true)
      expect(entry?.faultCode).toBe('keychain_deferred')
    } finally {
      __test_setFetchOverride(null)
    }
  })

  test('a deferred read does not retain a vanished file-sourced snapshot', async () => {
    const { __test_refreshOne, __test_setFetchOverride, usageForHealth } = await import('../usage/refresher.js')
    const agent = 'jerico-test-file-not-retained'
    let call = 0
    __test_setFetchOverride(async () => {
      call += 1
      if (call === 1) return { ok: true as const, snapshot: { agent, windows: [], cost: null, identity: { plan: null, loginMethod: null, accountId: null }, fetchedAt: 42, source: '~/.claude/.credentials.json' } } as never
      return { ok: false as const, code: 'keychain_deferred', detail: 'deliberately skipped', at: Date.now() } as never
    })
    try {
      await __test_refreshOne(agent)
      await __test_refreshOne(agent)
      const entry = usageForHealth().find((item) => item.agent === agent)
      expect(entry?.fetchedAt).toBeNull()
      expect(entry?.faultCode).toBe('keychain_deferred')
    } finally {
      __test_setFetchOverride(null)
    }
  })
})
