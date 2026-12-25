import { describe, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDutyPrCreateOnlyPushArgs, classifyDutyPrPushOutput } from '../git/duty-pr-publisher'

describe('create-only duty PR push', () => {
 test('cannot update foreign race winner; same-SHA noop is not proof of creation', () => {
  const root = mkdtempSync(join(tmpdir(), 'duty-pr-push-')), repo = join(root, 'repo'), remote = join(root, 'remote.git')
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main', repo); git('init', '-q', '--bare', remote)
  git('-C', repo, 'config', 'user.name', 'Fixture'); git('-C', repo, 'config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(repo, 'file'), 'base\n'); git('-C', repo, 'add', 'file'); git('-C', repo, 'commit', '-qm', 'base'); const base = git('-C', repo, 'rev-parse', 'HEAD')
  writeFileSync(join(repo, 'file'), 'change\n'); git('-C', repo, 'commit', '-qam', 'candidate'); const sha = git('-C', repo, 'rev-parse', 'HEAD')
  const head = 'jerico/duty/6e60c8c2-80ef-4f5b-b841-66c8a2ae3ab5/54dfd1c3-5751-4f41-bcf6-fdbbe1acb5f2'
  const ref = `refs/heads/${head}`
  expect(git('ls-remote', remote, ref)).toBe('')
  git('-C', repo, 'push', remote, `${base}:${ref}`)
  const rejected = spawnSync('git', buildDutyPrCreateOnlyPushArgs(remote, head, sha), { cwd: repo, env, encoding: 'utf8' })
  expect(rejected.status).not.toBe(0); expect(git('--git-dir', remote, 'rev-parse', ref)).toBe(base)
  const fresh = `${head}-not-valid`
  expect(() => buildDutyPrCreateOnlyPushArgs(remote, fresh, sha)).toThrow()
  const head2 = 'jerico/duty/6e60c8c2-80ef-4f5b-b841-66c8a2ae3ab5/7b145699-2437-47e2-980f-176409c97c89'
  const created = spawnSync('git', buildDutyPrCreateOnlyPushArgs(remote, head2, sha), { cwd: repo, env, encoding: 'utf8' })
  expect(created.status).toBe(0); expect(classifyDutyPrPushOutput(created.stdout, sha, head2)).toBe('created')
  const noop = spawnSync('git', buildDutyPrCreateOnlyPushArgs(remote, head2, sha), { cwd: repo, env, encoding: 'utf8' })
  expect(noop.status).toBe(0); expect(classifyDutyPrPushOutput(noop.stdout, sha, head2)).toBe('uncertain')
 })
})
