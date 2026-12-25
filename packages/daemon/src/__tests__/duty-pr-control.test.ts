import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DutyPrDaemonCommand } from '@jerico/shared'
import { stageDigest } from '@jerico/shared/live-recipe'
import { dutyPrCommandDigest, dutyPrTargetRefusal, handleDutyPrControl, loadSmokeCandidateExport } from '../git/duty-pr-control'


function controlFixture() {
  const repo = mkdtempSync(join(tmpdir(), 'duty-pr-control-repo-')), root = mkdtempSync(join(tmpdir(), 'duty-pr-control-root-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).trim()
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); writeFileSync(join(repo,'file'), 'base\n'); git('add','file');git('commit','-qm','base')
  const baseSha=git('rev-parse','HEAD'), scheduleId='6e60c8c2-80ef-4f5b-b841-66c8a2ae3ab5', runId='54dfd1c3-5751-4f41-bcf6-fdbbe1acb5f2', slotKey='manual:abc'
  const worktree=join(repo,'.jerico','sched',scheduleId,'manualabc'), head=`jerico/duty/${scheduleId}/${runId}`
  git('worktree','add','-qb',head,worktree,'HEAD'); git('config','extensions.worktreeConfig','true')
  mkdirSync(join(worktree,'.githooks'));writeFileSync(join(worktree,'.githooks','pre-push'),'#!/bin/sh\nexit 1\n');chmodSync(join(worktree,'.githooks','pre-push'),0o755)
  git('-C',worktree,'config','--worktree','core.hooksPath',join(worktree,'.githooks'));writeFileSync(join(worktree,'file'),'candidate\n');git('-C',worktree,'commit','-qam','candidate')
  return { repo, root, git, worktree, baseSha, scheduleId, runId, slotKey }
}

describe('daemon PR control', () => {
 test('target refusals do not expose daemon paths', async () => {
  const { repo, root, git, scheduleId, runId } = controlFixture()
  // Exercise target refusals through the real control boundary, including
  // unknown filesystem errors that must never expose a host path.
  const target = (registeredProjectPath: string, repositoryName: string): DutyPrDaemonCommand => {
    const value: DutyPrDaemonCommand = { type: 'duty_pr_command', action: 'inspect_target', registeredProjectPath, repositoryName, baseRef: 'main', binding: { version: 1, requestId: 'f9f5fb2f-c767-4b6b-9ff2-41cd88799b72', daemonId: 'daemon', workspaceId: 'w', projectId: 'p', scheduleId, runId, operationId: '4cd3b057-7f9e-4fb5-a8f0-171c2a30b2ee', policyGeneration: 0, policyDigest: 'd'.repeat(64), candidateRevision: 0, candidateSha: '', evidenceDigest: '', payloadDigest: '' } }
    value.binding.payloadDigest = dutyPrCommandDigest(value)
    return value
  }
  const subdir = join(repo, 'nested'); mkdirSync(subdir)
  git('remote', 'add', 'origin', 'https://github.com/other/repo.git')
  for (const [path, name, reason] of [[repo, 'bad name', 'invalid_target'], [subdir, 'owner/repo', 'project_mismatch'], [repo, 'owner/repo', 'remote_mismatch'], [join(repo, 'missing'), 'owner/repo', 'candidate_invalid']]) {
    const refused = await handleDutyPrControl(target(path!, name!), root, 'daemon')
    if (reason === 'remote_mismatch') expect(refused?.result).toEqual({ status: 'blocked', reason, value: { observed: 'https://github.com/other/repo.git', expected: 'https://github.com/owner/repo.git' } })
    else expect(refused?.result).toEqual({ status: 'blocked', reason })
    expect(JSON.stringify(refused)).not.toContain(repo)
  }
  git('remote', 'set-url', 'origin', 'https://user:secret@github.com/other/repo.git?token=secret')
  const credentialed = await handleDutyPrControl(target(repo, 'owner/repo'), root, 'daemon')
  expect(credentialed?.result.value).toEqual({ observed: 'https://github.com/other/repo.git', expected: 'https://github.com/owner/repo.git' })
  expect(JSON.stringify(credentialed)).not.toContain('secret')
 })

 test('only accepts exact bound messages and returns no daemon paths', async () => {
  const { repo, root, baseSha, scheduleId, runId, slotKey } = controlFixture()
  const cmd: DutyPrDaemonCommand = { type:'duty_pr_command', action:'inspect_candidate', registeredProjectPath:repo, slotKey, baseSha, binding:{version:1,requestId:'f9f5fb2f-c767-4b6b-9ff2-41cd88799b71',daemonId:'daemon',workspaceId:'w',projectId:'p',scheduleId,runId,operationId:'4cd3b057-7f9e-4fb5-a8f0-171c2a30b2ee',policyGeneration:1,policyDigest:'d'.repeat(64),candidateRevision:1,candidateSha:'',evidenceDigest:'',payloadDigest:''} }
  cmd.binding.payloadDigest=dutyPrCommandDigest(cmd)
  expect(await handleDutyPrControl({ ...cmd, slotKey:'../escape' },root,'daemon')).toBeNull()
  expect(await handleDutyPrControl(cmd,root,'other')).toBeNull()
  const out=await handleDutyPrControl(cmd,root,'daemon')
  expect(out?.result.status).toBe('ok'); expect(out?.result.value?.kind).toBe('candidate')
  expect(JSON.stringify(out)).not.toContain(repo); expect(JSON.stringify(out)).not.toContain(root)
  const smokeBinding = { ...cmd.binding, baseSha, headSha: out!.result.value!.candidateSha as string, treeSha: out!.result.value!.treeSha as string, diffDigest: out!.result.value!.diffDigest as string }
  expect(await loadSmokeCandidateExport(root, smokeBinding)).toContain(root)
  await expect(loadSmokeCandidateExport(root, { ...smokeBinding, headSha: 'f'.repeat(40) })).rejects.toThrow()
  expect((await handleDutyPrControl(cmd,root,'daemon'))?.result.status).toBe('ok')
 })

 test('preparation is idempotent and rejects a changed candidate', async () => {
  const { repo, root, git, worktree, baseSha, scheduleId, runId, slotKey } = controlFixture()
  const cmd: DutyPrDaemonCommand = { type:'duty_pr_command', action:'inspect_candidate', registeredProjectPath:repo, slotKey, baseSha, binding:{version:1,requestId:'f9f5fb2f-c767-4b6b-9ff2-41cd88799b71',daemonId:'daemon',workspaceId:'w',projectId:'p',scheduleId,runId,operationId:'4cd3b057-7f9e-4fb5-a8f0-171c2a30b2ee',policyGeneration:1,policyDigest:'d'.repeat(64),candidateRevision:1,candidateSha:'',evidenceDigest:'',payloadDigest:''} }
  cmd.binding.payloadDigest=dutyPrCommandDigest(cmd)
  expect((await handleDutyPrControl(cmd,root,'daemon'))?.result.status).toBe('ok')
  const prepared: DutyPrDaemonCommand = { ...cmd, action: 'inspect_prepare', binding: { ...cmd.binding, candidateRevision: 2, payloadDigest: '' } }
  prepared.binding.payloadDigest = dutyPrCommandDigest(prepared)
  const firstPrepared = await handleDutyPrControl(prepared, root, 'daemon')
  expect(firstPrepared?.result.status).toBe('ok')
  const cancel: DutyPrDaemonCommand = { type: 'duty_pr_command', action: 'cancel_prepare', binding: { ...prepared.binding, payloadDigest: '' } }
  cancel.binding.payloadDigest = dutyPrCommandDigest(cancel)
  expect((await handleDutyPrControl(cancel, root, 'daemon'))?.result.value?.quiescent).toBe(true)
  expect((await handleDutyPrControl(prepared, root, 'daemon'))?.result.value?.candidateSha).toBe(firstPrepared?.result.value?.candidateSha)
  writeFileSync(join(worktree,'file'),'later candidate\n'); git('-C',worktree,'commit','-qam','later')
  expect((await handleDutyPrControl(cmd,root,'daemon'))?.result.status).toBe('blocked')
 }, 20_000)
})

test('target inspection exposes only known refusal codes', () => {
  for (const reason of ['invalid_target', 'project_mismatch', 'remote_mismatch', 'repository_identity_invalid', 'base_mismatch']) expect(dutyPrTargetRefusal(new Error(reason))).toBe(reason)
  expect(dutyPrTargetRefusal(new Error('failure /private/secret'))).toBeNull()
})

describe('daemon PR control: smoke recipe at the base commit', () => {
 let repo: string, root: string, noRecipeSha: string, baseSha: string, runnableBase: string, removedRunnerSha: string, v2Sha: string
 let recipe: string, v2: string, runner: string, live: Parameters<typeof stageDigest>[0]
 let richBeforeEdit: Awaited<ReturnType<typeof handleDutyPrControl>>
 const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).trim()
 const command = (sha: string, over: Record<string, unknown> = {}): DutyPrDaemonCommand => {
  const cmd = { type: 'duty_pr_command', action: 'inspect_recipe', registeredProjectPath: repo, baseSha: sha, binding: { version: 1, requestId: 'f9f5fb2f-c767-4b6b-9ff2-41cd88799b71', daemonId: 'daemon', workspaceId: 'w', projectId: 'p', scheduleId: '6e60c8c2-80ef-4f5b-b841-66c8a2ae3ab5', runId: '54dfd1c3-5751-4f41-bcf6-fdbbe1acb5f2', operationId: '4cd3b057-7f9e-4fb5-a8f0-171c2a30b2ee', policyGeneration: 1, policyDigest: 'd'.repeat(64), candidateRevision: 1, candidateSha: '', evidenceDigest: '', payloadDigest: '' }, ...over } as DutyPrDaemonCommand
  cmd.binding.payloadDigest = dutyPrCommandDigest(cmd); return cmd
 }
 beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'duty-recipe-repo-')); root = mkdtempSync(join(tmpdir(), 'duty-recipe-root-'))
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(repo, 'file'), 'no recipe yet\n'); git('add', 'file'); git('commit', '-qm', 'before recipe'); noRecipeSha = git('rev-parse', 'HEAD')
  recipe = '{"version":1,"profile":"smoke","port":3950,"steps":[{"name":"t","run":"true"}]}\n'
  mkdirSync(join(repo, '.jerico', 'smoke'), { recursive: true }); writeFileSync(join(repo, '.jerico', 'smoke', 'recipe.json'), recipe); git('add', '.jerico'); git('commit', '-qm', 'recipe'); baseSha = git('rev-parse', 'HEAD')
  writeFileSync(join(repo, '.jerico', 'smoke', 'recipe.json'), recipe.replace('3950', '3951')); git('commit', '-qam', 'candidate edits recipe')
  writeFileSync(join(repo, '.jerico', 'smoke', 'run.mjs'), 'console.log("PASS")\n'); git('add', '.jerico/smoke/run.mjs'); git('commit', '-qm', 'smoke runner'); runnableBase = git('rev-parse', 'HEAD')
  git('rm', '.jerico/smoke/run.mjs'); git('commit', '-qm', 'remove runner'); removedRunnerSha = git('rev-parse', 'HEAD')
  const check = 'console.log(JSON.stringify({version:1,ok:true}))\n'; writeFileSync(join(repo, '.jerico/smoke/check.mjs'), check)
  const blob = git('hash-object', '.jerico/smoke/check.mjs'); runner = 'console.log("runner v2")\n'
  live = { services: [{ name: 'web', argv: ['node', 'server.js'], cwd: '.', port: 43940, env: {} }], ready: { kind: 'tcp' as const, service: 'web', timeoutMs: 500 }, checks: [{ name: 'api', blob, sha256: createHash('sha256').update(check).digest('hex'), timeoutMs: 1000 }], timeouts: { startMs: 1000, readyMs: 2000, checksMs: 3000, teardownMs: 1000 } }
  v2 = JSON.stringify({ version: 2, profile: 'smoke', port: 43940, steps: [{ name: 'check', run: 'true' }], live })
  writeFileSync(join(repo, '.jerico/smoke/recipe.json'), v2); writeFileSync(join(repo, '.jerico/smoke/run.mjs'), runner); git('add', '.jerico'); git('commit', '-qm', 'v2'); v2Sha = git('rev-parse', 'HEAD')
  richBeforeEdit = await handleDutyPrControl(command(v2Sha, { requireLiveStage: true }), root, 'daemon')
  writeFileSync(join(repo, '.jerico/smoke/check.mjs'), 'edited'); writeFileSync(join(repo, '.jerico/smoke/run.mjs'), 'edited'); git('commit', '-qam', 'candidate edits')
 }, 20000)
 afterAll(() => { if (repo) rmSync(repo, { recursive: true, force: true }); if (root) rmSync(root, { recursive: true, force: true }) })
 test('pins legacy recipe to base before later edits', async () => {
  const ok = await handleDutyPrControl(command(baseSha), root, 'daemon')
  expect(ok?.result.status).toBe('ok'); expect(ok?.result.value).toEqual({ baseSha, recipeDigest: createHash('sha256').update(recipe).digest('hex') }); expect(JSON.stringify(ok)).not.toContain(repo)
 })
 test('distinguishes missing recipe and missing commit', async () => {
  expect((await handleDutyPrControl(command(noRecipeSha), root, 'daemon'))?.result).toEqual({ status: 'blocked', reason: 'candidate_invalid' })
  expect((await handleDutyPrControl(command('c'.repeat(40)), root, 'daemon'))?.result.status).toBe('uncertain')
 })
 test('rejects malformed or foreign binding', async () => {
  expect(await handleDutyPrControl({ ...command(baseSha), extra: 1 }, root, 'daemon')).toBeNull()
  expect(await handleDutyPrControl(command('not-a-sha'), root, 'daemon')).toBeNull()
  expect(await handleDutyPrControl(command(baseSha), root, 'other')).toBeNull()
  expect(await handleDutyPrControl(command(runnableBase, { requireRunner: false }), root, 'daemon')).toBeNull()
 })
 test('runner readiness is pinned and creates no state', async () => {
  expect((await handleDutyPrControl(command(baseSha, { requireRunner: true }), root, 'daemon'))?.result).toEqual({ status: 'blocked', reason: 'candidate_invalid' })
  const runnerPath = join(repo, '.jerico/smoke/run.mjs')
  const runnerContents = readFileSync(runnerPath)
  rmSync(runnerPath)
  const untouchedRoot = join(root, 'readiness-must-not-create-this')
  try {
   expect((await handleDutyPrControl(command(runnableBase, { requireRunner: true }), untouchedRoot, 'daemon'))?.result.status).toBe('ok'); expect(existsSync(untouchedRoot)).toBe(false)
  } finally { writeFileSync(runnerPath, runnerContents) }
  expect((await handleDutyPrControl(command(removedRunnerSha, { requireRunner: true }), root, 'daemon'))?.result.status).toBe('blocked')
  expect((await handleDutyPrControl(command(runnableBase, { requireLiveStage: true }), root, 'daemon'))?.result).toEqual({ status: 'blocked', reason: 'candidate_invalid' })
 // The 220ms per-Git stress probe took 5306ms after exceeding 5000ms.
 }, 10_000)
 test('pins v2 recipe, stage and runner digests before later edits', async () => {
  const rich = await handleDutyPrControl(command(v2Sha, { requireLiveStage: true }), root, 'daemon')
  expect(rich?.result.value).toEqual({ baseSha: v2Sha, recipeDigest: createHash('sha256').update(v2).digest('hex'), stageDigest: stageDigest(live), runnerDigest: createHash('sha256').update(runner).digest('hex') })
  expect(richBeforeEdit?.result.value).toEqual(rich?.result.value)
  expect(Object.keys((await handleDutyPrControl(command(v2Sha), root, 'daemon'))!.result.value!).sort()).toEqual(['baseSha', 'recipeDigest'])
 })
})
