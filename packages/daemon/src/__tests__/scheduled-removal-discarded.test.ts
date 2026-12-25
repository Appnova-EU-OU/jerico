// Issue #858: a scheduled worktree is deleted with everything in it, so the removal
// result must say which untracked and ignored files went with it.
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ScheduledRemovalReservations, type ScheduledRemoval } from '../pty/scheduled-removal.js'

const attempt = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function fixture(files: string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'discarded-')))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  git('init', '-q')
  git('config', 'user.email', 't@example.invalid')
  git('config', 'user.name', 't')
  writeFileSync(join(root, '.gitignore'), 'docs/reports/\nnode_modules\ndist/\n')
  writeFileSync(join(root, 'tracked.txt'), 'tracked\n')
  git('add', '.')
  git('commit', '-qm', 'base')
  const worktreePath = join(root, '.jerico', 'sched', 'schedule', 'slot')
  git('worktree', 'add', '-q', '--detach', worktreePath)
  for (const file of files) {
    mkdirSync(dirname(join(worktreePath, file)), { recursive: true })
    writeFileSync(join(worktreePath, file), 'x\n')
  }
  const request: ScheduledRemoval = { operationId: 'discarded-operation', attempts: [
    { agentId: 'sched-worker', spawnAttemptId: attempt },
  ], projectCwd: root, worktreePath, scheduleId: 'schedule', slotKey: 'slot' }
  const reservations = (...args: unknown[]) => new (ScheduledRemovalReservations as any)(
    () => join(root, '.git', 'reservations.json'), ...args) as ScheduledRemovalReservations
  return { root, worktreePath, request, reservations, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('removal reports untracked and ignored files, without dependencies, build output or Jerico\'s own files', async () => {
  const f = fixture(['docs/reports/x.md', 'notes.md', 'node_modules/pkg/index.js', 'pkgs/ui/node_modules/a.js',
    'dist/bundle.js', '.githooks/pre-push', '.mcp.json', '.claude/settings.local.json'])
  try {
    symlinkSync(join(f.root, '.git'), join(f.worktreePath, 'pkgs', 'node_modules'))
    const result = await f.reservations().remove(f.request, () => [])
    expect(result).toEqual({ ok: true, quiescent: true, discarded: { count: 2, names: ['docs/reports/x.md', 'notes.md'] } })
    expect(existsSync(f.worktreePath)).toBe(false)
  } finally { f.cleanup() }
})

test('the list is bounded and the count stays exact', async () => {
  const f = fixture(Array.from({ length: 30 }, (_, i) => `out-${String(i).padStart(2, '0')}-${'n'.repeat(220)}.md`))
  try {
    const result = await f.reservations().remove(f.request, () => []) as { discarded?: { count: number; names: string[] } }
    expect(result.discarded?.count).toBe(30)
    expect(result.discarded?.names).toHaveLength(20)
    expect(Math.max(...result.discarded!.names.map(name => name.length))).toBe(200)
  } finally { f.cleanup() }
})

test('a clean worktree reports nothing', async () => {
  const f = fixture([])
  try {
    expect(await f.reservations().remove(f.request, () => [])).toEqual({ ok: true, quiescent: true })
  } finally { f.cleanup() }
})

test('a failing listing never stops the removal and is reported as unlisted', async () => {
  const f = fixture(['notes.md'])
  try {
    let removed = false
    const reservations = f.reservations(async () => { removed = true; return true }, () => false,
      async () => { throw new Error('listing failed') })
    expect(await reservations.remove(f.request, () => [])).toEqual({ ok: true, quiescent: true, discarded: { unlisted: true } })
    expect(removed).toBe(true)
  } finally { f.cleanup() }
})
