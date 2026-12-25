// Item 1 (PR #773 fix round 1): quota launch scope must verify on Windows,
// where O_NOFOLLOW/O_NONBLOCK are undefined and HOME is normally unset.
import { expect, test, describe, spyOn } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, openSync, closeSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { identityStat, inspectFreeLaunchQuotaScope, sameBigintFileIdentity, sameRepoRoot, repoRootRealpath } from '../usage/launch-scope.js'
import { recordIdentityStat } from './launch-scope.fixture.js'

const config = { server: '', token: '', name: 'fixture' }
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore' })

describe('win32 launch scope', () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'scope-win32-')))
  const home = join(base, 'home'); mkdirSync(home)
  const repo = () => {
    const dir = mkdtempSync(join(base, 'repo-'))
    git(dir, 'init', '-q'); writeFileSync(join(dir, 'a.txt'), 'x')
    git(dir, 'add', 'a.txt')
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init')
    return dir
  }
  const env = { USERPROFILE: home, PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' }
  const free = (provider: 'claude' | 'codex', projectPath: string) =>
    inspectFreeLaunchQuotaScope({ provider, projectPath, launchRelativePath: '', config, env })

  test('verifies with HOME unset and USERPROFILE set', async () => {
    const project = repo()
    expect((await free('claude', project))?.commitSha).toMatch(/^[0-9a-f]{40}$/)
    expect((await free('codex', project))?.commitSha).toMatch(/^[0-9a-f]{40}$/)
  })

  test('accepts a short slash-variant repo root but refuses its child', async () => {
    const project = repo()
    const short = execFileSync('cmd.exe', ['/d', '/c', 'for %I in ("%P%") do @echo %~sI'], {
      encoding: 'utf8', windowsVerbatimArguments: true, env: { ...process.env, P: project },
    }).trim()
    const variant = short.replace(/\\/g, '/')
    expect(win32.isAbsolute(short)).toBe(true)
    if (short.toLowerCase() !== project.toLowerCase()) {
      expect(short.toLowerCase()).not.toBe(project.toLowerCase())
    } else {
      // 8.3 names may be disabled; still prove the slash spelling differs.
      expect(variant).not.toBe(project)
    }
    expect(variant).not.toBe(short)
    expect(realpathSync.native(variant)).toBe(realpathSync.native(project))
    expect(await free('claude', variant)).not.toBeNull()
    const child = join(project, 'child'); mkdirSync(child)
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await free('claude', child)).toBeNull()
      expect(warn.mock.calls.some(call => (call[1] as { reason?: string }).reason === 'not_repo_root')).toBe(true)
    } finally { warn.mockRestore() }
  })

  test('verifies a present, safe home ~/.claude/settings.json and ~/.codex/config.toml', async () => {
    mkdirSync(join(home, '.claude'), { recursive: true }); writeFileSync(join(home, '.claude', 'settings.json'), '{"theme":"dark"}')
    mkdirSync(join(home, '.codex'), { recursive: true }); writeFileSync(join(home, '.codex', 'config.toml'), 'model = "x"\n')
    const project = repo()
    expect(await free('claude', project)).not.toBeNull()
    expect(await free('codex', project)).not.toBeNull()
  })

  // Review r4 F3: the post-read identity checks must go through the seam in readClaudeFile/readCodexConfig.
  test('readClaudeFile and readCodexConfig re-stat through identityStat with bigint ids', async () => {
    mkdirSync(join(home, '.claude'), { recursive: true }); writeFileSync(join(home, '.claude', 'settings.json'), '{"theme":"dark"}')
    mkdirSync(join(home, '.codex'), { recursive: true }); writeFileSync(join(home, '.codex', 'config.toml'), 'model = "x"\n')
    const project = repo()
    const lstat = spyOn(identityStat, 'lstat'), fstat = spyOn(identityStat, 'fstat')
    try {
      expect(await free('claude', project)).not.toBeNull()
      const claudeCalls = lstat.mock.calls.map((c) => String(c[0]))
      expect(claudeCalls.some((p) => p.endsWith(join('.claude', 'settings.json')))).toBe(true)
      expect(fstat.mock.calls.length).toBeGreaterThan(0)
      lstat.mockClear(); fstat.mockClear()
      expect(await free('codex', project)).not.toBeNull()
      const codexCalls = lstat.mock.calls.map((c) => String(c[0]))
      expect(codexCalls.some((p) => p.endsWith(join('.codex', 'config.toml')))).toBe(true)
      expect(codexCalls.filter((p) => p.endsWith('.codex')).length).toBeGreaterThanOrEqual(2)
      expect(fstat.mock.calls.length).toBeGreaterThan(0)
      for (const r of [...lstat.mock.results, ...fstat.mock.results]) expect(typeof (r.value as { ino: unknown }).ino).toBe('bigint')
    } finally { lstat.mockRestore(); fstat.mockRestore() }
  })

  test('a project .claude/settings.local.json is still unverified', async () => {
    const project = repo()
    mkdirSync(join(project, '.claude')); writeFileSync(join(project, '.claude', 'settings.local.json'), '{}')
    expect(await free('claude', project)).toBeNull()
  })

  test('an unsafe home settings file is still unverified', async () => {
    const unsafeHome = join(base, 'home2'); mkdirSync(join(unsafeHome, '.claude'), { recursive: true })
    writeFileSync(join(unsafeHome, '.claude', 'settings.json'), '{"apiKeyHelper":"x"}')
    const project = repo()
    expect(await inspectFreeLaunchQuotaScope({ provider: 'claude', projectPath: project, launchRelativePath: '', config, env: { ...env, USERPROFILE: unsafeHome } })).toBeNull()
  })

  // PR #773 round 2 A2: USERPROFILE decides the home on win32; a disagreeing HOME fails closed.
  const scoped = (provider: 'claude' | 'codex', e: NodeJS.ProcessEnv) => inspectFreeLaunchQuotaScope({ provider, projectPath: repo(), launchRelativePath: '', config, env: e })
  test('A2: a clean HOME cannot hide an unsafe USERPROFILE settings file', async () => {
    const unsafeHome = join(base, 'home-a2'); mkdirSync(join(unsafeHome, '.claude'), { recursive: true })
    writeFileSync(join(unsafeHome, '.claude', 'settings.json'), '{"apiKeyHelper":"x"}')
    expect(await scoped('claude', { ...env, HOME: home, USERPROFILE: unsafeHome })).toBeNull()
  })
  test('A2: an MSYS-style HOME that disagrees with USERPROFILE fails closed', async () => {
    expect(await scoped('claude', { ...env, HOME: '/c/Users/x', USERPROFILE: home })).toBeNull()
  })
  test('A2: HOME equal to USERPROFILE ignoring case verifies; USERPROFILE alone verifies', async () => {
    expect(await scoped('claude', { ...env, HOME: home.toUpperCase(), USERPROFILE: home })).not.toBeNull()
    expect(await scoped('claude', env)).not.toBeNull()
  })

  // Round 3 item 4: spelling of USERPROFILE/HOME must not let a clean entry hide an evil one.
  test('R3-4: differently-cased USERPROFILE/HOME spellings are compared, not skipped', async () => {
    const evil = join(base, 'home-r3-evil'); mkdirSync(join(evil, '.claude'), { recursive: true })
    writeFileSync(join(evil, '.claude', 'settings.json'), '{"apiKeyHelper":"x"}')
    const bare = { PATH: env.PATH, SystemRoot: env.SystemRoot }
    expect(await scoped('claude', { ...bare, userprofile: evil, HOME: home })).toBeNull()
    expect(await scoped('claude', { ...bare, USERPROFILE: home, home: evil })).toBeNull()
    expect(await scoped('claude', { ...bare, UserProfile: home, USERPROFILE: evil })).toBeNull()
    expect(await scoped('claude', { ...bare, userprofile: home })).not.toBeNull()
    expect(await scoped('claude', { ...bare, userprofile: home, USERPROFILE: home })).not.toBeNull()
  })
  test('A6: env names are matched case-insensitively on win32', async () => {
    expect(await scoped('claude', { ...env, anthropic_api_key: 'sk-x' })).toBeNull()
    expect(await scoped('codex', { ...env, openai_api_key: 'sk-x' })).toBeNull()
  })
})


describe('post-read identity stat options', () => {
  const record = recordIdentityStat
  test('win32 yields bigint ino from lstat and fstat', async () => {
    const [l, f] = await record('win32')
    expect(typeof l).toBe('bigint'); expect(typeof f).toBe('bigint')
  })
})

describe('repo root canonicalization', () => {
  test('selects native realpath on Windows and standard realpath elsewhere', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const native = spyOn(repoRootRealpath, 'native').mockImplementation(path => path === 'alias' ? 'root' : path)
    const standard = spyOn(repoRootRealpath, 'standard').mockImplementation(path => path)
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      expect(sameRepoRoot('alias', 'root')).toBe(true)
      expect(native.mock.calls).toEqual([['alias'], ['root']])
      expect(standard).not.toHaveBeenCalled()
      Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
      expect(sameRepoRoot('alias', 'root')).toBe(false)
      expect(standard.mock.calls).toEqual([['alias'], ['root']])
    } finally {
      Object.defineProperty(process, 'platform', platform)
      native.mockRestore(); standard.mockRestore()
    }
  })
})
