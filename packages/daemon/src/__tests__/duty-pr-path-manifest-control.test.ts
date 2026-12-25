import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonicalDutyPrPathManifest, parseDutyPrPathManifest, type DutyPrDaemonCommand } from '@jerico/shared'
import { dutyPrCommandDigest, handleDutyPrControl } from '../git/duty-pr-control'

const scheduleId = '6e60c8c2-80ef-4f5b-b841-66c8a2ae3ab5', runId = '54dfd1c3-5751-4f41-bcf6-fdbbe1acb5f2', slotKey = 'manual:abc'
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }

function registeredCandidate(change: (worktree: string, git: (...a: string[]) => string) => void) {
  const repo = mkdtempSync(join(tmpdir(), 'duty-pr-manifest-repo-')), root = mkdtempSync(join(tmpdir(), 'duty-pr-manifest-root-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env }).trim()
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(repo, 'file'), 'base\n'); git('add', 'file'); git('commit', '-qm', 'base')
  const baseSha = git('rev-parse', 'HEAD')
  const worktree = join(repo, '.jerico', 'sched', scheduleId, 'manualabc'), head = `jerico/duty/${scheduleId}/${runId}`
  git('worktree', 'add', '-qb', head, worktree, 'HEAD'); git('config', 'extensions.worktreeConfig', 'true')
  mkdirSync(join(worktree, '.githooks')); writeFileSync(join(worktree, '.githooks', 'pre-push'), '#!/bin/sh\nexit 1\n'); chmodSync(join(worktree, '.githooks', 'pre-push'), 0o755)
  git('-C', worktree, 'config', '--worktree', 'core.hooksPath', join(worktree, '.githooks'))
  change(worktree, (...a) => git('-C', worktree, ...a))
  return { repo, root, baseSha, cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }) } }
}
function command(action: 'inspect_candidate' | 'inspect_prepare', repo: string, baseSha: string, revision: number, manifest: boolean): DutyPrDaemonCommand {
  const cmd: DutyPrDaemonCommand = { type: 'duty_pr_command', action, registeredProjectPath: repo, slotKey, baseSha, ...(manifest ? { pathManifest: 1 as const } : {}),
    binding: { version: 1, requestId: 'f9f5fb2f-c767-4b6b-9ff2-41cd88799b71', daemonId: 'daemon', workspaceId: 'w', projectId: 'p', scheduleId, runId, operationId: '4cd3b057-7f9e-4fb5-a8f0-171c2a30b2ee', policyGeneration: 1, policyDigest: 'd'.repeat(64), candidateRevision: revision, candidateSha: '', evidenceDigest: '', payloadDigest: '' } }
  cmd.binding.payloadDigest = dutyPrCommandDigest(cmd)
  return cmd
}

describe('daemon changed-path manifest protocol', () => {
  test('manifest is returned only when requested, bound to the same candidate, with a matching digest', async () => {
    const f = registeredCandidate((wt, git) => { writeFileSync(join(wt, 'file'), 'candidate\n'); mkdirSync(join(wt, 'src')); writeFileSync(join(wt, 'src', 'a.ts'), 'a\n'); git('add', '--', 'file', 'src/a.ts'); git('commit', '-qm', 'candidate') })
    try {
      const legacy = await handleDutyPrControl(command('inspect_candidate', f.repo, f.baseSha, 1, false), f.root, 'daemon')
      expect(legacy?.result.status).toBe('ok')
      // An older server requires exactly the six candidate fields.
      expect(Object.keys(legacy!.result.value!).sort()).toEqual(['baseSha', 'candidateSha', 'commitCount', 'diffDigest', 'kind', 'treeSha'])
      for (const action of ['inspect_candidate', 'inspect_prepare'] as const) {
        const out = await handleDutyPrControl(command(action, f.repo, f.baseSha, action === 'inspect_candidate' ? 1 : 2, true), f.root, 'daemon')
        expect(out?.result.status).toBe('ok')
        const v = out!.result.value!
        expect(Object.keys(v).length).toBe(8)
        const manifest = parseDutyPrPathManifest(v.pathManifest)
        expect(manifest).not.toBeNull()
        expect(manifest!.entries).toEqual([{ path: 'file', status: 'M' }, { path: 'src/a.ts', status: 'A' }])
        expect([manifest!.baseSha, manifest!.candidateSha, manifest!.treeSha, manifest!.diffDigest]).toEqual([v.baseSha, v.candidateSha, v.treeSha, v.diffDigest])
        expect(v.pathManifestDigest).toBe(createHash('sha256').update(canonicalDutyPrPathManifest(manifest!)).digest('hex'))
        expect(JSON.stringify(out)).not.toContain(f.repo)
      }
      // The fenced replay of a completed prepare carries the same manifest.
      const replay = await handleDutyPrControl(command('inspect_prepare', f.repo, f.baseSha, 2, true), f.root, 'daemon')
      expect(replay?.result.value?.pathManifestDigest).toBeString()
    } finally { f.cleanup() }
  })
  test('a .github candidate is refused before any manifest is produced', async () => {
    const f = registeredCandidate((wt, git) => { mkdirSync(join(wt, '.github', 'workflows'), { recursive: true }); writeFileSync(join(wt, '.github', 'workflows', 'x.yml'), 'on: push\n'); git('add', '--', '.github/workflows/x.yml'); git('commit', '-qm', 'workflow') })
    try {
      const out = await handleDutyPrControl(command('inspect_candidate', f.repo, f.baseSha, 1, true), f.root, 'daemon')
      expect(out?.result.status).toBe('blocked')
      expect(out?.result.value).toBeUndefined()
    } finally { f.cleanup() }
  })
  test('unsafe prepare is blocked, replayable, and does not fence a later safe revision', async () => {
    const f = registeredCandidate((wt, git) => { mkdirSync(join(wt, '.github', 'workflows'), { recursive: true }); writeFileSync(join(wt, '.github', 'workflows', 'x.yml'), 'on: push\n'); git('add', '--', '.github/workflows/x.yml'); git('commit', '-qm', 'workflow') })
    try {
      const wt = join(f.repo, '.jerico', 'sched', scheduleId, 'manualabc')
      const git = (...args: string[]) => execFileSync('git', ['-C', wt, ...args], { encoding: 'utf8', env }).trim()
      expect(git('diff', '--name-status', f.baseSha, 'HEAD')).toContain('A\t.github/workflows/x.yml')
      const cmd = command('inspect_prepare', f.repo, f.baseSha, 1, true)
      expect((await handleDutyPrControl(cmd, f.root, 'daemon'))?.result).toEqual({ status: 'blocked', reason: 'candidate_invalid' })
      expect((await handleDutyPrControl(cmd, f.root, 'daemon'))?.result).toEqual({ status: 'blocked', reason: 'candidate_invalid' })
      const cancel = { type: 'duty_pr_command' as const, action: 'cancel_prepare' as const, binding: { ...cmd.binding, payloadDigest: '' } }
      cancel.binding.payloadDigest = dutyPrCommandDigest(cancel)
      expect((await handleDutyPrControl(cancel, f.root, 'daemon'))?.result).toEqual({ status: 'ok', value: { quiescent: true } })
      // Deleting the path in a later commit would still push the workflow in history, so recover from the base.
      git('reset', '-q', '--hard', f.baseSha); writeFileSync(join(wt, 'file'), 'safe\n'); git('add', 'file'); git('commit', '-qm', 'safe')
      expect(git('diff', '--name-only', f.baseSha, 'HEAD')).toBe('file')
      expect((await handleDutyPrControl(command('inspect_prepare', f.repo, f.baseSha, 2, true), f.root, 'daemon'))?.result.status).toBe('ok')
    } finally { f.cleanup() }
  })
  test('inspection I/O failure remains uncertain and cannot certify cancellation', async () => {
    const f = registeredCandidate((wt, git) => { writeFileSync(join(wt, 'file'), 'c\n'); git('commit', '-qam', 'c') })
    try {
      const cmd = command('inspect_prepare', join(f.repo, 'missing'), f.baseSha, 1, true)
      expect((await handleDutyPrControl(cmd, f.root, 'daemon'))?.result.status).toBe('uncertain')
      expect((await handleDutyPrControl(cmd, f.root, 'daemon'))?.result.status).toBe('uncertain')
      const cancel = { type: 'duty_pr_command' as const, action: 'cancel_prepare' as const, binding: { ...cmd.binding, payloadDigest: '' } }
      cancel.binding.payloadDigest = dutyPrCommandDigest(cancel)
      expect((await handleDutyPrControl(cancel, f.root, 'daemon'))?.result.status).toBe('uncertain')
    } finally { f.cleanup() }
  })
  test('an invalid manifest request value is rejected as an unbound command', async () => {
    const f = registeredCandidate((wt, git) => { writeFileSync(join(wt, 'file'), 'c\n'); git('commit', '-qam', 'c') })
    try {
      const bad = { ...command('inspect_candidate', f.repo, f.baseSha, 1, false), pathManifest: 2 } as unknown as DutyPrDaemonCommand
      bad.binding = { ...bad.binding, payloadDigest: dutyPrCommandDigest(bad) }
      expect(await handleDutyPrControl(bad, f.root, 'daemon')).toBeNull()
    } finally { f.cleanup() }
  })
})

// ---- FIX2: deterministic refusals complete the prepare fence; every commit is path-checked ----
import { existsSync } from 'node:fs'

type Fixture = ReturnType<typeof registeredCandidate>
const wtOf = (f: Fixture) => join(f.repo, '.jerico', 'sched', scheduleId, 'manualabc')
const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim()
function cancelFor(cmd: DutyPrDaemonCommand): DutyPrDaemonCommand {
  const cancel = { type: 'duty_pr_command' as const, action: 'cancel_prepare' as const, binding: { ...cmd.binding, payloadDigest: '' } }
  cancel.binding.payloadDigest = dutyPrCommandDigest(cancel)
  return cancel
}
/** The refusal completes the fence: blocked now, the same blocked on replay, and a running fence is not left behind (cancel reports quiescent). */
async function expectCompletedRefusal(f: Fixture, baseSha: string, revision: number) {
  const cmd = command('inspect_prepare', f.repo, baseSha, revision, true)
  expect((await handleDutyPrControl(cmd, f.root, 'daemon'))?.result).toEqual({ status: 'blocked', reason: 'candidate_invalid' })
  expect(existsSync(join(f.root, 'inspection-fences', `${cmd.binding.operationId}-${revision}.complete`))).toBe(true)
  expect((await handleDutyPrControl(cmd, f.root, 'daemon'))?.result).toEqual({ status: 'blocked', reason: 'candidate_invalid' })
  expect((await handleDutyPrControl(cancelFor(cmd), f.root, 'daemon'))?.result).toEqual({ status: 'ok', value: { quiescent: true } })
}
async function expectRecovers(f: Fixture, baseSha: string, revision: number) {
  expect((await handleDutyPrControl(command('inspect_prepare', f.repo, baseSha, revision, true), f.root, 'daemon'))?.result.status).toBe('ok')
}

describe('deterministic refusals complete the prepare fence', () => {
  test('worktree_dirty', async () => {
    const f = registeredCandidate((wt, git) => { writeFileSync(join(wt, 'file'), 'c\n'); git('commit', '-qam', 'c'); writeFileSync(join(wt, 'stray'), 'x\n') })
    try { await expectCompletedRefusal(f, f.baseSha, 1); rmSync(join(wtOf(f), 'stray')); await expectRecovers(f, f.baseSha, 2) } finally { f.cleanup() }
  })
  test('head_mismatch', async () => {
    const f = registeredCandidate((wt, git) => { writeFileSync(join(wt, 'file'), 'c\n'); git('commit', '-qam', 'c'); git('checkout', '-q', '-b', 'other') })
    try { await expectCompletedRefusal(f, f.baseSha, 1); gitIn(wtOf(f), 'checkout', '-q', `jerico/duty/${scheduleId}/${runId}`); await expectRecovers(f, f.baseSha, 2) } finally { f.cleanup() }
  })
  test('refusing_hook_missing (pre-push removed, and hooksPath unset)', async () => {
    const f = registeredCandidate((wt, git) => { writeFileSync(join(wt, 'file'), 'c\n'); git('commit', '-qam', 'c'); rmSync(join(wt, '.githooks', 'pre-push')) })
    try {
      await expectCompletedRefusal(f, f.baseSha, 1)
      writeFileSync(join(wtOf(f), '.githooks', 'pre-push'), '#!/bin/sh\nexit 1\n'); chmodSync(join(wtOf(f), '.githooks', 'pre-push'), 0o755)
      await expectRecovers(f, f.baseSha, 2)
      gitIn(wtOf(f), 'config', '--worktree', '--unset', 'core.hooksPath')
      await expectCompletedRefusal(f, f.baseSha, 3)
    } finally { f.cleanup() }
  })
  test('base_not_ancestor', async () => {
    let unrelated = ''
    const f = registeredCandidate((wt, git) => { writeFileSync(join(wt, 'file'), 'c\n'); git('commit', '-qam', 'c'); unrelated = git('commit-tree', git('rev-parse', 'HEAD^{tree}'), '-m', 'unrelated') })
    try { await expectCompletedRefusal(f, unrelated, 1); await expectRecovers(f, f.baseSha, 2) } finally { f.cleanup() }
  })
  test('candidate_history_not_linear (merge commit)', async () => {
    const f = registeredCandidate((wt, git) => {
      git('checkout', '-q', '-b', 'side'); writeFileSync(join(wt, 'side'), 's\n'); git('add', 'side'); git('commit', '-qm', 'side'); git('checkout', '-q', `jerico/duty/${scheduleId}/${runId}`)
      writeFileSync(join(wt, 'file'), 'c\n'); git('commit', '-qam', 'c'); git('merge', '-q', '--no-ff', '-m', 'merge', 'side')
    })
    try { await expectCompletedRefusal(f, f.baseSha, 1) } finally { f.cleanup() }
  })
  test('candidate_history_too_large (1001 commits)', async () => {
    const f = registeredCandidate((wt, git) => {
      const head = `jerico/duty/${scheduleId}/${runId}`, parent = git('rev-parse', 'HEAD')
      const stream = Array.from({ length: 1001 }, (_, i) => `commit refs/heads/${head}\ncommitter F <f@example.invalid> ${1700000001 + i} +0000\ndata 1\nx\n${i === 0 ? 'from ' + parent + '\n' : ''}\n`).join('')
      execFileSync('git', ['-C', wt, 'fast-import', '--force', '--quiet'], { input: stream, env })
      git('reset', '-q', '--hard', head)
    })
    try { await expectCompletedRefusal(f, f.baseSha, 1) } finally { f.cleanup() }
  })
  test('unsafe_diff: net .github add, and add-then-delete across commits', async () => {
    const addThenDelete = registeredCandidate((wt, git) => {
      mkdirSync(join(wt, '.github', 'workflows'), { recursive: true }); writeFileSync(join(wt, '.github', 'workflows', 'x.yml'), 'on: push\n'); git('add', '--', '.github/workflows/x.yml'); git('commit', '-qm', 'add workflow')
      git('rm', '-q', '.github/workflows/x.yml'); writeFileSync(join(wt, 'file'), 'safe\n'); git('add', 'file'); git('commit', '-qm', 'remove workflow')
    })
    try {
      // The net diff is only `file`: the old net-only check accepted this history.
      expect(gitIn(wtOf(addThenDelete), 'diff', '--name-only', addThenDelete.baseSha, 'HEAD')).toBe('file')
      await expectCompletedRefusal(addThenDelete, addThenDelete.baseSha, 1)
      const direct = await handleDutyPrControl(command('inspect_candidate', addThenDelete.repo, addThenDelete.baseSha, 1, true), addThenDelete.root, 'daemon')
      expect(direct?.result).toEqual({ status: 'blocked', reason: 'candidate_invalid' })
      // A fresh safe linear candidate (new branch tip from base) recovers on a new revision.
      gitIn(wtOf(addThenDelete), 'reset', '-q', '--hard', addThenDelete.baseSha); writeFileSync(join(wtOf(addThenDelete), 'file'), 'safe\n'); gitIn(wtOf(addThenDelete), 'commit', '-qam', 'safe')
      await expectRecovers(addThenDelete, addThenDelete.baseSha, 2)
    } finally { addThenDelete.cleanup() }
  })
  test('IO/unknown failures stay uncertain (not in the allowlist)', async () => {
    const f = registeredCandidate((wt, git) => { writeFileSync(join(wt, 'file'), 'c\n'); git('commit', '-qam', 'c') })
    try {
      const cmd = command('inspect_prepare', f.repo, 'a'.repeat(40), 1, true) // object absent: git exits 128, not a verdict
      expect((await handleDutyPrControl(cmd, f.root, 'daemon'))?.result.status).toBe('uncertain')
      expect((await handleDutyPrControl(cancelFor(cmd), f.root, 'daemon'))?.result.status).toBe('uncertain')
    } finally { f.cleanup() }
  })
})

// Simulate the git executable disappearing after the preceding successful command.
test('git config spawn ENOENT and ENOTDIR stay uncertain and keep the inspection fence', async () => {
  for (const code of ['ENOENT', 'ENOTDIR'] as const) {
    const f = registeredCandidate((wt, git) => { writeFileSync(join(wt, 'file'), 'c\n'); git('commit', '-qam', 'c') })
    const oldPath = process.env.PATH
    try {
      const bin = join(f.root, 'bin')
      mkdirSync(bin)
      const gitPath = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim()
      const action = code === 'ENOENT' ? '/bin/rm "$0"' : `/bin/mv "${bin}" "${bin}-old"; printf x > "${bin}"`
      writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" symbolic-ref "*) ${action} ;; esac\nexec "${gitPath}" "$@"\n`)
      chmodSync(join(bin, 'git'), 0o755)
      process.env.PATH = bin
      const cmd = command('inspect_prepare', f.repo, f.baseSha, 1, true)
      expect((await handleDutyPrControl(cmd, f.root, 'daemon'))?.result).toEqual({ status: 'uncertain', reason: 'operation_uncertain' })
      expect(existsSync(join(bin, 'git'))).toBe(false)
      expect(existsSync(`${bin}-old`)).toBe(code === 'ENOTDIR')
      expect(existsSync(join(f.root, 'inspection-fences', `${cmd.binding.operationId}-1.complete`))).toBe(false)
      expect((await handleDutyPrControl(cancelFor(cmd), f.root, 'daemon'))?.result.status).toBe('uncertain')
    } finally { process.env.PATH = oldPath; f.cleanup() }
  }
})
