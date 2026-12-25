import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { canonicalDutyPrPathManifest, isDutyPrChangedPathAllowed } from '@jerico/shared'
import { inspectDutyPrCandidate } from '../git/duty-pr-publisher'

const HEAD = 'jerico/duty/6e60c8c2-80ef-4f5b-b841-66c8a2ae3ab5/54dfd1c3-5751-4f41-bcf6-fdbbe1acb5f2'
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }

/** A real repository whose base already contains .github, so modify/delete/rename-out are reachable. */
function fixture(withGithub = true): { repo: string; base: string; git: (...args: string[]) => string } {
  const repo = mkdtempSync(join(tmpdir(), 'duty-pr-paths-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env }).trim()
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.ignorecase', 'false'); git('config', 'core.precomposeunicode', 'false')
  if (withGithub) { mkdirSync(join(repo, '.github', 'workflows'), { recursive: true }); writeFileSync(join(repo, '.github', 'workflows', 'ci.yml'), 'on: push\n') }
  writeFileSync(join(repo, 'file'), 'base\n')
  git('add', '-A'); git('commit', '-qm', 'base')
  const base = git('rev-parse', 'HEAD')
  git('checkout', '-qb', HEAD)
  mkdirSync(join(repo, '.githooks')); writeFileSync(join(repo, '.githooks', 'pre-push'), '#!/bin/sh\nexit 1\n'); chmodSync(join(repo, '.githooks', 'pre-push'), 0o755)
  git('config', 'core.hooksPath', join(repo, '.githooks'))
  return { repo, base, git }
}
/** Index-only add: the exact path bytes reach the commit regardless of filesystem case/normalization folding. */
function addBlob(f: ReturnType<typeof fixture>, path: string, text: string) {
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: f.repo, input: text, encoding: 'utf8', env }).trim()
  f.git('update-index', '--add', '--cacheinfo', `100644,${blob},${path}`)
  f.git('commit', '-qm', `add ${path}`)
  f.git('reset', '-q', '--hard')
}
function write(repo: string, path: string, text: string) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text) }
async function inspect(f: ReturnType<typeof fixture>) { return inspectDutyPrCandidate({ worktreePath: f.repo, expectedHead: HEAD, baseSha: f.base }) }

describe('daemon duty PR .github deny', () => {
  // The third field omits .github from the base: on a case-insensitive volume a
  // `.GitHub` checkout would otherwise collide with it and fail as dirty instead.
  const cases: Array<[string, (f: ReturnType<typeof fixture>) => void, boolean?]> = [
    ['add under .github', f => { write(f.repo, '.github/workflows/evil.yml', 'on: push\n'); f.git('add', '-A', '--', '.', ':(exclude).githooks'); f.git('commit', '-qm', 'add') }],
    ['modify a workflow', f => { write(f.repo, '.github/workflows/ci.yml', 'on: [push, pull_request]\n'); f.git('commit', '-qam', 'modify') }],
    ['delete a workflow', f => { f.git('rm', '-q', '.github/workflows/ci.yml'); f.git('commit', '-qm', 'delete') }],
    ['rename out of .github', f => { f.git('mv', '.github/workflows/ci.yml', 'ci.yml'); f.git('commit', '-qm', 'rename out') }],
    ['rename into .github', f => { f.git('mv', 'file', '.github/file'); f.git('commit', '-qm', 'rename in') }],
    ['case variant .GitHub', f => addBlob(f, '.GitHub/workflows/x.yml', 'x\n'), false],
    ['nested .github', f => { write(f.repo, 'pkg/.github/CODEOWNERS', '* @x\n'); f.git('add', '-A', '--', '.', ':(exclude).githooks'); f.git('commit', '-qm', 'nested') }],
    ['HFS-ignorable spelling', f => addBlob(f, '.git\u200chub/workflows/x.yml', 'x\n')],
    ['trailing dot', f => addBlob(f, '.github./x.yml', 'x\n')],
    ['non-NFC name', f => addBlob(f, 'cafe\u0301.txt', 'x\n')],
  ]
  for (const [name, mutate, withGithub = true] of cases) {
    test(`refuses: ${name}`, async () => {
      const f = fixture(withGithub)
      try {
        mutate(f)
        // Assert the mutation actually reached the commit diff; otherwise a
        // refusal would prove nothing.
        const changed = f.git('diff', '--no-renames', '--name-only', '-z', f.base, 'HEAD').split('\0').filter(Boolean)
        expect(changed.length).toBeGreaterThan(0)
        // Only the intended path is in the diff: the refusal is about it.
        expect(changed.some(path => path.startsWith('.githooks'))).toBe(false)
        expect(changed.some(path => !isDutyPrChangedPathAllowed(path))).toBe(true)
        await expect(inspect(f)).rejects.toThrow('unsafe_diff')
      } finally { rmSync(f.repo, { recursive: true, force: true }) }
    })
  }
  test('an ordinary change passes and reports a sorted manifest bound to the inspection', async () => {
    const f = fixture()
    try {
      write(f.repo, 'src/z.ts', 'z\n'); write(f.repo, 'file', 'candidate\n'); write(f.repo, 'docs/github.md', 'not the segment\n')
      f.git('add', '-A', '--', '.', ':(exclude).githooks'); f.git('commit', '-qm', 'ok')
      const out = await inspect(f)
      expect(out.kind).toBe('candidate')
      expect(out.changedPaths).toEqual([{ path: 'docs/github.md', status: 'A' }, { path: 'file', status: 'M' }, { path: 'src/z.ts', status: 'A' }])
      expect(canonicalDutyPrPathManifest({ version: 1, baseSha: out.baseSha, candidateSha: out.candidateSha, treeSha: out.treeSha, diffDigest: out.diffDigest, entries: out.changedPaths })).toContain('"docs/github.md"')
    } finally { rmSync(f.repo, { recursive: true, force: true }) }
  })
  test('mutation guard: the predicate source still names .github', () => {
    // If someone drops `.github` from the shared predicate the refusals above
    // fail; this keeps the daemon wired to the shared function.
    const source = readFileSync(join(import.meta.dir, '..', 'git', 'duty-pr-publisher.ts'), 'utf8')
    expect(source).toContain('isDutyPrChangedPathAllowed(path)')
    expect(source).not.toContain('function safeChangedPath')
  })
})
