// Fixed Git reads for the profiles without a shell. The supervisor runs them,
// because a linked worktree keeps its Git data outside the working directory.
// A repository can name programs in its own configuration, so every setting
// that starts one is overridden, and no system or user configuration is read.
import { spawn } from 'node:child_process'
import path from 'node:path'
import type { PiControlFrame } from '@jerico/shared'
import { PI_LIMITS } from '@jerico/shared'
import { PiFileRefusal, relativePath } from './pi-governed-files.js'
import { limitResult, type LimitedText } from './pi-governed-text.js'

type GitRequest = Extract<PiControlFrame<'modelToSupervisor'>, { t: 'git' }>
export interface PiGitScope {
  git: string
  root: string
  home: string
  /** Canonical directories that are never readable, the same as for the file child. */
  denied: readonly string[]
}

const gitMs = 20_000
/** Names, hashes, HEAD~2, origin/main, v1.0^{commit}, and a range. Never an option or `rev:path`. */
const revision = /^[A-Za-z0-9_@][A-Za-z0-9_./@^~{}+-]{0,255}$/

export function gitRevision(value: unknown): string {
  if (typeof value !== 'string' || !revision.test(value)) throw new PiFileRefusal('invalid revision')
  return value
}

/**
 * The same revision or range, where every end must be a commit. Without this,
 * the id of a file or tree would be read although it lies outside the working
 * directory: git does not apply a path to such an object.
 */
function commits(value: unknown): string {
  const parts = gitRevision(value).split(/(\.{2,3})/)
  if (parts.length > 3) throw new PiFileRefusal('invalid revision')
  // The odd part is the range sign. An open end of a range means HEAD.
  return parts.map((part, index) => index % 2 ? part : `${part || 'HEAD'}^{commit}`).join('')
}

/** The denied directories below the working directory, relative to it. */
export function deniedBelow(root: string, denied: readonly string[]): string[] {
  return denied.flatMap(dir => {
    const fromDenied = path.relative(dir, root)
    if (fromDenied !== '..' && !fromDenied.startsWith(`..${path.sep}`)) throw new PiFileRefusal('this path is outside the project folder')
    const below = path.relative(root, dir)
    return below === '..' || below.startsWith(`..${path.sep}`) ? [] : [below]
  })
}

/** Whether `child` is `parent` or lies below it. Without case: more is refused on such a file system. */
const within = (parent: string, child: string): boolean =>
  parent === '.' || `${child.toLowerCase()}/`.startsWith(`${parent.toLowerCase()}/`)

const fixedConfig: ReadonlyArray<readonly [string, string]> = [
  ['core.fsmonitor', 'false'], ['core.hooksPath', '/dev/null'], ['core.pager', 'cat'], ['core.sshCommand', 'false'],
  ['core.attributesFile', '/dev/null'], ['log.showSignature', 'false'], ['submodule.recurse', 'false'],
  ['gpg.program', 'false'], ['gpg.ssh.program', 'false'], ['gpg.x509.program', 'false'], ['credential.helper', ''],
  // `git diff` would write a refreshed index. GIT_OPTIONAL_LOCKS covers `status` only.
  ['diff.autoRefreshIndex', 'false'],
]

function gitEnvironment(home: string, config: ReadonlyArray<readonly [string, string]>): Record<string, string> {
  const env: Record<string, string> = {
    PATH: '/usr/bin:/bin', HOME: home, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat',
    // No transport at all, whatever the repository configures.
    GIT_ALLOW_PROTOCOL: 'none', GIT_CONFIG_COUNT: String(config.length),
  }
  config.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key
    env[`GIT_CONFIG_VALUE_${index}`] = value
  })
  return env
}

function run(scope: PiGitScope, args: readonly string[], config: ReadonlyArray<readonly [string, string]>): Promise<{ code: number | null; out: Buffer; cut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(scope.git, ['--no-pager', ...args], {
      cwd: scope.root, env: gitEnvironment(scope.home, config), stdio: ['ignore', 'pipe', 'ignore'],
    })
    const parts: Buffer[] = []
    let size = 0
    let cut = false
    const stop = (): void => { cut = true; child.kill('SIGKILL') }
    const timer = setTimeout(stop, gitMs)
    child.stdout.on('data', (chunk: Buffer) => {
      if (cut) return
      parts.push(chunk)
      size += chunk.length
      if (size > PI_LIMITS.fileResultBytes * 2) stop()
    })
    child.once('error', () => { clearTimeout(timer); reject(new PiFileRefusal('git is not available')) })
    child.once('close', code => { clearTimeout(timer); resolve({ code, out: Buffer.concat(parts), cut }) })
  })
}

/** A clean filter runs for a changed file. Its name is free, so ask which ones are set. */
async function configWithoutFilters(scope: PiGitScope): Promise<Array<readonly [string, string]>> {
  const listed = await run(scope, ['config', '--null', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|smudge|process|required)$'], fixedConfig)
  if (listed.cut || (listed.code !== 0 && listed.code !== 1)) throw new PiFileRefusal('not a readable git repository')
  const names = new Set(listed.out.toString('utf8').split('\0').filter(Boolean))
  return [...fixedConfig, ...[...names].map(name => [name, name.endsWith('.required') ? 'false' : ''] as const)]
}

/**
 * The complete argument list of one request. Every path stays below the working
 * directory, and `denied` (see `deniedBelow`) is left out of every answer.
 */
export function gitArguments(request: Pick<GitRequest, 'op' | 'args'>, denied: readonly string[] = []): string[] {
  const { op, args } = request
  const relative = relativePath(args.path).replace(/(?!^)\/+$/, '')
  if (denied.some(dir => within(dir, relative))) throw new PiFileRefusal('this path is outside the project folder')
  const target = `./${relativePath(args.path)}`
  const paths = ['--', target, ...denied.map(dir => `:(exclude,literal,icase)${dir}`)]
  const patch = ['--no-ext-diff', '--no-textconv', '--no-color', '--submodule=short', '--ignore-submodules=all']
  if (op === 'status') return ['status', '--porcelain=v1', '--branch', '--ignore-submodules=all', '--untracked-files=normal', ...paths]
  if (op === 'diff') {
    const range = [args.from, args.to].filter(value => value !== undefined).map(commits)
    if (args.to !== undefined && args.from === undefined) throw new PiFileRefusal('"to" needs "from"')
    return ['diff', ...patch, ...(args.staged === true ? ['--cached'] : []), ...(args.stat === true ? ['--stat'] : []),
      ...(args.mergeBase === true ? ['--merge-base'] : []), ...range, ...paths]
  }
  const rev = args.rev === undefined ? 'HEAD' : gitRevision(args.rev)
  if (op === 'show') {
    // `file: true` prints the file as it was. Otherwise the commit and its changes.
    if (args.file === true) {
      if (args.path === undefined || rev.includes('..')) throw new PiFileRefusal('a file needs one revision and a path')
      // A folder that holds a denied one would list its name.
      if (denied.some(dir => within(relative, dir))) throw new PiFileRefusal('this folder holds a path that is outside the project folder')
      return ['show', ...patch, `${commits(rev)}:${target}`]
    }
    return ['show', ...patch, '--no-show-signature', '--no-notes', '--no-mailmap',
      '--format=commit %H%nAuthor: %an%nDate: %aI%n%n%B', ...(args.stat === true ? ['--stat'] : []), commits(rev), ...paths]
  }
  const limit = args.limit === undefined ? 30 : args.limit
  if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 500) throw new PiFileRefusal('limit is 1 to 500')
  return ['log', '--no-show-signature', '--no-notes', '--no-mailmap', '--no-color', '--no-ext-diff', '--no-textconv', '--no-patch',
    `--max-count=${limit}`, '--format=%h %aI %an: %s', commits(rev), ...paths]
}

export async function runGitRequest(
  scope: PiGitScope, request: GitRequest,
): Promise<{ t: 'result'; id: number; ok: boolean; text: string; truncated: boolean }> {
  try {
    const args = gitArguments(request, deniedBelow(scope.root, scope.denied))
    const inside = await run(scope, ['rev-parse', '--is-inside-work-tree'], fixedConfig)
    // Without a repository, `git diff` would compare two free paths.
    if (inside.code !== 0 || inside.out.toString('utf8').trim() !== 'true') throw new PiFileRefusal('not a git repository')
    const { code, out, cut } = await run(scope, args, await configWithoutFilters(scope))
    if (!cut && code !== 0) throw new PiFileRefusal('git refused this request: check the revision and the path')
    const result: LimitedText = limitResult(out.toString('utf8'), cut)
    return { t: 'result', id: request.id, ok: true, ...result }
  } catch (error) {
    const text = error instanceof PiFileRefusal ? error.message : 'git failed'
    return { t: 'result', id: request.id, ok: false, text, truncated: false }
  }
}
