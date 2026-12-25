// FIX11 T2 (daemon half) — the real spawn-cwd resolver given the exact shape of a clash seat's spawn (server route output):
// `cwd = daemonLocalPath = <its own worktree>`, `daemonBindingSetVia = 'sched_worktree'`, NOT a scheduled duty. The caller's
// machine-local project override points at the registered main checkout, which is what used to win for the same spawn.
import { describe, expect, test } from 'bun:test'
import { resolveSpawnCwd } from '../ws/client.js'

const MAIN = '/work/project'
const SEAT = '/work/project/.jerico/sched/s1/clash-occ-seat-attempt'
const overrides = { 'project-1': MAIN }
const exists = (...present: string[]) => (p: string) => present.includes(p)

describe('seat cwd resolution', () => {
  test('sched_worktree provenance makes the seat\'s worktree win over the local project override that points at the main checkout', () => {
    expect(resolveSpawnCwd('project-1', SEAT, SEAT, overrides, exists(MAIN, SEAT), 'sched_worktree', false)).toEqual({ kind: 'resolved', path: SEAT, source: 'daemon_override' })
  })

  test('the worktree is missing: refused by name, never the main checkout and never $HOME', () => {
    const resolution = resolveSpawnCwd('project-1', SEAT, SEAT, overrides, exists(MAIN), 'sched_worktree', false)
    expect(resolution).toMatchObject({ kind: 'refused', code: 'CWD_MISSING_ON_DAEMON', reason: 'sched_worktree_missing' })
  })

  test('without the provenance (the pre-FIX11 seat shape) the local override wins — the main checkout — which is exactly the gap', () => {
    expect(resolveSpawnCwd('project-1', SEAT, SEAT, overrides, exists(MAIN, SEAT), 'cli', false)).toEqual({ kind: 'resolved', path: MAIN, source: 'local_override' })
  })
})
