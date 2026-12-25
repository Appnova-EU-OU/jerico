import { describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDutyPrBody, ensureDutyPr, reconcileDutyPr } from '../git/duty-pr-publisher'

const scheduleId = '6e60c8c2-80ef-4f5b-b841-66c8a2ae3ab5'
const runId = '54dfd1c3-5751-4f41-bcf6-fdbbe1acb5f2'
const operationId = '4cd3b057-7f9e-4fb5-a8f0-171c2a30b2ee'
const baseSha = 'b'.repeat(40), candidateSha = 'a'.repeat(40), digest = 'c'.repeat(64)
const headRef = `jerico/duty/${scheduleId}/${runId}`
const evidence = { scope: '@team scope', before: 'failed', after: 'passed', smoke: 'isolated pass', reviews: 'independent clean', attestation: 'inspected' }
describe('fixed PR creation and reconciliation', () => {
 test('renders the bounded maximum reviewer identities without losing their digests', () => {
  const reviewer = '_'.repeat(256), work = 'w'.repeat(256), seat = 's'.repeat(256), proof = `docs/${'x'.repeat(59)}… (reference prefix) (SHA-256 ${digest})`
  const reviews = Array.from({ length: 16 }, () => `${reviewer}; work ${work}; seat ${seat}; clean; ${proof}`).join('\n')
  const body = buildDutyPrBody({ runId, candidateSha, baseSha, diffDigest: digest, evidenceDigest: digest, evidence: { ...evidence, reviews } })
  expect(body.split(`SHA-256 ${digest}`).length - 1).toBe(16)
  expect(Buffer.byteLength(body)).toBeLessThanOrEqual(64000)
 })
 test('uses a fake provider and retains success-after-lost-response for observation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'duty-pr-fake-provider-')), bin = join(root, 'bin'), scratch = join(root, 'scratch'), journal = join(root, 'journal')
  mkdirSync(bin); mkdirSync(scratch)
  const gitPath = join(bin, 'git'), ghPath = join(bin, 'gh')
  writeFileSync(gitPath, `#!/bin/sh\ncase "$*" in *" show "*) if [ "$PR_FAKE_SHOW_FAIL" = 1 ]; then exit 1; fi;; esac\nfor last do :; done\ncase "$last" in "$PR_FAKE_HEAD") printf 'fix: fake candidate\\n';; refs/heads/main) printf '%s\\t%s\\n' "$PR_FAKE_BASE" "$last";; refs/heads/jerico/duty/*) printf '%s\\t%s\\n' "$PR_FAKE_HEAD" "$last";; *) exit 1;; esac\n`)
  writeFileSync(ghPath, `#!/bin/sh\ncase "$*" in *--jq*) printf '1\\n';; *--slurp*) if [ -f "$PR_FAKE_STATE" ]; then /bin/cat "$PR_FAKE_STATE"; else printf '[[]]\\n'; fi;; 'pr create '*) printf '%s\\n' "$@" > "$PR_FAKE_ARGS"; /bin/cp "$PR_FAKE_ROW" "$PR_FAKE_STATE"; if [ "$PR_FAKE_LOST" = 1 ]; then exit 1; fi; printf 'created\\n';; *) exit 1;; esac\n`)
  chmodSync(gitPath, 0o755); chmodSync(ghPath, 0o755)
  const rowPath = join(root, 'row.json'), state = join(root, 'state.json')
  const row = { number: 1, html_url: 'https://github.com/owner/repo/pull/1', body: `Jerico-Run: ${runId}`, head: { ref: headRef, sha: candidateSha, repo: { id: 1 } }, base: { ref: 'main', sha: baseSha, repo: { id: 1 } } }
  writeFileSync(rowPath, JSON.stringify([[row]]))
  const old = { ...process.env }
  Object.assign(process.env, { PATH: `${bin}:/usr/bin:/bin`, PR_FAKE_BASE: baseSha, PR_FAKE_HEAD: candidateSha, PR_FAKE_ROW: rowPath, PR_FAKE_STATE: state, PR_FAKE_LOST: '1', PR_FAKE_ARGS: join(root, 'args') })
  const input = { operationId, payloadDigest: digest, target: { repositoryId: '1', repositoryName: 'owner/repo', remoteUrl: 'https://github.com/owner/repo.git', baseRef: 'main' }, headRef, candidateSha, targetBaseTip: baseSha, scratchPath: scratch, journalRoot: journal, scheduleId, runId, baseSha, diffDigest: digest, evidenceDigest: digest, evidence }
  try {
   process.env.PR_FAKE_SHOW_FAIL = '1'
   process.env.PR_FAKE_LOST = '0'
   const fallback = { ...input, operationId: '9cd3b057-7f9e-4fb5-a8f0-171c2a30b2ee' }
   expect((await ensureDutyPr(fallback)).status).toBe('opened')
   expect(readFileSync(join(root, 'args'), 'utf8')).toContain('--title\nJerico duty: fix\n')
   process.env.PR_FAKE_SHOW_FAIL = '0'
   process.env.PR_FAKE_LOST = '1'
   process.env.PR_FAKE_STATE = join(root, 'state2.json')
   expect(buildDutyPrBody(input)).toContain('@\u200bteam')
   expect((await ensureDutyPr(input)).status).toBe('uncertain')
   expect(readFileSync(join(root, 'args'), 'utf8')).toContain('--title\nJerico duty: fix: fake candidate\n')
   expect(await reconcileDutyPr(input)).toEqual({ status: 'opened', prUrl: row.html_url })
   expect((await ensureDutyPr(input)).status).toBe('uncertain')
  } finally { process.env = old }
 })
})

test('PR title uses the candidate subject safely and within a bound', async () => {
  const publisher = await import('../git/duty-pr-publisher')
  expect((publisher as any).buildDutyPrTitle('fix: report actual event summary length')).toBe('Jerico duty: fix: report actual event summary length')
  expect((publisher as any).buildDutyPrTitle('x'.repeat(200)).length).toBe(100)
  expect((publisher as any).buildDutyPrTitle('hello\n@team\u001b[31m ' + 'x'.repeat(200))).toMatch(/^[A-Za-z0-9 :.,_()/-]{1,100}$/)
})
