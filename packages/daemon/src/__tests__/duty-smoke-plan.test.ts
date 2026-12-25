import { expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { prepareSmokePlan } from '../git/duty-smoke-plan.js'
const hash = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex')
test('resolves the pinned base and candidate identities and refuses changed recipe digest', async () => {
 const root = mkdtempSync(join(tmpdir(),'smoke-plan-')), repo=join(root,'repo'), scratch=join(root,'scratch'); mkdirSync(repo); mkdirSync(scratch)
 const git = (...args:string[]) => execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim()
 try {
  git('init','-q','-b','main'); git('config','user.name','Fixture'); git('config','user.email','fixture@example.invalid')
  mkdirSync(join(repo,'.jerico','smoke'),{recursive:true}); writeFileSync(join(repo,'.jerico','smoke','recipe.json'),'recipe'); writeFileSync(join(repo,'.jerico','smoke','run.mjs'),'runner'); git('add','.'); git('commit','-qm','base')
  const baseSha=git('rev-parse','HEAD'); writeFileSync(join(repo,'fix'),'fix'); git('add','fix'); git('commit','-qm','head'); const headSha=git('rev-parse','HEAD'), treeSha=git('rev-parse','HEAD^{tree}')
  const recipe={version:2 as const, profile:'fixture', port:4200, steps:[{name:'test',run:'true'}],live:{services:[],ready:{kind:'tcp' as const,service:'app',timeoutMs:100},checks:[],timeouts:{startMs:100,readyMs:100,checksMs:100,teardownMs:100}}}
  const functions={parseRecipeV2:() => ({ok:true as const,recipe}), recipeDigest:hash,stageDigest:()=>'1'.repeat(64),sha256Hex:hash}
  const diff=execFileSync('git',['diff','--no-ext-diff','--no-renames','--binary','--full-index',baseSha,headSha,'--'],{cwd:repo})
  const binding={baseSha,headSha,treeSha,diffDigest:hash(diff),recipeDigest:hash('recipe'),runnerDigest:hash('runner'),stageDigest:'1'.repeat(64)}
  const prepared=await prepareSmokePlan(repo,scratch,binding,functions)
  expect(prepared.plan.headSha).toBe(headSha)
  expect(prepared.plan.baseSha).toBe(baseSha)
  await expect(prepareSmokePlan(repo,scratch,{...binding,diffDigest:'0'.repeat(64)},functions)).rejects.toThrow()
  await expect(prepareSmokePlan(repo,scratch,{...binding,recipeDigest:'0'.repeat(64)},functions)).rejects.toThrow()
 } finally { rmSync(root,{recursive:true,force:true}) }
})
