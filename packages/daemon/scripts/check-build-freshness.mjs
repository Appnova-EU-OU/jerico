#!/usr/bin/env node
/**
 * Release gate: every file pkg embeds must have been written by this job's build.
 *
 * packages/daemon/dist/*.js are committed, so "the file exists" proves nothing: a checkout always
 * has one, however old. CI stamps JERICO_BUILD_START_MS just before the build, and an output older
 * than that stamp was not produced by it.
 */
import { statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { piGovernedEntries } from './pi-governed-assets.mjs'

const REQUIRED = ['index.js', 'bridge-mcp.cjs', 'opencode-worker.js', 'duty-channel.cjs', 'duty-rewake-waiter.cjs', 'store-lock.cjs', ...piGovernedEntries.map(({ name }) => name)]
/** The stamp comes from whole-second `date +%s`; only its rounding needs room. */
const CLOCK_SLACK_MS = 2000

/** The problems with `dir`'s outputs relative to `startedAtMs`; empty when the build is fresh. */
export function findBuildProblems(dir, startedAtMs, required = REQUIRED) {
  if (!Number.isFinite(startedAtMs) || startedAtMs <= 0) return ['JERICO_BUILD_START_MS is not set: nothing to compare outputs against']
  const problems = []
  for (const name of required) {
    let stat
    try { stat = statSync(path.join(dir, name)) } catch {
      problems.push(`${name}: missing`)
      continue
    }
    if (stat.size === 0) problems.push(`${name}: empty`)
    else if (stat.mtimeMs < startedAtMs - CLOCK_SLACK_MS) problems.push(`${name}: older than this build (${new Date(stat.mtimeMs).toISOString()})`)
  }
  return problems
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist')
  const problems = findBuildProblems(dist, Number(process.env.JERICO_BUILD_START_MS))
  if (problems.length > 0) {
    for (const problem of problems) console.error(`::error::[build-freshness] ${problem}`)
    process.exit(1)
  }
  console.log(`[build-freshness] ${REQUIRED.join(', ')} built in this job`)
}
