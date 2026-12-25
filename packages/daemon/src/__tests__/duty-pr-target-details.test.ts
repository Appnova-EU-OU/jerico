import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectDutyPrTarget } from '../git/duty-pr-publisher'

test('base mismatch exposes local branch and both commits', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'target-repo-')), bin = mkdtempSync(join(tmpdir(), 'target-bin-'))
  const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: repo, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(repo, 'f'), 'first'); git('add', 'f'); git('commit', '-qm', 'first')
  const local = git('rev-parse', 'HEAD'), remote = 'b'.repeat(40)
  git('remote', 'add', 'origin', 'https://github.com/owner/repo.git')
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho 123\n')
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" ls-remote "*) printf '${remote}\\trefs/heads/main\\n';; *) exec /usr/bin/git "$@";; esac\n`)
  chmodSync(join(bin, 'gh'), 0o755); chmodSync(join(bin, 'git'), 0o755)
  const previous = process.env.PATH
  process.env.PATH = `${bin}:${previous}`
  try {
    let failure: any
    try { await inspectDutyPrTarget(repo, 'owner/repo', 'main') } catch (error) { failure = error }
    expect(failure?.message).toBe('base_mismatch')
    expect(failure?.details).toEqual({ branch: 'main', observedSha: local, expectedSha: remote })
  } finally { process.env.PATH = previous }
}, 30000)
