import { expect, test } from 'bun:test'
import { __test_refreshOne, __test_setFetchOverride, refreshUsageNow } from '../usage/refresher.js'
import { fault } from '../usage/model.js'

test('manual ownership blocks scheduled overlap and rejection keeps single flight until prompt lane settles', async () => {
  let release!: () => void
  const blocked = new Promise<void>((resolve) => { release = resolve })
  const calls: string[] = []
  __test_setFetchOverride(async (agent, opts) => {
    calls.push(`${agent}:${opts.allowInteractive}`)
    if (agent === 'agy') await blocked
    if (agent === 'codex') throw new Error('fixture failure')
    return fault('network', 'fixture')
  })
  try {
    const first = refreshUsageNow()
    const outcome = first.then(() => 'success', () => 'failure')
    await Promise.resolve()
    await __test_refreshOne('claude')
    await __test_refreshOne('agy')
    expect(calls.filter((c) => c === 'claude:false' || c === 'agy:false')).toEqual([])
    expect(refreshUsageNow()).toBe(first)
    expect(calls.filter((c) => c === 'codex:true')).toHaveLength(1)
    expect(calls.filter((c) => c === 'claude:true')).toHaveLength(0)
    release()
    expect(await outcome).toBe('failure')
    expect(calls.filter((c) => c === 'claude:true')).toHaveLength(1)
  } finally {
    release()
    __test_setFetchOverride(null)
  }
})
