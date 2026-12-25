import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import fs, { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import which from 'which'
import { PI_LIMITS } from '@jerico/shared'
import { runFileRequest, type PiFileScope } from '../pty/pi-governed-files.js'
import { gitArguments, runGitRequest } from '../pty/pi-governed-git.js'
import { limitResult } from '../pty/pi-governed-text.js'

const SECRET = 'LOGIN-SECRET-VALUE'
let root: string
let project: string
let scope: PiFileScope
let login: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'jerico-pi-files-')))
  project = join(root, 'project')
  mkdirSync(join(project, 'src/deep'), { recursive: true })
  mkdirSync(join(project, '.jerico'))
  login = join(root, 'auth.json')
  writeFileSync(login, SECRET)
  writeFileSync(join(project, '.jerico/auth.json'), SECRET)
  writeFileSync(join(project, 'src/a.ts'), 'one\ntwo needle\nthree\n')
  writeFileSync(join(project, 'src/deep/b.ts'), 'NEEDLE here\n')
  scope = { root: project, denied: [join(project, '.jerico')] }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const run = (op: 'read' | 'list' | 'search', args: Record<string, string | number | boolean>) =>
  runFileRequest(scope, { v: 1, seq: 1, t: 'file', id: 7, op, args })
const refused = async (op: 'read' | 'list' | 'search', args: Record<string, string | number | boolean>) => {
  const result = await run(op, args)
  expect([args, result.ok]).toEqual([args, false])
  expect(result.text).not.toContain(SECRET)
  expect(result.text).not.toContain(root)
  return result.text
}

test('reads lines, and a link inside the project', async () => {
  expect(await run('read', { path: 'src/a.ts' })).toEqual({ t: 'result', id: 7, ok: true, text: 'one\ntwo needle\nthree\n', truncated: false })
  expect(await run('read', { path: 'src/a.ts', offset: 2, limit: 1 })).toMatchObject({ text: 'two needle\n', truncated: true })
  expect(await run('read', { path: 'src/a.ts', offset: 3, limit: 1 })).toMatchObject({ text: 'three\n', truncated: false })
  expect(await refused('read', { path: 'src/a.ts', offset: 9 })).toContain('only')
  symlinkSync('src/a.ts', join(project, 'inside'))
  expect((await run('read', { path: 'inside' })).text).toContain('needle')
  writeFileSync(join(project, 'empty'), '')
  expect(await run('read', { path: 'empty' })).toMatchObject({ ok: true, text: '' })
})

test('refuses a way out: link, linked folder, "..", absolute path, home, login path', async () => {
  symlinkSync(login, join(project, 'link'))
  symlinkSync(root, join(project, 'folder'))
  symlinkSync('/', join(project, 'top'))
  for (const path of ['link', 'folder/auth.json', `top${login}`, '../auth.json', 'src/../../auth.json', 'src\\..\\..\\auth.json',
    login, join(project, 'src/a.ts'), '~/auth.json', '.jerico/auth.json', 'a\0b', '', 'missing']) await refused('read', { path })
  for (const path of ['folder', 'top', '..', '.jerico', root]) { await refused('list', { path }); await refused('search', { path, query: 'LOGIN' }) }
  // A sibling with the same beginning is outside too.
  mkdirSync(`${project}-other`)
  writeFileSync(join(`${project}-other`, 'x'), SECRET)
  symlinkSync(`${project}-other/x`, join(project, 'sibling'))
  await refused('read', { path: 'sibling' })
})

test('refuses devices, pipes, folders and binary files', async () => {
  symlinkSync('/dev/zero', join(project, 'zero'))
  await refused('read', { path: 'zero' })
  scope = { root: '/dev', denied: [] }
  expect(await refused('read', { path: 'null' })).toBe('not a regular file')
  scope = { root: project, denied: [] }
  execFileSync('/usr/bin/mkfifo', [join(project, 'pipe')])
  expect(await refused('read', { path: 'pipe' })).toBe('not a regular file')
  expect(await refused('read', { path: 'src' })).toBe('this is a folder')
  writeFileSync(join(project, 'bin'), Buffer.from([1, 0, 2]))
  expect(await refused('read', { path: 'bin' })).toBe('this is a binary file')
})

test('refuses a file that is swapped between the check and the open, and during the read', async () => {
  const target = join(project, 'src/a.ts')
  const realOpen = fs.openSync
  const open = spyOn(fs, 'openSync').mockImplementation(((path: string, ...rest: [number]) => {
    renameSync(target, `${target}.old`)
    writeFileSync(target, SECRET)
    return realOpen(path, ...rest)
  }) as typeof fs.openSync)
  // Found before the first byte is read.
  const bytes = spyOn(fs, 'readSync')
  try {
    expect(await refused('read', { path: 'src/a.ts' })).toContain('changed')
    expect(bytes).not.toHaveBeenCalled()
  } finally { open.mockRestore(); bytes.mockRestore() }
  renameSync(`${target}.old`, target)

  // The folder becomes a link to a folder with a file of the same name, and changes back.
  const outside = join(root, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'a.ts'), SECRET)
  const swap = spyOn(fs, 'openSync').mockImplementation(((path: string, ...rest: [number]) => {
    renameSync(join(project, 'src'), join(project, 'kept'))
    symlinkSync(outside, join(project, 'src'))
    const fd = realOpen(path, ...rest)
    rmSync(join(project, 'src'))
    renameSync(join(project, 'kept'), join(project, 'src'))
    return fd
  }) as typeof fs.openSync)
  try { expect(await refused('read', { path: 'src/a.ts' })).toContain('changed') } finally { swap.mockRestore() }

  const realRead = fs.readSync
  let first = true
  const read = spyOn(fs, 'readSync').mockImplementation(((...args: Parameters<typeof fs.readSync>) => {
    const size = realRead(...args)
    if (first) { first = false; rmSync(target); symlinkSync(login, target) }
    return size
  }) as typeof fs.readSync)
  try { expect(await refused('read', { path: 'src/a.ts' })).toContain('changed') } finally { read.mockRestore() }
})

test('bounds a large file and one long line, and never cuts a character', async () => {
  writeFileSync(join(project, 'lines'), 'x\n'.repeat(5000))
  const lines = await run('read', { path: 'lines' })
  expect(lines.truncated).toBe(true)
  expect(lines.text.split('\n').length - 1).toBe(PI_LIMITS.fileResultLines)
  writeFileSync(join(project, 'line'), 'a' + 'é'.repeat(2_000_000))
  const line = await run('read', { path: 'line' })
  expect(line.truncated).toBe(true)
  expect(Buffer.byteLength(line.text)).toBeLessThanOrEqual(PI_LIMITS.fileResultBytes)
  expect(line.text).not.toContain('�')
  // A sparse file of 3 GiB is answered without reading it to the end.
  const huge = fs.openSync(join(project, 'huge'), 'w')
  fs.writeSync(huge, 'start\n')
  fs.ftruncateSync(huge, 3 * 1024 ** 3)
  fs.closeSync(huge)
  expect((await run('read', { path: 'huge' })).ok).toBe(false)
  const controls = limitResult('\u001b'.repeat(200_000))
  expect(Buffer.byteLength(JSON.stringify(controls))).toBeLessThan(PI_LIMITS.frameBytes)
})

test('lists and searches without following links or entering a refused folder', async () => {
  symlinkSync(root, join(project, 'out'))
  mkdirSync(join(project, 'node_modules'))
  writeFileSync(join(project, 'node_modules/x.ts'), 'needle')
  writeFileSync(join(project, 'line\nbreak'), 'x')
  const listed = (await run('list', { recursive: true })).text.split('\n')
  expect(listed).toEqual(['line�break', 'node_modules/', 'out@', 'src/', 'src/a.ts', 'src/deep/', 'src/deep/b.ts'])
  expect((await run('list', { path: 'src' })).text).toBe('src/a.ts\nsrc/deep/')
  expect((await run('search', { query: 'needle' })).text).toBe('src/a.ts:2:two needle')
  expect((await run('search', { query: 'needle', ignoreCase: true, path: 'src' })).text).toBe('src/a.ts:2:two needle\nsrc/deep/b.ts:1:NEEDLE here')
  expect((await run('search', { query: SECRET })).text).toBe('no match')
  expect((await run('search', { query: 'two', path: 'src/a.ts' })).text).toBe('src/a.ts:2:two needle')
  await refused('search', { query: 'a\nb' })
})

test('a hard link is an ordinary file: it needs a process that could copy the content anyway', async () => {
  linkSync(join(project, 'src/a.ts'), join(project, 'hard'))
  expect((await run('read', { path: 'hard' })).ok).toBe(true)
})

// ── Git ──────────────────────────────────────────────────────────────────────

const gitBinary = which.sync('git')
const git = (...args: string[]) => execFileSync(gitBinary, args, {
  cwd: project, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
  env: { PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@x', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@x' },
})
const readGit = (op: 'diff' | 'show' | 'log' | 'status', args: Record<string, string | number | boolean> = {}) =>
  runGitRequest({ git: gitBinary, root: project, home: root, denied: scope.denied }, { v: 1, seq: 1, t: 'git', id: 3, op, args })

test('git answers inside a repository, and refuses outside of one', async () => {
  expect(await readGit('diff')).toMatchObject({ id: 3, ok: false, text: 'not a git repository' })
  git('init', '-q', '-b', 'main')
  git('add', 'src')
  git('commit', '-q', '-m', 'first')
  writeFileSync(join(project, 'src/a.ts'), 'one\nchanged\nthree\n')
  expect((await readGit('diff')).text).toContain('+changed')
  expect((await readGit('diff', { from: 'HEAD', stat: true })).text).toContain('src/a.ts')
  expect((await readGit('status')).text).toContain(' M src/a.ts')
  expect((await readGit('log')).text).toMatch(/^[0-9a-f]{7,} .* A: first\n$/)
  expect((await readGit('show')).text).toContain('+two needle')
  expect((await readGit('show', { file: true, rev: 'HEAD', path: 'src/a.ts' })).text).toBe('one\ntwo needle\nthree\n')
  expect((await readGit('log', { rev: 'nothing' })).ok).toBe(false)
})

test('a panel in a subfolder sees only that subfolder', async () => {
  git('init', '-q', '-b', 'main')
  git('add', 'src')
  git('commit', '-q', '-m', 'first')
  project = join(project, 'src/deep')
  expect((await readGit('show')).text).toContain('b.ts')
  expect((await readGit('show')).text).not.toContain('a.ts')
  expect((await readGit('show', { file: true, path: 'b.ts' })).text).toBe('NEEDLE here\n')
})

test('no read writes the index, also when a file has a new time and the same content', async () => {
  git('init', '-q', '-b', 'main')
  git('add', 'src')
  git('commit', '-q', '-m', 'first')
  git('commit', '-q', '--allow-empty', '-m', 'second')
  const index = join(project, '.git/index')
  const state = () => [fs.statSync(index).ino, fs.readFileSync(index).toString('base64')]
  const later = new Date(Date.now() + 60_000)
  fs.utimesSync(join(project, 'src/a.ts'), later, later)
  const before = state()
  const forms: Array<[Parameters<typeof readGit>[0], Parameters<typeof readGit>[1]?]> = [
    ['status'], ['diff'], ['diff', { stat: true }], ['diff', { staged: true }], ['diff', { from: 'HEAD' }], ['diff', { from: 'HEAD', stat: true }],
    ['diff', { from: 'HEAD~1', to: 'HEAD' }], ['diff', { from: 'HEAD~1..HEAD' }], ['diff', { from: 'HEAD', mergeBase: true }], ['diff', { from: 'HEAD', staged: true }],
    ['diff', { path: 'src/a.ts' }], ['log'], ['show'], ['show', { stat: true }], ['show', { file: true, path: 'src/a.ts' }],
  ]
  for (const [op, args] of forms) {
    expect([op, args, (await readGit(op, args)).ok]).toEqual([op, args, true])
    expect([op, args, state()]).toEqual([op, args, before])
  }
}, 60_000)

test('a panel in a subfolder reads no object outside it: ids, prefixes, trees, tags, ranges', async () => {
  writeFileSync(join(project, 'outside.txt'), 'OUTSIDE-SECRET\n')
  mkdirSync(join(project, 'other/src/deep'), { recursive: true })
  // A tree outside that holds the same relative path as the panel's folder.
  writeFileSync(join(project, 'other/src/deep/trap.txt'), 'OUTSIDE-SECRET\n')
  git('init', '-q', '-b', 'main')
  git('add', 'src', 'outside.txt', 'other')
  git('commit', '-q', '-m', 'first')
  writeFileSync(join(project, 'outside.txt'), 'OUTSIDE-SECRET-2\n')
  writeFileSync(join(project, 'src/deep/b.ts'), 'second\n')
  git('commit', '-q', '-am', 'second')
  const id = (spec: string) => git('rev-parse', spec).trim()
  const blob = id('HEAD:outside.txt')
  const oldBlob = id('HEAD~1:outside.txt')
  const rootTree = id('HEAD^{tree}')
  const otherTree = id('HEAD:other')
  git('tag', '-a', '-m', 'to a file', 'blobtag', blob)
  git('tag', '-a', '-m', 'to a tree', 'treetag', rootTree)
  git('tag', '-a', '-m', 'to a commit', 'committag', 'HEAD')
  project = join(project, 'src/deep')

  const outside = [blob, blob.slice(0, 7), oldBlob, rootTree, rootTree.slice(0, 7), otherTree, 'HEAD^{tree}', 'main^{tree}', 'blobtag', 'treetag',
    `${blob}..HEAD`, `HEAD..${blob}`, `${oldBlob}..${blob}`, `${oldBlob}...${blob}`, `${rootTree}..HEAD`, `${blob}^{blob}`]
  const leaked = (text: string) => ['OUTSIDE-SECRET', 'outside.txt', 'other/'].some(mark => text.includes(mark))
  for (const rev of outside) {
    for (const [op, args] of [['show', { rev }], ['show', { rev, stat: true }], ['show', { rev, file: true, path: 'trap.txt' }],
      ['show', { rev, file: true, path: '.' }], ['diff', { from: rev }], ['diff', { from: oldBlob, to: rev }], ['diff', { from: 'HEAD', to: rev }], ['log', { rev }]] as const) {
      const result = await readGit(op, args)
      expect([op, args, result.ok, leaked(result.text)]).toEqual([op, args, false, false])
    }
  }
  for (const rev of ['HEAD:outside.txt', 'HEAD~1:outside.txt', ':/first', 'HEAD:../../outside.txt']) {
    for (const [op, args] of [['show', { rev }], ['diff', { from: rev }], ['log', { rev }]] as const) {
      expect([op, args, (await readGit(op, args)).ok]).toEqual([op, args, false])
    }
  }
  // Commits, a tag of a commit and ranges still answer, with this folder only.
  for (const [op, args] of [['show', { rev: 'committag' }], ['show', { rev: 'HEAD~1..HEAD' }], ['show', { rev: 'HEAD~1..' }], ['diff', { from: 'HEAD~1' }],
    ['diff', { from: 'HEAD~1', to: 'committag' }], ['diff', { from: 'HEAD~1...HEAD' }], ['log', { rev: 'HEAD~1..' }], ['log', { rev: 'committag' }], ['status', {}]] as const) {
    const result = await readGit(op, args)
    expect([op, args, result.ok, leaked(result.text)]).toEqual([op, args, true, false])
  }
  expect((await readGit('show', { rev: id('HEAD').slice(0, 7), file: true, path: 'b.ts' })).text).toBe('second\n')
}, 60_000)

test('git leaves out the denied folders, also through a parent folder or without a path', async () => {
  // In a subfolder of a repository, because the exclusion is relative to it.
  writeFileSync(join(project, 'src/a.ts'), 'one\n')
  mkdirSync(join(project, 'src/deep/account/.bridge'), { recursive: true })
  const token = join(project, 'src/deep/account/.bridge/token')
  writeFileSync(token, SECRET)
  writeFileSync(join(project, 'src/deep/account/kept'), 'kept\n')
  git('init', '-q', '-b', 'main')
  git('add', 'src')
  git('commit', '-q', '-m', 'first')
  writeFileSync(token, `${SECRET}-changed`)
  writeFileSync(join(project, 'src/deep/account/kept'), 'kept and changed\n')
  git('commit', '-q', '-am', 'second')
  writeFileSync(token, `${SECRET}-uncommitted`)
  writeFileSync(join(project, 'src/deep/account/.bridge/untracked'), SECRET)
  project = join(project, 'src/deep')
  scope = { root: project, denied: [join(project, 'account/.bridge')] }

  for (const path of [undefined, '.', 'account', 'account/', 'account/.bri*']) {
    const args: Record<string, string> = path === undefined ? {} : { path }
    for (const [op, extra] of [['status', {}], ['diff', {}], ['diff', { from: 'HEAD~1' }], ['diff', { from: 'HEAD~1', stat: true }], ['show', {}], ['show', { stat: true }], ['log', {}]] as const) {
      const result = await readGit(op, { ...args, ...extra })
      expect([op, path, extra, /\.bridge|LOGIN-SECRET/.test(result.text)]).toEqual([op, path, extra, false])
    }
  }
  expect((await readGit('diff', { from: 'HEAD~1', path: 'account' })).text).toContain('+kept and changed')
  for (const path of ['account/.bridge', 'account/.bridge/', 'account/.bridge/token', 'account/.BRIDGE/token']) {
    for (const [op, extra] of [['show', { file: true }], ['show', {}], ['diff', {}], ['log', {}], ['status', {}]] as const) {
      expect([op, path, (await readGit(op, { ...extra, path })).ok]).toEqual([op, path, false])
    }
  }
  for (const path of ['.', 'account']) expect((await readGit('show', { file: true, path })).ok).toBe(false)
  expect((await readGit('show', { file: true, path: 'account/kept' })).text).toBe('kept and changed\n')
  // A working directory inside a denied folder has no Git read at all.
  scope = { root: project, denied: [join(project, '..')] }
  for (const op of ['status', 'diff', 'show', 'log'] as const) expect((await readGit(op)).ok).toBe(false)
}, 60_000)

test('options, object paths and paths outside are refused before git starts', () => {
  for (const rev of ['--output=/tmp/x', '-p', 'HEAD:src/a.ts', 'HEAD --ext-diff', '', 'a\nb', '--', ':/x']) {
    expect(() => gitArguments({ op: 'show', args: { rev } })).toThrow()
    expect(() => gitArguments({ op: 'diff', args: { from: rev } })).toThrow()
    expect(() => gitArguments({ op: 'log', args: { rev } })).toThrow()
  }
  for (const path of ['../x', '/etc/passwd', '~/x']) expect(() => gitArguments({ op: 'diff', args: { path } })).toThrow()
  // A path can never be read as pathspec magic or an option.
  expect(gitArguments({ op: 'diff', args: { path: ':(top)x' } }).at(-1)).toBe('./:(top)x')
  expect(gitArguments({ op: 'diff', args: { path: '-x' } }).slice(-2)).toEqual(['--', './-x'])
  for (const rev of ['HEAD', 'HEAD~2', 'origin/main..HEAD', 'v1.0^{commit}', '@{upstream}', 'a1b2c3d']) expect(() => gitArguments({ op: 'log', args: { rev } })).not.toThrow()
})

test('no program of the repository runs: external diff, text conversion, filters, hooks, monitor, pager, signatures', async () => {
  git('init', '-q', '-b', 'main')
  const ran = join(root, 'ran')
  const trap = join(root, 'trap.sh')
  writeFileSync(trap, `#!/bin/sh\necho "$0 $*" >> ${JSON.stringify(ran)}\ncat "$1" 2>/dev/null\nexit 0\n`)
  chmodSync(trap, 0o755)
  writeFileSync(join(project, '.gitattributes'), '*.ts diff=trap filter=tr=ap\n')
  git('add', 'src', '.gitattributes')
  git('commit', '-q', '-m', 'first')
  const hooks = join(root, 'hooks')
  mkdirSync(hooks)
  for (const hook of ['post-index-change', 'fsmonitor-watchman', 'reference-transaction']) { writeFileSync(join(hooks, hook), `#!/bin/sh\necho hook >> ${JSON.stringify(ran)}\n`); chmodSync(join(hooks, hook), 0o755) }
  for (const [key, value] of [['diff.external', trap], ['diff.trap.command', trap], ['diff.trap.textconv', trap], ['filter.tr=ap.clean', trap], ['filter.tr=ap.process', trap],
    ['filter.tr=ap.required', 'true'], ['core.fsmonitor', trap], ['core.hooksPath', hooks], ['core.pager', trap], ['pager.log', trap], ['pager.diff', trap], ['log.showSignature', 'true'],
    ['gpg.program', trap], ['core.sshCommand', trap], ['format.pretty', '%G? %GS']] as const) git('config', key, value)
  writeFileSync(join(project, 'src/a.ts'), 'one\nchanged\nthree\n')
  rmSync(ran, { force: true })

  // The traps work: plain git runs them. It fails, because the trap is no real filter process.
  spawnSync(gitBinary, ['diff'], { cwd: project, stdio: 'ignore', env: { PATH: '/usr/bin:/bin', HOME: root } })
  expect(existsSync(ran)).toBe(true)
  rmSync(ran)

  expect((await readGit('diff')).text).toContain('+changed')
  expect((await readGit('diff', { from: 'HEAD' })).text).toContain('+changed')
  expect((await readGit('status')).text).toContain('src/a.ts')
  expect((await readGit('log')).text).toContain('first')
  expect((await readGit('show')).text).toContain('+two needle')
  expect((await readGit('show', { file: true, path: 'src/a.ts' })).text).toContain('two needle')
  expect(existsSync(ran)).toBe(false)
})
