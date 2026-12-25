import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportDutyPrCandidate, inspectDutyPrCandidate, resolveRegisteredDutyWorktree } from '../git/duty-pr-publisher'

describe('duty PR candidate inspection', () => {
 test('resolves only the registered schedule worktree in the same repository', async () => {
   const repo = mkdtempSync(join(tmpdir(), 'duty-pr-registered-'))
   const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).trim()
   try {
   git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('commit', '--allow-empty', '-qm', 'base')
   const schedule = '6e60c8c2-80ef-4f5b-b841-66c8a2ae3ab5', slot = 'manual:abc', expected = join(repo, '.jerico', 'sched', schedule, 'manualabc')
   git('worktree', 'add', '-qb', 'fixture-head', expected, 'HEAD')
   expect(await resolveRegisteredDutyWorktree(repo, schedule, slot)).toContain('/.jerico/sched/')
   await expect(resolveRegisteredDutyWorktree(repo, schedule, '../escape')).rejects.toThrow()
   } finally { rmSync(repo, { recursive: true, force: true }) }
 })
 const head = 'jerico/duty/6e60c8c2-80ef-4f5b-b841-66c8a2ae3ab5/54dfd1c3-5751-4f41-bcf6-fdbbe1acb5f2'
 async function fixture(run: (f: {repo: string; base: string; git: (...args: string[]) => string}) => Promise<void>) {
   const repo = mkdtempSync(join(tmpdir(), 'duty-pr-candidate-'))
   const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' } }).trim()
   try {
     git('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'file'), 'base\n'); git('add', 'file'); git('commit', '-qm', 'base')
     const base = git('rev-parse', 'HEAD')
     git('checkout', '-qb', head); mkdirSync(join(repo, '.githooks')); writeFileSync(join(repo, '.githooks', 'pre-push'), '#!/bin/sh\nexit 1\n', { mode: 0o755 }); git('config', 'core.hooksPath', join(repo, '.githooks')); writeFileSync(join(repo, 'file'), 'candidate\n'); git('commit', '-qam', 'candidate')
     await run({repo, base, git})
   } finally { rmSync(repo, { recursive: true, force: true }) }
 }
 test('binds and exports the exact committed candidate tree', async () => {
   await fixture(async ({repo, base, git}) => {
     const result = await inspectDutyPrCandidate({worktreePath: repo, expectedHead: head, baseSha: base})
     expect(result.kind).toBe('candidate')
     if (result.kind !== 'candidate') throw new Error('candidate_expected')
     expect(result.candidateSha).toBe(git('rev-parse', 'HEAD'))
     expect(result.treeSha).toBe(git('rev-parse', 'HEAD^{tree}'))
     const exportRoot = mkdtempSync(join(tmpdir(), 'duty-pr-export-'))
     try {
       const scratch = await exportDutyPrCandidate(exportRoot, repo, result.candidateSha, result.treeSha)
       expect(execFileSync('git', ['--git-dir', scratch, 'rev-parse', `${result.candidateSha}^{tree}`], { encoding: 'utf8' }).trim()).toBe(result.treeSha)
     } finally { rmSync(exportRoot, { recursive: true, force: true }) }
   })
 // The 220ms per-Git stress probe took 9268ms after exceeding 5000ms.
 }, 10_000)
 test('refuses malformed head binding', async () => { await fixture(async ({repo, base}) => {
   await expect(inspectDutyPrCandidate({worktreePath: repo, expectedHead: head + '-other', baseSha: base})).rejects.toThrow('invalid_candidate_binding')
 }) })
 test('refuses a different valid head', async () => { await fixture(async ({repo, base}) => {
   const other = 'jerico/duty/6e60c8c2-80ef-4f5b-b841-66c8a2ae3ab5/54dfd1c3-5751-4f41-bcf6-fdbbe1acb5f3'
   await expect(inspectDutyPrCandidate({worktreePath: repo, expectedHead: other, baseSha: base})).rejects.toThrow('head_mismatch')
 }) })
 test('refuses a non-executable hook', async () => { await fixture(async ({repo, base}) => {
   chmodSync(join(repo, '.githooks', 'pre-push'), 0o644)
   await expect(inspectDutyPrCandidate({worktreePath: repo, expectedHead: head, baseSha: base})).rejects.toThrow('refusing_hook_missing')
 }) })
 test('refuses a dirty worktree', async () => { await fixture(async ({repo, base}) => {
   writeFileSync(join(repo, 'file'), 'dirty\n')
   await expect(inspectDutyPrCandidate({worktreePath: repo, expectedHead: head, baseSha: base})).rejects.toThrow('worktree_dirty')
 }) })
})
