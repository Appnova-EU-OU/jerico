import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { parseRecipeV2, stageDigest, sha256Hex } from '@jerico/shared/live-recipe'
import { isDutyPrChangedPathAllowed, sortDutyPrChangedPaths, type DutyPrChangedPathEntry, type DutyPrChangedPathStatus } from '@jerico/shared'
import { claimDutyPrOperation, dutyPrExecutorQuiescent, readDutyPrOperation, recordDutyPrExecutorPid, recordDutyPrObservation } from './duty-pr-journal.js'

const execFileAsync = promisify(execFile)
const SHA = /^[a-f0-9]{40}$/
const HEAD = /^jerico\/duty\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const MAX_OUTPUT = 16 * 1024 * 1024
function gitEnvironment(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  return { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' }
}
async function git(cwd: string, args: string[]): Promise<Buffer> {
  const { stdout } = await execFileAsync('git', ['-c', 'core.fsmonitor=false', '-c', 'diff.external=', ...args], { cwd, env: gitEnvironment(), encoding: 'buffer', maxBuffer: MAX_OUTPUT, timeout: 30_000 })
  return stdout
}
async function gitText(cwd: string, args: string[]): Promise<string> { return (await git(cwd, args)).toString('utf8').trim() }
export interface DutyPrCandidateInput {
  /** Resolved by the daemon from its registered worktree; never a worker-supplied path. */
  worktreePath: string
  expectedHead: string
  baseSha: string
}
/**
 * Refusals that are raised only after every git subprocess of the inspection has
 * completed, so they prove quiescence. Anything else (spawn, IO, timeout, unknown)
 * is NOT in this set and must stay uncertain.
 */
export const DUTY_PR_DETERMINISTIC_REFUSALS = ['invalid_candidate_binding', 'worktree_mismatch', 'head_mismatch', 'refusing_hook_missing', 'worktree_dirty', 'invalid_candidate_sha', 'invalid_tree_sha', 'base_not_ancestor', 'candidate_history_too_large', 'candidate_history_not_linear', 'candidate_history_mismatch', 'invalid_diff', 'unsafe_diff'] as const
export type DutyPrDeterministicRefusalCode = typeof DUTY_PR_DETERMINISTIC_REFUSALS[number]
export class DutyPrCandidateRefusal extends Error {
  readonly code: DutyPrDeterministicRefusalCode
  constructor(code: DutyPrDeterministicRefusalCode) { super(code); this.name = 'DutyPrCandidateRefusal'; this.code = code }
}
const refuse = (code: DutyPrDeterministicRefusalCode): DutyPrCandidateRefusal => new DutyPrCandidateRefusal(code)
export type DutyPrCandidate = { kind: 'no_changes' | 'candidate'; baseSha: string; candidateSha: string; treeSha: string; diffDigest: string; commitCount: number }
/** The canonical changed paths travel beside the six-field candidate, never inside it (old servers require exactly six). */
export type DutyPrInspectedCandidate = DutyPrCandidate & { changedPaths: DutyPrChangedPathEntry[] }

/** Inspect a committed linear candidate without changing the author's checkout. */
/** Applies the shared path predicate to raw -z rows; a duplicate (case-insensitive) path is only a fault within one net diff. */
function parsePathRows(raw: Buffer, uniquePaths: boolean): DutyPrChangedPathEntry[] {
  if (raw.length === 0) return []
  const entries = raw.toString('utf8').split('\0')
  if (entries.pop() !== '' || entries.length % 2 !== 0) throw refuse('invalid_diff')
  const seen = new Set<string>()
  const changedPaths: DutyPrChangedPathEntry[] = []
  // --no-renames reports a rename as a delete of the old path and an add of the
  // new one, so both sides of every rename pass through the same predicate.
  for (let i = 0; i < entries.length; i += 2) {
    const meta = entries[i] ?? ''
    const path = entries[i + 1] ?? ''
    if (!/^:[0-7]{6} [0-7]{6} [a-f0-9]+ [a-f0-9]+ [AMDT]$/.test(meta) || meta.startsWith(':160000 ') || meta.slice(8, 14) === '160000' || !isDutyPrChangedPathAllowed(path) || (uniquePaths && seen.has(path.toLowerCase()))) throw refuse('unsafe_diff')
    seen.add(path.toLowerCase())
    changedPaths.push({ path, status: meta.slice(-1) as DutyPrChangedPathStatus })
  }
  return changedPaths
}

export async function inspectDutyPrCandidate(input: DutyPrCandidateInput): Promise<DutyPrInspectedCandidate> {
  if (!isAbsolute(input.worktreePath) || !HEAD.test(input.expectedHead) || !SHA.test(input.baseSha)) throw refuse('invalid_candidate_binding')
  const cwd = await realpath(input.worktreePath)
  if (await realpath(await gitText(cwd, ['rev-parse', '--show-toplevel'])) !== cwd) throw refuse('worktree_mismatch')
  const head = await gitText(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  if (head !== input.expectedHead) throw refuse('head_mismatch')
  // A hooks path that is unset (git config exit 1) or whose pre-push file is gone is a
  // definitive absence of the refusing hook, not an unknown outcome.
  let hookPath: string
  try { hookPath = await gitText(cwd, ['config', '--get', 'core.hooksPath']) } catch (error) {
    if ((error as { code?: unknown }).code === 1) throw refuse('refusing_hook_missing')
    throw error
  }
  try {
    if (!isAbsolute(hookPath) || await realpath(hookPath) !== join(cwd, '.githooks') || await readFile(join(hookPath, 'pre-push'), 'utf8') !== '#!/bin/sh\nexit 1\n') throw refuse('refusing_hook_missing')
    const hook = await lstat(join(hookPath, 'pre-push'))
    if (!hook.isFile() || !(hook.mode & 0o111)) throw refuse('refusing_hook_missing')
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code === 'ENOENT' || code === 'ENOTDIR') throw refuse('refusing_hook_missing')
    throw error
  }
  const status = (await git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).toString('utf8').split('\0').filter(Boolean)
  if (status.some(row => row !== '?? .githooks/pre-push')) throw refuse('worktree_dirty')
  const candidateSha = await gitText(cwd, ['rev-parse', '--verify', 'HEAD^{commit}'])
  if (!SHA.test(candidateSha)) throw refuse('invalid_candidate_sha')
  try { await git(cwd, ['merge-base', '--is-ancestor', input.baseSha, candidateSha]) } catch (error) {
    // Exit status 1 is git's definitive "not an ancestor"; every other failure is not a verdict.
    if ((error as { code?: unknown }).code === 1) throw refuse('base_not_ancestor')
    throw error
  }
  const treeSha = await gitText(cwd, ['rev-parse', '--verify', `${candidateSha}^{tree}`])
  if (!SHA.test(treeSha)) throw refuse('invalid_tree_sha')
  const history = (await gitText(cwd, ['rev-list', '--parents', `${input.baseSha}..${candidateSha}`])).split('\n').filter(Boolean)
  if (history.length > 1000) throw refuse('candidate_history_too_large')
  let expected = candidateSha
  for (const line of history) {
    const parts = line.split(' ')
    if (parts.length !== 2 || parts[0] !== expected || !SHA.test(parts[1] ?? '')) throw refuse('candidate_history_not_linear')
    expected = parts[1]!
  }
  if (expected !== input.baseSha) throw refuse('candidate_history_mismatch')
  // Every commit in base..candidate is pushed, so each commit's own changes pass
  // the same predicate: add-then-delete of a denied path must not slip through.
  let child = candidateSha
  for (const line of history) {
    const parent = line.split(' ')[1]!
    parsePathRows(await git(cwd, ['diff-tree', '-r', '--raw', '-z', '--no-renames', '--no-ext-diff', parent, child]), false)
    child = parent
  }
  const raw = await git(cwd, ['diff', '--no-ext-diff', '--no-renames', '--raw', '-z', input.baseSha, candidateSha, '--'])
  if (raw.length === 0) return { kind: 'no_changes', baseSha: input.baseSha, candidateSha, treeSha, diffDigest: createHash('sha256').update('').digest('hex'), commitCount: history.length, changedPaths: [] }
  const changedPaths = parsePathRows(raw, true)
  const diff = await git(cwd, ['diff', '--no-ext-diff', '--no-renames', '--binary', '--full-index', input.baseSha, candidateSha, '--'])
  return { kind: 'candidate', baseSha: input.baseSha, candidateSha, treeSha, diffDigest: createHash('sha256').update(diff).digest('hex'), commitCount: history.length, changedPaths: sortDutyPrChangedPaths(changedPaths) }
}

/** The caller supplies an already-inspected canonical target; no ref or option comes from a worker. */
export function buildDutyPrCreateOnlyPushArgs(remote: string, head: string, candidateSha: string): string[] {
  if (!HEAD.test(head) || !SHA.test(candidateSha) || !remote || remote.startsWith('-') || /[\x00-\x1f\x7f]/.test(remote)) throw new Error('invalid_push_binding')
  const ref = `refs/heads/${head}`
  return ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', 'push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no', `--force-with-lease=${ref}:`, '--', remote, `${candidateSha}:${ref}`]
}

/** A no-op may have been created by another actor; it is never creation proof. */
export function classifyDutyPrPushOutput(stdout: string, candidateSha: string, head: string): 'created' | 'uncertain' {
  if (!HEAD.test(head) || !SHA.test(candidateSha)) return 'uncertain'
  const expected = `${candidateSha}:refs/heads/${head}`
  const entries = stdout.split(/\r?\n/).filter(line => /^[ *+=!-]\t/.test(line))
  if (entries.length !== 1) return 'uncertain'
  const [flag, refspec, summary] = entries[0]!.split('\t')
  return flag === '*' && refspec === expected && summary === '[new branch]' ? 'created' : 'uncertain'
}

export interface DutyPrTarget {
  repositoryId: string
  repositoryName: string
  remoteUrl: string
  baseRef: string
}
function validTarget(target: DutyPrTarget): boolean {
  return /^[1-9][0-9]{0,23}$/.test(target.repositoryId) && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(target.repositoryName)
    && target.remoteUrl === `https://github.com/${target.repositoryName}.git`
    && target.baseRef.length > 0 && target.baseRef.length <= 255 && !target.baseRef.startsWith('-') && !target.baseRef.startsWith('/')
    && !target.baseRef.endsWith('/') && !target.baseRef.endsWith('.') && !/[\x00-\x20\x7f~^:?*\\\[]/.test(target.baseRef)
    && !target.baseRef.includes('..') && !target.baseRef.includes('@{') && !target.baseRef.includes('//')
    && target.baseRef.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock'))
}
const SAFE_GIT_NETWORK = ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', '-c', 'core.hooksPath=/dev/null']
async function networkGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', [...SAFE_GIT_NETWORK, ...args], { cwd, env: gitEnvironment(), encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 30_000 })
  return stdout
}
async function remoteHead(cwd: string, target: DutyPrTarget, ref: string): Promise<string | null> {
  const output = await networkGit(cwd, ['ls-remote', '--refs', '--', target.remoteUrl, ref])
  const lines = output.split(/\r?\n/).filter(Boolean)
  if (lines.length === 0) return null
  if (lines.length !== 1) throw new Error('remote_ambiguous')
  const fields = lines[0]!.split('\t')
  if (fields.length !== 2 || fields[1] !== ref || !SHA.test(fields[0] ?? '')) throw new Error('remote_ambiguous')
  return fields[0]!
}
async function inspectRepositoryId(target: DutyPrTarget): Promise<boolean> {
  const { stdout } = await execFileAsync('gh', ['api', '--hostname', 'github.com', `repos/${target.repositoryName}`, '--jq', '.id'], { env: gitEnvironment(), encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 30_000 })
  return stdout.trim() === target.repositoryId
}

/** Derive the worktree from the registered project, and reject symlink escape. */
export async function resolveRegisteredDutyWorktree(projectPath: string, scheduleId: string, slotKey: string): Promise<string> {
  if (!isAbsolute(projectPath) || !UUID.test(scheduleId) || !/^[A-Za-z0-9_.:-]{1,128}$/.test(slotKey) || slotKey === '.' || slotKey === '..') throw new Error('invalid_worktree_binding')
  const root = await realpath(projectPath)
  const expected = join(root, '.jerico', 'sched', scheduleId, slotKey.replace(/:/g, ''))
  if (await realpath(expected) !== expected) throw new Error('worktree_escape')
  const listed = (await git(root, ['worktree', 'list', '--porcelain', '-z'])).toString('utf8').split('\0')
  if (!listed.includes(`worktree ${expected}`)) throw new Error('worktree_not_registered')
  const rootCommon = await realpath(resolve(root, await gitText(root, ['rev-parse', '--git-common-dir'])))
  const worktreeCommon = await realpath(resolve(expected, await gitText(expected, ['rev-parse', '--git-common-dir'])))
  if (rootCommon !== worktreeCommon) throw new Error('repository_mismatch')
  return expected
}

/** Typed inspection refusals carry only safe, bounded display data. */
export class DutyPrTargetMismatch extends Error {
  constructor(reason: 'remote_mismatch' | 'base_mismatch', readonly details: Record<string, string>) { super(reason) }
}
function safeRemoteForDisplay(value: string): string | null {
  if (value.length > 2048 || /[\x00-\x20\x7f]/.test(value)) return null
  try {
    const url = new URL(value)
    if (!['https:', 'http:', 'ssh:'].includes(url.protocol) || !url.hostname) return null
    url.username = ''; url.password = ''; url.search = ''; url.hash = ''
    return url.toString()
  } catch {
    // SCP-style Git URLs can contain userinfo; omit it and expose only a safe host/path.
    const match = value.match(/^(?:[^@/:]+@)?([A-Za-z0-9.-]+):([A-Za-z0-9_./-]+)$/)
    return match ? `${match[1]}:${match[2]}` : null
  }
}

export interface DutyPrTargetInspection { repositoryId: string; repositoryName: string; remoteUrl: string; baseRef: string; baseTip: string; sourceBranch: string; sourceSha: string }
/** Canonical remote and numeric repository identity are observed, not supplied as authority. */
export async function inspectDutyPrTarget(projectPath: string, repositoryName: string, baseRef: string): Promise<DutyPrTargetInspection> {
  const target: DutyPrTarget = { repositoryId: '1', repositoryName, remoteUrl: `https://github.com/${repositoryName}.git`, baseRef }
  if (!isAbsolute(projectPath) || !validTarget(target)) throw new Error('invalid_target')
  const root = await realpath(projectPath)
  if (await realpath(await gitText(root, ['rev-parse', '--show-toplevel'])) !== root) throw new Error('project_mismatch')
  const remote = await gitText(root, ['config', '--get', 'remote.origin.url'])
  if (remote !== target.remoteUrl) {
    const observed = safeRemoteForDisplay(remote)
    if (observed) throw new DutyPrTargetMismatch('remote_mismatch', { observed, expected: target.remoteUrl })
    throw new Error('remote_mismatch')
  }
  const { stdout } = await execFileAsync('gh', ['api', '--hostname', 'github.com', `repos/${repositoryName}`, '--jq', '.id'], { env: gitEnvironment(), encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 30_000 })
  const repositoryId = stdout.trim()
  if (!/^[1-9][0-9]{0,23}$/.test(repositoryId)) throw new Error('repository_identity_invalid')
  const baseTip = await remoteHead(root, { ...target, repositoryId }, `refs/heads/${baseRef}`)
  const sourceBranch = await gitText(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  const sourceSha = await gitText(root, ['rev-parse', '--verify', 'HEAD^{commit}'])
  if (!baseTip || !SHA.test(sourceSha) || baseTip !== sourceSha || sourceBranch !== baseRef) {
    if (baseTip && SHA.test(sourceSha) && sourceBranch.length <= 255 && /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(sourceBranch)) throw new DutyPrTargetMismatch('base_mismatch', { branch: sourceBranch, observedSha: sourceSha, expectedSha: baseTip })
    throw new Error('base_mismatch')
  }
  return { repositoryId, repositoryName, remoteUrl: target.remoteUrl, baseRef, baseTip, sourceBranch, sourceSha }
}
/** Scratch root and worktree are daemon-resolved paths, never worker-selected. */
export async function exportDutyPrCandidate(scratchRoot: string, worktreePath: string, candidateSha: string, expectedTree: string): Promise<string> {
  if (!isAbsolute(scratchRoot) || !isAbsolute(worktreePath) || !SHA.test(candidateSha) || !SHA.test(expectedTree)) throw new Error('invalid_export_binding')
  const source = await realpath(worktreePath)
  await mkdir(scratchRoot, { recursive: true, mode: 0o700 })
  const scratch = await mkdtemp(join(await realpath(scratchRoot), 'candidate-'))
  await git(scratch, ['init', '--bare', '.'])
  await git(scratch, ['-c', 'protocol.file.allow=always', 'fetch', '--no-tags', '--no-write-fetch-head', '--', source, candidateSha])
  const commit = await gitText(scratch, ['rev-parse', '--verify', `${candidateSha}^{commit}`])
  const tree = await gitText(scratch, ['rev-parse', '--verify', `${candidateSha}^{tree}`])
  if (commit !== candidateSha || tree !== expectedTree) throw new Error('export_mismatch')
  return scratch
}
export interface DutyPrPushInput {
  operationId: string
  payloadDigest: string
  target: DutyPrTarget
  headRef: string
  candidateSha: string
  targetBaseTip: string
  /** Resolved locally from the daemon-owned immutable export. */
  scratchPath: string
  /** Resolved locally from the daemon profile. */
  journalRoot: string
}
export type DutyPrPushResult = { status: 'pushed'; observedSha: string } | { status: 'blocked'; reason: 'base_changed' | 'remote_conflict' | 'binding_invalid' } | { status: 'uncertain'; reason: 'operation_uncertain' | 'remote_unavailable' }

function processGroupAlive(pid: number): boolean {
  try { process.kill(-pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' }
}

/** Static gate script only: the executable and all arguments are constructed here. */
async function fencedMutation(input: Pick<DutyPrPushInput, 'journalRoot' | 'operationId' | 'payloadDigest'>, action: 'push_candidate' | 'ensure_pr', scratch: string, args: string[]): Promise<{ stdout: string; quiescent: boolean }> {
  if (process.platform === 'win32') throw new Error('unsupported_executor')
  const script = action === 'push_candidate' ? 'IFS= read -r gate && exec git "$@"' : 'IFS= read -r gate && exec gh "$@"'
  const child = spawn('/bin/sh', ['-c', script, 'duty-pr-mutation', ...args], {
    cwd: scratch, env: gitEnvironment(), detached: true, stdio: ['pipe', 'pipe', 'ignore'],
  })
  let output = ''
  const result = new Promise<{ code: number | null; timedOut: boolean }>((resolve) => {
    let settled = false
    const finish = (code: number | null, timedOut: boolean) => { if (!settled) { settled = true; clearTimeout(timer); resolve({ code, timedOut }) } }
    const timer = setTimeout(() => {
      if (child.pid) { try { process.kill(-child.pid, 'SIGTERM') } catch { /* unknown remains fenced */ } }
      finish(null, true)
    }, 30_000)
    timer.unref?.()
    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return
      output += chunk.toString('utf8')
      if (Buffer.byteLength(output) > 1024 * 1024) {
        if (child.pid) { try { process.kill(-child.pid, 'SIGTERM') } catch { /* unknown remains fenced */ } }
        finish(null, true)
      }
    })
    child.once('error', () => finish(null, false))
    child.once('close', code => finish(code, false))
  })
  child.stdin.on('error', () => {})
  try {
    if (!child.pid) throw new Error('executor_unavailable')
    await recordDutyPrExecutorPid(input.journalRoot, input.operationId, action, input.payloadDigest, child.pid)
    child.stdin.end('run\n')
  } catch (error) {
    child.stdin.destroy()
    throw error
  }
  const outcome = await result
  if (outcome.timedOut || outcome.code !== 0) throw new Error('push_outcome_unknown')
  return { stdout: output, quiescent: await dutyPrExecutorQuiescent(input.journalRoot, input.operationId, action, processGroupAlive) }
}

/** A claim is durable before the only external mutation; timeouts are never retried here. */
export async function pushDutyPrCandidate(input: DutyPrPushInput): Promise<DutyPrPushResult> {
  const { target, headRef, candidateSha, targetBaseTip } = input
  if (!validTarget(target) || !HEAD.test(headRef) || !SHA.test(candidateSha) || !SHA.test(targetBaseTip) || !isAbsolute(input.scratchPath) || !isAbsolute(input.journalRoot)) return { status: 'blocked', reason: 'binding_invalid' }
  let scratch: string
  try {
    scratch = await realpath(input.scratchPath)
    if (await gitText(scratch, ['rev-parse', '--verify', `${candidateSha}^{commit}`]) !== candidateSha) return { status: 'blocked', reason: 'binding_invalid' }
    if (!await inspectRepositoryId(target)) return { status: 'blocked', reason: 'remote_conflict' }
    if (await remoteHead(scratch, target, `refs/heads/${target.baseRef}`) !== targetBaseTip) return { status: 'blocked', reason: 'base_changed' }
    const existing = await remoteHead(scratch, target, `refs/heads/${headRef}`)
    if (existing !== null) return existing === candidateSha ? { status: 'uncertain', reason: 'operation_uncertain' } : { status: 'blocked', reason: 'remote_conflict' }
  } catch { return { status: 'uncertain', reason: 'remote_unavailable' } }
  try {
    if (await claimDutyPrOperation(input.journalRoot, input.operationId, 'push_candidate', input.payloadDigest) !== 'claimed') return { status: 'uncertain', reason: 'operation_uncertain' }
    const args = buildDutyPrCreateOnlyPushArgs(target.remoteUrl, headRef, candidateSha)
    const { stdout, quiescent } = await fencedMutation(input, 'push_candidate', scratch, ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', ...args])
    if (classifyDutyPrPushOutput(stdout, candidateSha, headRef) !== 'created') return { status: 'uncertain', reason: 'operation_uncertain' }
    if (await remoteHead(scratch, target, `refs/heads/${headRef}`) !== candidateSha) return { status: 'uncertain', reason: 'operation_uncertain' }
    await recordDutyPrObservation(input.journalRoot, input.operationId, 'push_candidate', input.payloadDigest, 'observed_success')
    return quiescent ? { status: 'pushed', observedSha: candidateSha } : { status: 'uncertain', reason: 'operation_uncertain' }
  } catch { return { status: 'uncertain', reason: 'operation_uncertain' } }
}

/** A matching ref alone is insufficient: a same-SHA no-op is not our creation. */
export async function reconcileDutyPrPush(input: DutyPrPushInput): Promise<DutyPrPushResult> {
  if (!validTarget(input.target) || !HEAD.test(input.headRef) || !SHA.test(input.candidateSha) || !SHA.test(input.targetBaseTip) || !DIGEST.test(input.payloadDigest) || !isAbsolute(input.scratchPath) || !isAbsolute(input.journalRoot)) return { status: 'blocked', reason: 'binding_invalid' }
  try {
    const journal = await readDutyPrOperation(input.journalRoot, input.operationId, 'push_candidate')
    if (!journal || journal.payloadDigest !== input.payloadDigest) return { status: 'blocked', reason: 'remote_conflict' }
    const scratch = await realpath(input.scratchPath)
    if (!await inspectRepositoryId(input.target)) return { status: 'blocked', reason: 'remote_conflict' }
    if (await remoteHead(scratch, input.target, `refs/heads/${input.target.baseRef}`) !== input.targetBaseTip) return { status: 'blocked', reason: 'base_changed' }
    const remote = await remoteHead(scratch, input.target, `refs/heads/${input.headRef}`)
    if (remote !== null && remote !== input.candidateSha) return { status: 'blocked', reason: 'remote_conflict' }
    if (remote !== input.candidateSha || journal.state !== 'observed_success' || !await dutyPrExecutorQuiescent(input.journalRoot, input.operationId, 'push_candidate', processGroupAlive)) return { status: 'uncertain', reason: 'operation_uncertain' }
    return { status: 'pushed', observedSha: input.candidateSha }
  } catch { return { status: 'uncertain', reason: 'remote_unavailable' } }
}

export interface DutyPrEvidenceSummary { scope: string; before: string; after: string; smoke: string; reviews: string; attestation: string }
export interface DutyPrEnsureInput extends DutyPrPushInput {
  scheduleId: string
  runId: string
  baseSha: string
  diffDigest: string
  evidenceDigest: string
  evidence: DutyPrEvidenceSummary
}
export type DutyPrEnsureResult = { status: 'opened'; prUrl: string } | { status: 'blocked'; reason: 'binding_invalid' | 'base_changed' | 'remote_conflict' } | { status: 'uncertain'; reason: 'operation_uncertain' | 'remote_unavailable' }
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const DIGEST = /^[a-f0-9]{64}$/
function safeSummary(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Buffer.byteLength(value) <= 24576 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)
}
function escapedSummary(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/@/g, '@\u200b').replace(/[\\`*_{}\[\]()<>#!|]/g, '\\$&').split('\n').map(line => `> ${line}`).join('\n')
}
export function buildDutyPrTitle(subject: string): string {
  const title = subject.normalize('NFKC').replace(/[^A-Za-z0-9 :.,_()\/-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 87).trim()
  return `Jerico duty: ${title || 'fix'}`
}
export function buildDutyPrBody(input: Pick<DutyPrEnsureInput, 'runId' | 'candidateSha' | 'baseSha' | 'diffDigest' | 'evidenceDigest' | 'evidence'>): string {
  if (!UUID.test(input.runId) || !SHA.test(input.candidateSha) || !SHA.test(input.baseSha) || !DIGEST.test(input.diffDigest) || !DIGEST.test(input.evidenceDigest) || !input.evidence || !['scope', 'before', 'after', 'smoke', 'reviews', 'attestation'].every(key => safeSummary(input.evidence[key as keyof DutyPrEvidenceSummary]))) throw new Error('invalid_pr_body')
  const sections: Array<[string, string]> = [['Scope', input.evidence.scope], ['Baseline failure', input.evidence.before], ['Candidate success', input.evidence.after], ['Isolated live smoke', input.evidence.smoke], ['Independent reviews', input.evidence.reviews], ['Orchestrator attestation', input.evidence.attestation]]
  const body = [`Jerico-Run: ${input.runId}`, `Base: ${input.baseSha}`, `Candidate: ${input.candidateSha}`, `Diff-SHA256: ${input.diffDigest}`, `Evidence-SHA256: ${input.evidenceDigest}`, ...sections.map(([name, text]) => `\n## ${name}\n${escapedSummary(text)}`)].join('\n')
  if (Buffer.byteLength(body) > 64000) throw new Error('pr_body_too_large')
  return body
}
interface ObservedPr { number: number; html_url: string; body: string; head: { ref: string; sha: string; repo: { id: number } }; base: { ref: string; sha: string; repo: { id: number } } }
async function inspectPullRequests(target: DutyPrTarget, headRef: string): Promise<ObservedPr[]> {
  const owner = target.repositoryName.split('/')[0]!
  const endpoint = `repos/${target.repositoryName}/pulls?state=all&head=${encodeURIComponent(`${owner}:${headRef}`)}&per_page=100`
  const { stdout } = await execFileAsync('gh', ['api', '--hostname', 'github.com', '--paginate', '--slurp', endpoint], { env: gitEnvironment(), encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, timeout: 30_000 })
  const pages: unknown = JSON.parse(stdout)
  if (!Array.isArray(pages) || pages.length > 10 || pages.some(page => !Array.isArray(page))) throw new Error('invalid_pr_observation')
  const rows = pages.flat() as unknown[]
  if (rows.length > 1000) throw new Error('invalid_pr_observation')
  return rows as ObservedPr[]
}
function exactObservedPr(rows: ObservedPr[], input: DutyPrEnsureInput): { kind: 'none' } | { kind: 'exact'; url: string } | { kind: 'conflict' } {
  if (rows.length === 0) return { kind: 'none' }
  if (rows.length !== 1) return { kind: 'conflict' }
  const row = rows[0]
  const marker = `Jerico-Run: ${input.runId}`
  const prefix = `https://github.com/${input.target.repositoryName}/pull/`
  if (!row || !Number.isSafeInteger(row.number) || row.number < 1 || row.html_url !== `${prefix}${row.number}` || typeof row.body !== 'string' || row.body.split(/\r?\n/).filter(line => line === marker).length !== 1 || !row.head || !row.base || row.head.ref !== input.headRef || row.head.sha !== input.candidateSha || row.base.ref !== input.target.baseRef || row.base.sha !== input.targetBaseTip || !row.head.repo || !row.base.repo || String(row.head.repo.id) !== input.target.repositoryId || String(row.base.repo.id) !== input.target.repositoryId) return { kind: 'conflict' }
  return { kind: 'exact', url: row.html_url }
}
/** The body is derived from verified server evidence; the only mutation is a fixed gh invocation. */
export async function ensureDutyPr(input: DutyPrEnsureInput): Promise<DutyPrEnsureResult> {
  if (!validTarget(input.target) || !UUID.test(input.scheduleId) || !UUID.test(input.runId) || input.headRef !== `jerico/duty/${input.scheduleId}/${input.runId}` || !SHA.test(input.candidateSha) || !SHA.test(input.baseSha) || !SHA.test(input.targetBaseTip) || input.baseSha !== input.targetBaseTip || !DIGEST.test(input.diffDigest) || !DIGEST.test(input.evidenceDigest) || !isAbsolute(input.scratchPath) || !isAbsolute(input.journalRoot)) return { status: 'blocked', reason: 'binding_invalid' }
  let body: string, scratch: string
  try {
    body = buildDutyPrBody(input)
    scratch = await realpath(input.scratchPath)
    if (!await inspectRepositoryId(input.target)) return { status: 'blocked', reason: 'remote_conflict' }
    if (await remoteHead(scratch, input.target, `refs/heads/${input.target.baseRef}`) !== input.targetBaseTip) return { status: 'blocked', reason: 'base_changed' }
    if (await remoteHead(scratch, input.target, `refs/heads/${input.headRef}`) !== input.candidateSha) return { status: 'blocked', reason: 'remote_conflict' }
    const prior = exactObservedPr(await inspectPullRequests(input.target, input.headRef), input)
    if (prior.kind === 'conflict') return { status: 'blocked', reason: 'remote_conflict' }
    if (prior.kind === 'exact') return { status: 'uncertain', reason: 'operation_uncertain' }
  } catch { return { status: 'uncertain', reason: 'remote_unavailable' } }
  try {
    const bodyDir = await mkdtemp(join(scratch, 'pr-body-'))
    const bodyPath = join(bodyDir, 'body.md')
    await writeFile(bodyPath, body, { flag: 'wx', mode: 0o600 })
    const subject = await gitText(scratch, ['show', '-s', '--format=%s', input.candidateSha]).catch(() => '')
    const title = buildDutyPrTitle(subject)
    if (await claimDutyPrOperation(input.journalRoot, input.operationId, 'ensure_pr', input.payloadDigest) !== 'claimed') return { status: 'uncertain', reason: 'operation_uncertain' }
    const { quiescent } = await fencedMutation(input, 'ensure_pr', scratch, ['pr', 'create', '--repo', input.target.repositoryName, '--base', input.target.baseRef, '--head', input.headRef, '--title', title, '--body-file', bodyPath])
    const observed = exactObservedPr(await inspectPullRequests(input.target, input.headRef), input)
    if (observed.kind !== 'exact' || await remoteHead(scratch, input.target, `refs/heads/${input.headRef}`) !== input.candidateSha) return { status: 'uncertain', reason: 'operation_uncertain' }
    await recordDutyPrObservation(input.journalRoot, input.operationId, 'ensure_pr', input.payloadDigest, 'observed_success')
    return quiescent ? { status: 'opened', prUrl: observed.url } : { status: 'uncertain', reason: 'operation_uncertain' }
  } catch { return { status: 'uncertain', reason: 'operation_uncertain' } }
}

/** One read-only observation. The server owns the bounded reconciliation schedule. */
export async function reconcileDutyPr(input: DutyPrEnsureInput): Promise<DutyPrEnsureResult> {
  if (!validTarget(input.target) || !UUID.test(input.scheduleId) || !UUID.test(input.runId) || input.headRef !== `jerico/duty/${input.scheduleId}/${input.runId}` || !SHA.test(input.candidateSha) || !SHA.test(input.baseSha) || input.baseSha !== input.targetBaseTip || !DIGEST.test(input.payloadDigest) || !isAbsolute(input.scratchPath) || !isAbsolute(input.journalRoot)) return { status: 'blocked', reason: 'binding_invalid' }
  try {
    const journal = await readDutyPrOperation(input.journalRoot, input.operationId, 'ensure_pr')
    if (!journal || journal.payloadDigest !== input.payloadDigest || journal.state === 'observed_failure') return { status: 'blocked', reason: 'remote_conflict' }
    const scratch = await realpath(input.scratchPath)
    if (!await inspectRepositoryId(input.target)) return { status: 'blocked', reason: 'remote_conflict' }
    if (await remoteHead(scratch, input.target, `refs/heads/${input.target.baseRef}`) !== input.targetBaseTip) return { status: 'blocked', reason: 'base_changed' }
    if (await remoteHead(scratch, input.target, `refs/heads/${input.headRef}`) !== input.candidateSha) return { status: 'blocked', reason: 'remote_conflict' }
    const observed = exactObservedPr(await inspectPullRequests(input.target, input.headRef), input)
    if (observed.kind === 'conflict') return { status: 'blocked', reason: 'remote_conflict' }
    if (observed.kind === 'none' || !await dutyPrExecutorQuiescent(input.journalRoot, input.operationId, 'ensure_pr', processGroupAlive)) return { status: 'uncertain', reason: 'operation_uncertain' }
    if (journal.state === 'started') await recordDutyPrObservation(input.journalRoot, input.operationId, 'ensure_pr', input.payloadDigest, 'observed_success')
    return { status: 'opened', prUrl: observed.url }
  } catch { return { status: 'uncertain', reason: 'remote_unavailable' } }
}

/** The checked-in smoke recipe the runner reads from the BASE commit. */
export const DUTY_SMOKE_RECIPE_PATH = '.jerico/smoke/recipe.json'
export interface DutyPrRecipeInspection { baseSha: string; recipeDigest: string; stageDigest?: string; runnerDigest?: string }
/** The digest of the recipe blob at `baseSha`, read from the registered project's
 * object store (the same bytes the smoke runner hashes). Null when the base
 * commit has no recipe; a missing commit or any other failure throws. */
export async function inspectDutyPrRecipe(projectPath: string, baseSha: string, requireRunner = false, requireLiveStage = false): Promise<DutyPrRecipeInspection | null> {
  if (!isAbsolute(projectPath) || !SHA.test(baseSha)) throw new Error('invalid_recipe_request')
  const root = await realpath(projectPath)
  if (await realpath(await gitText(root, ['rev-parse', '--show-toplevel'])) !== root) throw new Error('project_mismatch')
  await git(root, ['cat-file', '-e', `${baseSha}^{commit}`])
  // Only regular checked-in files count; a working-tree file or symlink cannot satisfy the base recipe.
  if (requireRunner || requireLiveStage) {
    const runner = await gitText(root, ['ls-tree', baseSha, '--', '.jerico/smoke/run.mjs'])
    if (!/^100(?:644|755) blob [a-f0-9]{40}\t\.jerico\/smoke\/run\.mjs$/.test(runner)) return null
  }
  let blob: Buffer
  try { blob = await git(root, ['show', `${baseSha}:${DUTY_SMOKE_RECIPE_PATH}`]) } catch { return null }
  if (blob.length === 0 || blob.length > 65536) return null
  const digest = sha256Hex(blob)
  if (!requireLiveStage) return { baseSha, recipeDigest: digest }
  let recipeText: string
  try { recipeText = new TextDecoder('utf-8', { fatal: true }).decode(blob) } catch { return null }
  const parsed = parseRecipeV2(recipeText)
  if (!parsed.ok) return null
  let runner: Buffer
  try { runner = await git(root, ['show', `${baseSha}:.jerico/smoke/run.mjs`]) } catch { return null }
  if (!runner.length || runner.length > 10 * 1024 * 1024) return null
  for (const check of parsed.recipe.live.checks) {
    let bytes: Buffer
    try { bytes = await git(root, ['cat-file', 'blob', check.blob]) } catch { return null }
    if (bytes.length > 1024 * 1024 || sha256Hex(bytes) !== check.sha256) return null
  }
  return { baseSha, recipeDigest: digest, stageDigest: stageDigest(parsed.recipe.live), runnerDigest: sha256Hex(runner) }
}
