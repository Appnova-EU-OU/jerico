import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { LiveCheck, LivePlan, RecipeParse } from '@jerico/shared/live-recipe'

const exec = promisify(execFile)
const sha = /^[a-f0-9]{40}$/, digest = /^[a-f0-9]{64}$/
export interface PlanBinding { baseSha: string; headSha: string; treeSha: string; diffDigest: string; recipeDigest: string; stageDigest: string; runnerDigest: string }
export interface RecipeFunctions { parseRecipeV2(text: string): RecipeParse; recipeDigest(text: string): string; stageDigest(live: LivePlan['recipe']['live']): string; sha256Hex(bytes: string | Uint8Array): string }
/** Copy the sealed export into private scratch; resolve every authoritative byte from BASE. */
export async function prepareSmokePlan(exportPath: string, scratchRoot: string, binding: PlanBinding, recipe: RecipeFunctions): Promise<{ plan: LivePlan; baseWorktree: string; headWorktree: string; readBlob: (check: LiveCheck) => Promise<Uint8Array>; cleanup: () => Promise<void> }> {
  if (!isAbsolute(exportPath) || !isAbsolute(scratchRoot) || ![binding.baseSha,binding.headSha,binding.treeSha].every(x => sha.test(x)) || ![binding.diffDigest,binding.recipeDigest,binding.stageDigest,binding.runnerDigest].every(x => digest.test(x)) || binding.baseSha === binding.headSha) throw new Error('invalid_plan_binding')
  const source = await realpath(exportPath), scratchParent = await realpath(scratchRoot)
  const scratch = await mkdtemp(join(scratchParent, 'smoke-'))
  const repo = join(scratch, 'objects.git'), baseWorktree = join(scratch, 'base'), headWorktree = join(scratch, 'head')
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
  const git = async (args: string[], maxBuffer = 16 * 1024 * 1024): Promise<Buffer> => (await exec('git', ['-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null',...args], { cwd: scratch, env, encoding: 'buffer', maxBuffer, timeout: 30_000 })).stdout
  const gitRepo = (args: string[], max?: number) => git([`--git-dir=${repo}`, ...args], max)
  const cleanup = async () => { await rm(scratch, { recursive: true, force: true }) }
  try {
    await mkdir(repo, { mode: 0o700 })
    await git(['init','--bare',repo])
    await gitRepo(['-c','protocol.file.allow=always','fetch','--no-tags','--no-write-fetch-head','--',source,binding.headSha])
    if ((await gitRepo(['rev-parse','--verify',`${binding.headSha}^{tree}`])).toString('utf8').trim() !== binding.treeSha) throw new Error('tree_mismatch')
    await gitRepo(['merge-base','--is-ancestor',binding.baseSha,binding.headSha])
    const diff = await gitRepo(['diff','--no-ext-diff','--no-renames','--binary','--full-index',binding.baseSha,binding.headSha,'--'])
    if (recipe.sha256Hex(diff) !== binding.diffDigest) throw new Error('diff_mismatch')
    for (const path of ['.jerico/smoke/recipe.json','.jerico/smoke/run.mjs']) {
      const row = (await gitRepo(['ls-tree',binding.baseSha,'--',path])).toString('utf8').trim()
      if (!new RegExp(`^100(?:644|755) blob [a-f0-9]{40}\\t${path.replaceAll('.', '\\.')}$$`).test(row)) throw new Error('base_asset_missing')
    }
    const bytes = await gitRepo(['show',`${binding.baseSha}:.jerico/smoke/recipe.json`],65537)
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (!text || bytes.length > 65536 || recipe.sha256Hex(bytes) !== binding.recipeDigest) throw new Error('recipe_mismatch')
    const parsed = recipe.parseRecipeV2(text)
    if (!parsed.ok || recipe.stageDigest(parsed.recipe.live) !== binding.stageDigest) throw new Error('stage_mismatch')
    const runner = await gitRepo(['show',`${binding.baseSha}:.jerico/smoke/run.mjs`],10 * 1024 * 1024 + 1)
    if (!runner.length || runner.length > 10 * 1024 * 1024 || recipe.sha256Hex(runner) !== binding.runnerDigest) throw new Error('runner_mismatch')
    const readBlob = async (check: LiveCheck): Promise<Uint8Array> => {
      if (!parsed.recipe.live.checks.some(item => item.name === check.name && item.blob === check.blob && item.sha256 === check.sha256)) throw new Error('check_mismatch')
      const blob = await gitRepo(['cat-file','blob',check.blob],1024 * 1024 + 1)
      if (blob.length > 1024 * 1024 || recipe.sha256Hex(blob) !== check.sha256) throw new Error('check_mismatch')
      return blob
    }
    for (const check of parsed.recipe.live.checks) await readBlob(check)
    await gitRepo(['worktree','add','--detach',baseWorktree,binding.baseSha])
    await gitRepo(['worktree','add','--detach',headWorktree,binding.headSha])
    return { plan: { recipe: parsed.recipe, recipeDigest: binding.recipeDigest, stageDigest: binding.stageDigest, runnerDigest: binding.runnerDigest, baseSha: binding.baseSha, headSha: binding.headSha }, baseWorktree, headWorktree, readBlob, cleanup }
  } catch (error) { await cleanup(); throw error }
}
