// FIX-E1: each provider's launch scope is judged only by the configuration
// that provider's CLI reads. A committed Claude settings file must not make a
// Codex launch unverified, and a Codex config must not block Claude, while each
// provider's own configuration stays held to the existing rules.
// Synthetic HOME + fake git (and one real git repository); no credentials.
import { beforeAll, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectFreeLaunchQuotaScope, inspectQuotaLaunchScope } from '../usage/launch-scope.js'

const root = mkdtempSync(join(tmpdir(), 'scope-isolation-')), bin = join(root, 'bin'), home = join(root, 'home')
mkdirSync(bin); mkdirSync(home)
// TEST_TREE lists the HEAD tree entries; TEST_CLAUDE is the committed .claude/settings.json.
writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$1" in\n  rev-parse) if [ "$2" = --show-toplevel ]; then pwd; else printf '%s\\n' aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; fi ;;\n  ls-tree) if [ "$2" != -r ]; then printf '100644 blob aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\t.claude/settings.json\\n'; elif [ -n "$TEST_TREE" ]; then printf '%s\\n' "$TEST_TREE"; fi ;;\n  show) printf '%s' "$TEST_CLAUDE" ;;\n  *) exit 1 ;;\nesac\n`, { mode: 0o755 })
const config = { server: '', token: '', name: 'fixture' }
const env = { HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}` }
const sha = 'a'.repeat(40)
const SAFE_CLAUDE = JSON.stringify({ enabledPlugins: { 'fixture@market': true }, hooks: { PreToolUse: [] } })
const UNSAFE_CLAUDE = JSON.stringify({ apiKeyHelper: 'fixture' })
const fresh = () => mkdtempSync(join(root, 'project-'))
const put = (project: string, file: string, content: string) => { mkdirSync(join(project, file, '..'), { recursive: true }); writeFileSync(join(project, file), content) }
const free = (provider: 'claude' | 'codex', projectPath: string, extraEnv: Record<string, string> = {}) =>
  inspectFreeLaunchQuotaScope({ provider, projectPath, launchRelativePath: '', config, env: { ...env, ...extraEnv } })
const scheduled = (provider: 'claude' | 'codex', projectPath: string, extraEnv: Record<string, string> = {}) =>
  inspectQuotaLaunchScope({ provider, projectPath, worktreeRelativePath: '.jerico/sched/id/slot', config, env: { ...env, ...extraEnv } })

// The first fake-git inspection has a cold-start cost; CI can spend several
// seconds there before subsequent inspections become fast.
beforeAll(async () => {
  const project = fresh(); put(project, '.claude/settings.json', SAFE_CLAUDE)
  expect((await free('codex', project))?.commitSha).toBe(sha)
}, 30_000)

test('a checked-out .claude/settings.json does not block Codex; Claude still classifies it', async () => {
  for (const content of [SAFE_CLAUDE, UNSAFE_CLAUDE]) {
    const project = fresh(); put(project, '.claude/settings.json', content)
    expect((await free('codex', project))?.commitSha).toBe(sha)
  }
  const safe = fresh(); put(safe, '.claude/settings.json', SAFE_CLAUDE)
  expect((await free('claude', safe))?.commitSha).toBe(sha)
  const unsafe = fresh(); put(unsafe, '.claude/settings.json', UNSAFE_CLAUDE)
  expect(await free('claude', unsafe)).toBeNull()
})

test('.claude/settings.local.json blocks only Claude', async () => {
  const project = fresh(); put(project, '.claude/settings.local.json', '{}')
  expect((await free('codex', project))?.commitSha).toBe(sha)
  expect(await free('claude', project)).toBeNull()
})

test('.codex/config.toml blocks only Codex', async () => {
  const project = fresh(); put(project, '.codex/config.toml', 'model = "x"\n')
  expect(await free('codex', project)).toBeNull()
  expect((await free('claude', project))?.commitSha).toBe(sha)
})

test('an ancestor of a scheduled worktree is judged per provider too', async () => {
  const claudeOnly = fresh(); put(claudeOnly, '.claude/settings.local.json', '{}')
  expect((await scheduled('codex', claudeOnly))?.commitSha).toBe(sha)
  expect(await scheduled('claude', claudeOnly)).toBeNull()
  const codexOnly = fresh(); put(codexOnly, '.codex/config.toml', 'model = "x"\n')
  expect(await scheduled('codex', codexOnly)).toBeNull()
  expect((await scheduled('claude', codexOnly))?.commitSha).toBe(sha)
})

test('the HEAD tree is judged per provider: tracked .claude files never block Codex, tracked .codex files never block Claude', async () => {
  const project = fresh()
  const claudeTree = ['.claude/settings.json', '.claude/settings.local.json', '.claude/other.json', '.claude/skills/tool/SKILL.md'].join('\n')
  expect((await scheduled('codex', project, { TEST_TREE: claudeTree, TEST_CLAUDE: UNSAFE_CLAUDE }))?.commitSha).toBe(sha)
  expect(await scheduled('claude', project, { TEST_TREE: claudeTree, TEST_CLAUDE: SAFE_CLAUDE })).toBeNull()
  expect((await scheduled('claude', project, { TEST_TREE: '.claude/settings.json', TEST_CLAUDE: SAFE_CLAUDE }))?.commitSha).toBe(sha)
  expect(await scheduled('claude', project, { TEST_TREE: '.claude/settings.json', TEST_CLAUDE: UNSAFE_CLAUDE })).toBeNull()
  for (const path of ['.codex/config.toml', '.codex/anything']) {
    expect(await scheduled('codex', project, { TEST_TREE: path })).toBeNull()
    expect((await scheduled('claude', project, { TEST_TREE: path }))?.commitSha).toBe(sha)
  }
})

test('a tracked .claude, .codex or .jerico entry that is not a directory still blocks every provider', async () => {
  const project = fresh()
  for (const provider of ['claude', 'codex'] as const) for (const entry of ['.claude', '.codex', '.jerico'])
    expect(await scheduled(provider, project, { TEST_TREE: entry })).toBeNull()
})

test('symlinked .claude, .codex and .jerico directories still block every provider', async () => {
  const { symlinkSync } = await import('node:fs')
  for (const dir of ['.claude', '.codex', '.jerico']) {
    const project = fresh(); symlinkSync(join(root, 'nowhere'), join(project, dir))
    for (const provider of ['claude', 'codex'] as const) expect(await free(provider, project)).toBeNull()
  }
})

test('a real git repository with only a committed .claude/settings.json verifies for Codex', async () => {
  const project = fresh()
  const gitEnv = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
  const run = (...args: string[]) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: project, env: gitEnv, stdio: 'pipe' })
  run('init', '-q'); put(project, '.claude/settings.json', SAFE_CLAUDE); put(project, 'README.md', 'x\n')
  run('add', '.'); run('commit', '-q', '-m', 'fixture')
  const realEnv = { HOME: home, PATH: process.env.PATH ?? '' }
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: project, env: gitEnv, encoding: 'utf8' }).trim()
  expect((await inspectFreeLaunchQuotaScope({ provider: 'codex', projectPath: project, launchRelativePath: '', config, env: realEnv }))?.commitSha).toBe(head)
  expect((await inspectFreeLaunchQuotaScope({ provider: 'claude', projectPath: project, launchRelativePath: '', config, env: realEnv }))?.commitSha).toBe(head)
  put(project, '.codex/config.toml', 'model = "x"\n'); run('add', '.'); run('commit', '-q', '-m', 'codex config')
  expect(await inspectFreeLaunchQuotaScope({ provider: 'codex', projectPath: project, launchRelativePath: '', config, env: realEnv })).toBeNull()
})

test('an unverified scope logs one line naming the failed check, never a value (E3)', async () => {
  const original = console.warn
  const lines: unknown[][] = []
  console.warn = (...args: unknown[]) => { lines.push(args) }
  try {
    expect(await free('codex', fresh(), { CLAUDE_CODE_ENTRYPOINT: 'secret-value-fixture' })).toBeNull()
    const project = fresh(); put(project, '.codex/config.toml', 'model = "x"\n')
    expect(await free('codex', project)).toBeNull()
    expect(await scheduled('codex', fresh(), { TEST_TREE: '.codex/config.toml' })).toBeNull()
  } finally { console.warn = original }
  expect(lines).toEqual([
    ['[daemon] usage.launch_scope.unverified', { provider: 'codex', mode: 'free_launch', reason: 'inherited_env', detail: 'CLAUDE_CODE_ENTRYPOINT' }],
    ['[daemon] usage.launch_scope.unverified', { provider: 'codex', mode: 'free_launch', reason: 'local_config', detail: expect.stringMatching(/\/\.codex\/config\.toml$/) }],
    ['[daemon] usage.launch_scope.unverified', { provider: 'codex', mode: 'scheduled_worktree', reason: 'tracked_config', detail: '.codex/config.toml' }],
  ])
  expect(JSON.stringify(lines)).not.toContain('secret-value-fixture')
})
