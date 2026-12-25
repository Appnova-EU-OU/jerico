// PR #773 follow-up item 2: the orphan PTY reaper compares an exact FILETIME captured at spawn, never a wall clock.
import { describe, expect, test } from 'bun:test'
import { FileTimeCaptureQueue, epochMsToFileTime, creationIsPlausible, type FileTimeJob } from '../pty/filetime-capture.js'
import { countLeakedOrphans, reapWinOrphan, type OrphanVerdict } from '../pty/orphan-reap.js'
import { isWindowsFileTime, winDaemonProcessScript, winKillIfSameProcess, parseFileTimeLines, winFileTimesScript } from '../commands/win-lifecycle.js'

const NOW = 1_800_000_000_000
const ft = (ms: number) => epochMsToFileTime(ms)

describe('FILETIME helpers', () => {
  test('epochMsToFileTime uses the 1601 epoch in 100 ns ticks', () => {
    expect(epochMsToFileTime(0)).toBe('116444736000000000')
    expect(isWindowsFileTime(ft(NOW))).toBe(true)
  })

  test('a creation after the enqueue instant is implausible (a recycled pid), earlier is fine', () => {
    expect(creationIsPlausible(ft(NOW - 200), NOW)).toBe(true)
    expect(creationIsPlausible(ft(NOW + 4_000), NOW)).toBe(true) // within the clock slack
    expect(creationIsPlausible(ft(NOW + 30_000), NOW)).toBe(false)
    expect(creationIsPlausible('not-a-filetime', NOW)).toBe(false)
  })

  test('the batch script validates pids, uses the .NET StartTime (never CIM) and prints pid=FILETIME', () => {
    const script = winFileTimesScript([4242, 7])!
    expect(script).toContain('GetProcessById')
    expect(script).toContain('ToFileTimeUtc')
    expect(script).not.toMatch(/Cim|Wmi/i)
    expect(script).toContain('4242')
    expect(winFileTimesScript([0])).toBeNull()
    expect(winFileTimesScript([1.5])).toBeNull()
    expect(winFileTimesScript([])).toBeNull()
  })

  test('parseFileTimeLines keeps only valid pid=FILETIME lines for the requested pids', () => {
    const out = parseFileTimeLines(`4242=${ft(NOW)}\r\n7=garbage\r\n99=${ft(NOW)}\r\nnoise\r\n`, [4242, 7])
    expect([...out]).toEqual([[4242, ft(NOW)]])
  })

  test('the kill script reports a mismatch instead of silence, so the reaper can tell it from "unverified"', () => {
    expect(winDaemonProcessScript(4242, '133000000000000000')!).toContain("'mismatch'")
    expect(winDaemonProcessScript(4242)!).not.toContain("'mismatch'")
  })

  test('winKillIfSameProcess maps the helper output to verified | mismatch | unverified', () => {
    const run = (out: string | null) => winKillIfSameProcess(4242, '133000000000000000', () => out)
    expect(run('verified')).toBe('verified')
    expect(run('mismatch')).toBe('mismatch')
    expect(run(null)).toBe('unverified')
    expect(run('')).toBe('unverified')
    expect(run('133000000000000000')).toBe('unverified')
    expect(winKillIfSameProcess(0, '133000000000000000', () => 'verified')).toBe('unverified')
    expect(winKillIfSameProcess(4242, 'nope', () => 'verified')).toBe('unverified')
  })
})

describe('FileTimeCaptureQueue', () => {
  function harness(run: (pids: number[]) => Promise<Map<number, string>>, now = () => NOW) {
    const timers: Array<() => void> = []
    const applied: Array<[FileTimeJob, string]> = []
    const queue = new FileTimeCaptureQueue({
      run, now,
      apply: (job, value) => { applied.push([job, value]) },
      setTimer: (f) => { timers.push(f); return f },
      clearTimer: () => {},
    })
    return { queue, timers, applied }
  }
  const job = (agentId: string, pid: number): FileTimeJob => ({ agentId, instanceId: 1, pid, enqueuedAt: NOW })

  test('a burst of spawns costs ONE PowerShell run', async () => {
    const calls: number[][] = []
    const h = harness(async (pids) => { calls.push(pids); return new Map(pids.map((p) => [p, ft(NOW - 100)])) })
    h.queue.enqueue(job('a', 11)); h.queue.enqueue(job('b', 12)); h.queue.enqueue(job('c', 13))
    expect(h.timers.length).toBe(1) // one flush timer for the whole burst
    h.timers[0]!()
    await h.queue.idle()
    expect(calls).toEqual([[11, 12, 13]])
    expect(h.applied.map(([j]) => j.agentId)).toEqual(['a', 'b', 'c'])
  })

  test('a later burst arms a new run', async () => {
    const calls: number[][] = []
    const h = harness(async (pids) => { calls.push(pids); return new Map(pids.map((p) => [p, ft(NOW - 100)])) })
    h.queue.enqueue(job('a', 11)); h.timers[0]!(); await h.queue.idle()
    h.queue.enqueue(job('b', 12)); h.timers[1]!(); await h.queue.idle()
    expect(calls).toEqual([[11], [12]])
  })

  test('a failed or empty run applies nothing and never throws', async () => {
    const failing = harness(async () => { throw new Error('powershell missing') })
    failing.queue.enqueue(job('a', 11)); failing.timers[0]!(); await failing.queue.idle()
    expect(failing.applied).toEqual([])
    const empty = harness(async () => new Map())
    empty.queue.enqueue(job('a', 11)); empty.timers[0]!(); await empty.queue.idle()
    expect(empty.applied).toEqual([])
  })

  test('a creation later than the enqueue instant (recycled pid) is dropped, a pid missing from the output is skipped', async () => {
    const h = harness(async () => new Map([[11, ft(NOW + 60_000)], [12, ft(NOW - 10)]]))
    h.queue.enqueue(job('late', 11)); h.queue.enqueue(job('ok', 12)); h.queue.enqueue(job('absent', 13))
    h.timers[0]!(); await h.queue.idle()
    expect(h.applied.map(([j]) => j.agentId)).toEqual(['ok'])
  })

  test('an apply failure for one job does not lose the others', async () => {
    const applied: string[] = []
    const timers: Array<() => void> = []
    const queue = new FileTimeCaptureQueue({
      run: async (pids) => new Map(pids.map((p) => [p, ft(NOW - 1)])), now: () => NOW,
      apply: (j) => { if (j.agentId === 'bad') throw new Error('manifest locked'); applied.push(j.agentId) },
      setTimer: (f) => { timers.push(f); return f }, clearTimer: () => {},
    })
    queue.enqueue(job('bad', 11)); queue.enqueue(job('good', 12))
    timers[0]!(); await queue.idle()
    expect(applied).toEqual(['good'])
  })
})

describe('reapWinOrphan (fail closed)', () => {
  const entry = (over: Record<string, unknown> = {}) => ({ agentId: 'a', agentKey: 'claude', pid: 4242, pgid: 4242, startedAt: NOW, daemonPid: 1, ...over }) as never
  const reap = (e: unknown, verdict: 'verified' | 'mismatch' | 'unverified') => {
    const calls: Array<[number, string]> = []
    const result: OrphanVerdict = reapWinOrphan(e as never, (pid, expected) => { calls.push([pid, expected]); return verdict })
    return { result, calls }
  }

  test('an exact FILETIME match kills (through the held-handle helper) and counts as reaped', () => {
    const r = reap(entry({ createdAtFileTime: ft(NOW) }), 'verified')
    expect(r.result).toEqual({ reaped: true })
    expect(r.calls).toEqual([[4242, ft(NOW)]])
  })

  test('a different process under the same pid is skipped, never killed', () => {
    expect(reap(entry({ createdAtFileTime: ft(NOW) }), 'mismatch').result).toEqual({ reaped: false, reason: 'skipped_pid_reused' })
  })

  test('an unverified identity is skipped (fail closed)', () => {
    expect(reap(entry({ createdAtFileTime: ft(NOW) }), 'unverified').result).toEqual({ reaped: false, reason: 'skipped_unverified' })
  })

  test('entries without a valid identity are skipped without asking the OS to kill anything', () => {
    for (const bad of [undefined, '', 'abc', '0', 12345, '01', '1'.repeat(20), "1'; Stop-Process -Id 4 #"]) {
      const r = reap(entry({ createdAtFileTime: bad }), 'verified')
      expect(r.result).toEqual({ reaped: false, reason: 'skipped_no_identity' })
      expect(r.calls).toEqual([])
    }
  })

  test('a pid that is not a positive integer is never passed on', () => {
    for (const pid of [0, -1, 1.5, NaN]) {
      const r = reap(entry({ pid, createdAtFileTime: ft(NOW) }), 'verified')
      expect(r.result).toEqual({ reaped: false, reason: 'skipped_no_pid' })
      expect(r.calls).toEqual([])
    }
  })
})

describe('PR #773 round 5: late exit and leak summary', () => {
  test('a job whose agent exit was observed while the read ran is dropped right before apply', async () => {
    const timers: Array<() => void> = []
    const applied: string[] = []
    let alive = true
    const queue = new FileTimeCaptureQueue({
      run: async (pids) => { alive = false; return new Map(pids.map((p) => [p, ft(NOW - 1)])) }, now: () => NOW,
      apply: (j) => { applied.push(j.agentId) }, isLive: () => alive,
      setTimer: (f) => { timers.push(f); return f }, clearTimer: () => {},
    })
    queue.enqueue({ agentId: 'gone', instanceId: 1, pid: 11, enqueuedAt: NOW })
    timers[0]!(); await queue.idle()
    expect(applied).toEqual([])
  })

  test('countLeakedOrphans counts only entries skipped for want of an identity', () => {
    const verdicts: OrphanVerdict[] = [
      { reaped: false, reason: 'skipped_no_identity' }, { reaped: false, reason: 'skipped_no_identity' },
      { reaped: false, reason: 'skipped_pid_reused' }, { reaped: true }, { reaped: false, reason: 'skipped_unverified' },
    ]
    expect(countLeakedOrphans(verdicts)).toBe(2)
    expect(countLeakedOrphans([])).toBe(0)
  })
})
