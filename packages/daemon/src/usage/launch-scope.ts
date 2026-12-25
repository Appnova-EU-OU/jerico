import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
const execFileAsync = promisify(execFile)
import { lstatSync, realpathSync, openSync, fstatSync, readSync, closeSync, constants, readFileSync } from 'node:fs'
import { isAbsolute, join, resolve, relative, sep, win32 as win32Path } from 'node:path'
import { parse } from 'smol-toml'
import type { BridgeConfig } from '../config.js'

// Keep resolver selection observable in portable tests.
export const repoRootRealpath = { native: (path: string) => realpathSync.native(path), standard: (path: string) => realpathSync(path) }
export function sameRepoRoot(a: string, b: string): boolean {
  const resolvePath = process.platform === 'win32' ? repoRootRealpath.native : repoRootRealpath.standard
  return resolvePath(a) === resolvePath(b)
}

export function launchPathComponents(relativePath: string, separator: string = sep): string[] {
  return relativePath.split(separator).filter(Boolean)
}

/**
 * HOME on POSIX. On Windows USERPROFILE decides (it matches os.homedir() and Claude Code); a HOME that is
 * also set but names a different directory (e.g. an MSYS-style path) is ambiguous, so no home resolves.
 */
function homeDir(env: NodeJS.ProcessEnv): string | undefined {
  if (process.platform !== 'win32') return env.HOME
  // Windows env names are case-insensitive: collect every spelling; distinct values for one name are ambiguous.
  const lookup = (name: string): string | null | undefined => {
    const values = new Set<string>()
    for (const [key, value] of Object.entries(env)) if (key.toUpperCase() === name && value) values.add(value)
    if (values.size > 1) return null
    return values.values().next().value
  }
  const profile = lookup('USERPROFILE'), home = lookup('HOME')
  if (profile === null || home === null) return undefined
  if (!profile) return home
  if (home) {
    const same = (a: string, b: string) => win32Path.normalize(a).replace(/[\\/]+$/, '').toLowerCase() === win32Path.normalize(b).replace(/[\\/]+$/, '').toLowerCase()
    if (!same(home, profile)) return undefined
  }
  return profile
}
/** Env var names are case-insensitive on Windows; POSIX matches them as written. */
function envKey(name: string): string { return process.platform === 'win32' ? name.toUpperCase() : name }
function configEnv(name: string): boolean { return CONFIG_ENV.test(envKey(name)) }
/**
 * Open a regular file without following a leaf symlink. POSIX requires
 * O_NOFOLLOW|O_NONBLOCK. Windows has neither flag, so a pre-open lstat rejects
 * symlinks/reparse points; callers re-check dev/ino identity after the read.
 */
/** NTFS file ids exceed 2^53, so identity is compared as bigint (a Number would round distinct ids together). */
export function sameBigintFileIdentity(a: { dev: bigint; ino: bigint }, b: { dev: bigint; ino: bigint }): boolean {
  return typeof a.dev === 'bigint' && typeof a.ino === 'bigint' && a.dev === b.dev && a.ino === b.ino
}

type IdentityStat = { dev: number | bigint; ino: number | bigint; size: number | bigint; mtimeMs: number | bigint; ctimeMs: number | bigint; isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }
/** Stat seam for the post-read identity checks (tests record the options); win32 reads exact bigint ids. */
export const identityStat = {
  lstat: (path: string): IdentityStat => (process.platform === 'win32' ? lstatSync(path, { bigint: true }) : lstatSync(path)) as IdentityStat,
  fstat: (fd: number): IdentityStat => (process.platform === 'win32' ? fstatSync(fd, { bigint: true }) : fstatSync(fd)) as IdentityStat,
}
function sameIdentity(a: IdentityStat, b: IdentityStat): boolean {
  if (typeof a.ino === 'bigint' && typeof a.dev === 'bigint' && typeof b.ino === 'bigint' && typeof b.dev === 'bigint') return sameBigintFileIdentity({ dev: a.dev, ino: a.ino }, { dev: b.dev, ino: b.ino })
  return a.dev === b.dev && a.ino === b.ino
}

function openRegularNoFollow(file: string): number {
  if (typeof constants.O_NOFOLLOW === 'number') return openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  if (process.platform !== 'win32') throw new Error('no_o_nofollow')
  const pre = lstatSync(file, { bigint: true })
  if (!pre.isFile() || pre.isSymbolicLink()) throw new Error('not_regular_file')
  const fd = openSync(file, constants.O_RDONLY)
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!opened.isFile() || !sameBigintFileIdentity(opened, pre)) throw new Error('identity_changed')
    return fd
  } catch (error) { closeSync(fd); throw error }
}

const CONFIG_ENV = /^(?:ANTHROPIC_|CLAUDE_|OPENAI_|CODEX_|AWS_|GOOGLE_|AZURE_|XDG_CONFIG_HOME$|NODE_OPTIONS$|BASH_ENV$|HOME$)/
type CodexReason = 'codex_config_parse' | 'codex_config_type' | 'codex_config_unknown_key' | 'codex_provider_override' | 'codex_credential_override' | 'codex_profile_override' | 'codex_config_unreadable'
type CodexClassification = { ok: true; fingerprint: string } | { ok: false; reason: CodexReason }

// Owner decision 2026-11-12: accept owner-authored Codex executable extensions;
// their indirect changes to credentials or endpoints are an explicitly accepted risk.
export function classifyCodexConfig(text: string): CodexClassification {
  if (Buffer.byteLength(text, 'utf8') > 65536) return { ok: false, reason: 'codex_config_type' }
  let parsed: unknown
  try { parsed = parse(text) } catch { return { ok: false, reason: 'codex_config_parse' } }
  const fail = (reason: CodexReason): never => { throw reason }
  const str = (v: unknown): void => { if (typeof v !== 'string' || !v.length || v.length > 4096) fail('codex_config_type') }
  const bool = (v: unknown): void => { if (typeof v !== 'boolean') fail('codex_config_type') }
  const integer = (v: unknown): void => { if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > 1000000) fail('codex_config_type') }
  const choice = (v: unknown, choices: string[]): void => { if (typeof v !== 'string' || !choices.includes(v)) fail('codex_config_type') }
  const array = (v: unknown): void => { if (!Array.isArray(v) || v.length > 128) return fail('codex_config_type'); v.forEach(str) }
  const obj = (v: unknown): Record<string, unknown> => {
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) return fail('codex_config_type')
    const o = v as Record<string, unknown>
    if (Object.keys(o).length > 256 || Object.keys(o).some(k => !k.length || k.length > 4096)) fail('codex_config_type')
    return o
  }
  const forbidden = (key: string): CodexReason | null => {
    if (/^(model_provider|model_providers|openai_base_url|chatgpt_base_url|oss_provider)$/i.test(key)) return 'codex_provider_override'
    if (/^(profile|profiles)$/i.test(key)) return 'codex_profile_override'
    if (/^(cli_auth_credentials_store|forced_login_method|forced_chatgpt_workspace_id)$/i.test(key) || /(?:^|_)(?:api_?key|access_?token|refresh_?token|auth_?token|password|secret|authorization|credential)(?:$|_)/i.test(key) || /^(?:apiKey|accessToken|refreshToken|authToken|clientSecret)$/i.test(key)) return 'codex_credential_override'
    return null
  }
  const scan = (value: unknown, path: string[] = []): void => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) { value.forEach(v => scan(v, path)); return }
    const dynamic = path.length === 1 && ['projects', 'mcp_servers', 'plugins', 'marketplaces'].includes(path[0]!) ||
      path.join('.') === 'hooks.state' || path.join('.') === 'notice.model_migrations' || path.join('.') === 'tui.model_availability_nux' ||
      path.length === 3 && path[0] === 'mcp_servers' && path[2] === 'tools'
    if (path.length === 3 && path[0] === 'mcp_servers' && path[2] === 'env') return
    for (const [key, entry] of Object.entries(value)) {
      if (!dynamic) { const reason = forbidden(key); if (reason) fail(reason) }
      scan(entry, [...path, key])
    }
  }
  type Check = (value: unknown) => void
  const fields = (value: unknown, schema: Record<string, Check>): void => {
    for (const [key, entry] of Object.entries(obj(value))) {
      const reason = forbidden(key); if (reason) fail(reason)
      if (!Object.hasOwn(schema, key)) fail('codex_config_unknown_key')
      schema[key]!(entry)
    }
  }
  const map = (value: unknown, check: Check): void => { for (const entry of Object.values(obj(value))) check(entry) }
  const strings = (value: unknown): void => map(value, str)
  const envStrings = (value: unknown): void => map(value, v => { if (typeof v !== 'string' || v.length > 4096) fail('codex_config_type') })
  const server: Check = value => fields(value, { command: str, args: array, startup_timeout_sec: value => { if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1000000) fail('codex_config_type') }, env: envStrings, tools: value => map(value, value => fields(value, { approval_mode: value => choice(value, ['approve', 'prompt', 'deny']) })) })
  try {
    scan(parsed)
    fields(parsed, {
      model: str, model_reasoning_effort: value => choice(value, ['minimal', 'low', 'medium', 'high', 'xhigh', 'none']),
      service_tier: value => choice(value, ['fast', 'flex', 'priority', 'default', 'auto']), approvals_reviewer: value => choice(value, ['user', 'guardian']), notify: array,
      projects: value => { for (const [key, entry] of Object.entries(obj(value))) { if (!isAbsolute(key)) fail('codex_config_type'); fields(entry, { trust_level: value => choice(value, ['trusted', 'untrusted']) }) } },
      notice: value => fields(value, { hide_rate_limit_model_nudge: bool, model_migrations: strings }),
      mcp_servers: value => map(value, server), hooks: value => fields(value, { state: value => map(value, value => fields(value, { trusted_hash: str })) }),
      tui: value => fields(value, { screen_reader_detection_done: bool, model_availability_nux: value => map(value, integer) }),
      desktop: value => fields(value, { followUpQueueMode: value => choice(value, ['queue', 'steer']) }),
      marketplaces: value => map(value, value => fields(value, { source: str, source_type: value => choice(value, ['git', 'local', 'github']) })),
      plugins: value => map(value, value => fields(value, { enabled: bool })),
    })
    return { ok: true, fingerprint: createHash('sha256').update(text).digest('hex') }
  } catch (reason) { return { ok: false, reason: typeof reason === 'string' && reason.startsWith('codex_') ? reason as CodexReason : 'codex_config_type' } }
}
function readCodexConfig(home: string): CodexClassification {
  const unreadable: CodexClassification = { ok: false, reason: 'codex_config_unreadable' }
  const defaultConfig = (): CodexClassification => classifyCodexConfig('')
  const dir = join(home, '.codex'), file = join(dir, 'config.toml')
  let parentIdentity: IdentityStat
  try {
    const parent = identityStat.lstat(dir)
    if (!parent.isDirectory() || parent.isSymbolicLink()) return unreadable
    if (realpathSync(dir) !== join(realpathSync(home), '.codex')) return unreadable
    parentIdentity = parent
  } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? defaultConfig() : unreadable }
  let fd: number | undefined
  try {
    fd = openRegularNoFollow(file)
    const stat = identityStat.fstat(fd)
    if (!stat.isFile() || stat.size > 65536) return unreadable
    const data = Buffer.alloc(65537)
    let length = 0
    while (length < data.length) { const n = readSync(fd, data, length, data.length - length, null); if (!n) break; length += n }
    if (length > 65536) return unreadable
    const parent = identityStat.lstat(dir), pathStat = identityStat.lstat(file), opened = identityStat.fstat(fd)
    if (parent.isSymbolicLink() || !sameIdentity(parent, parentIdentity) || pathStat.isSymbolicLink() || !sameIdentity(pathStat, opened) || realpathSync(dir) !== join(realpathSync(home), '.codex')) return unreadable
    if (stat.size !== opened.size || stat.mtimeMs !== opened.mtimeMs || stat.ctimeMs !== opened.ctimeMs) return unreadable
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, length)) } catch { return unreadable }
    return classifyCodexConfig(text)
  } catch (error) { return fd === undefined && (error as NodeJS.ErrnoException).code === 'ENOENT' ? defaultConfig() : unreadable }
  finally { if (fd !== undefined) closeSync(fd) }
}
// Owner decision 2026-11-10: accept owner-authored hooks; a hook changing the
// Claude credential or endpoint indirectly is an explicitly accepted risk.
// Plugin settings only apply agent/subagentStatusLine.
const SAFE_CLAUDE_KEYS = new Set([
  '$schema', 'model', 'language', 'outputStyle', 'theme', 'verbose', 'permissions',
  'hooks', 'statusLine', 'enabledPlugins', 'effortLevel', 'modelSettings',
  'promptSuggestionEnabled', 'skipDangerousModePermissionPrompt', 'switchModelsOnFlag',
  'agentPushNotifEnabled', 'defaultMode', 'autoUpdaterStatus', 'autoCompactEnabled',
])
const CREDENTIAL_KEY = /^(?:apiKeyHelper|primaryApiKey|api_?key|access_?token|refresh_?token|auth_?token|password|secret|authorization|client_?secret|awsAuthRefresh|awsCredentialExport|forceLoginMethod|otelHeadersHelper)$/i
const SAFE_ENV_KEYS = new Set(['DISABLE_TELEMETRY', 'DISABLE_ERROR_REPORTING', 'DISABLE_NON_ESSENTIAL_MODEL_CALLS', 'DO_NOT_TRACK'])
const PROVIDER_ENV_NAME = /^(?:ANTHROPIC_|AWS_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_TOKEN$|CLAUDE_CONFIG_DIR$|GOOGLE_.*CREDENTIALS.*)|(?:^|_)(?:TOKEN|KEY|SECRET|PASSWORD)$/i
function credentialKey(value: unknown, path: string[] = []): string | null {
  if (!value || typeof value !== 'object') return null
  for (const [key, entry] of Object.entries(value)) {
    // These are exclusively the server subprocess environment / HTTP headers.
    // Skip only the documented MCP server slots, never a general nested env.
    const mcpSlot = (path.length === 2 && path[0] === 'mcpServers' ||
      path.length === 4 && path[0] === 'projects' && path[2] === 'mcpServers') &&
      (key === 'env' || key === 'headers')
    if (mcpSlot) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Object.values(entry).every(v => typeof v === 'string')) return key
      continue
    }
    if (CREDENTIAL_KEY.test(key) || PROVIDER_ENV_NAME.test(key)) return key
    const nested = credentialKey(entry, [...path, key])
    if (nested !== null) return nested
  }
  return null
}
export function classifyClaudeConfig(text: string, kind: 'settings' | 'state' = 'settings'): string | null {
  try {
    const value: unknown = JSON.parse(text)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return '<object>'
    const credential = credentialKey(value)
    if (credential !== null) return credential
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'env') {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return key
        for (const [name, item] of Object.entries(entry)) {
          if (PROVIDER_ENV_NAME.test(name) || configEnv(name) || !SAFE_ENV_KEYS.has(name) || typeof item !== 'string') return `env.${name}`
        }
      } else if (kind === 'settings') {
        if (!SAFE_CLAUDE_KEYS.has(key)) return key
        if (['permissions', 'hooks', 'statusLine', 'enabledPlugins', 'modelSettings'].includes(key)) {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return key
        } else if (['verbose', 'promptSuggestionEnabled', 'skipDangerousModePermissionPrompt', 'switchModelsOnFlag', 'agentPushNotifEnabled', 'autoCompactEnabled'].includes(key)) {
          if (typeof entry !== 'boolean') return key
        } else if (typeof entry !== 'string') return key
      }
    }
    return null
  } catch { return '<parse>' }
}

// Open without following the leaf; verify the parent and leaf identities after
// the bounded read so replacement or symlink races fail closed.
function readClaudeFile(home: string, relativeFile: string, limit = 65536): { ok: boolean; text: string | null } {
  const file = join(home, relativeFile), parentPath = join(file, '..')
  let fd: number | undefined
  try {
    const parent = identityStat.lstat(parentPath)
    if (!parent.isDirectory() || parent.isSymbolicLink() || realpathSync(parentPath) !== join(realpathSync(home), relative(home, parentPath))) return { ok: false, text: null }
    fd = openRegularNoFollow(file)
    const stat = identityStat.fstat(fd)
    if (!stat.isFile() || stat.size > limit) return { ok: false, text: null }
    const buf = Buffer.alloc(limit + 1); let length = 0
    while (length < buf.length) { const n = readSync(fd, buf, length, buf.length - length, null); if (!n) break; length += n }
    const after = identityStat.lstat(file), parentAfter = identityStat.lstat(parentPath), opened = identityStat.fstat(fd)
    if (length > limit || after.isSymbolicLink() || !sameIdentity(after, opened) || !sameIdentity(parent, parentAfter) || stat.size !== opened.size || stat.mtimeMs !== opened.mtimeMs || stat.ctimeMs !== opened.ctimeMs || realpathSync(parentPath) !== join(realpathSync(home), relative(home, parentPath))) return { ok: false, text: null }
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, length)) }
  } catch (error) {
    // An absent leaf or parent is the default; dangling symlinks are rejected.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      try { lstatSync(file); return { ok: false, text: null } } catch (e) { return { ok: (e as NodeJS.ErrnoException).code === 'ENOENT', text: null } }
    }
    return { ok: false, text: null }
  } finally { if (fd !== undefined) closeSync(fd) }
}

const CLAUDE_STATE_LIMIT = 8 * 1024 * 1024
const GLOBAL_STATE_KEYS = ['oauthAccount', 'userID', 'customApiKeyResponses', 'env', 'mcpServers']
const PROJECT_STATE_KEYS = ['mcpServers', 'enabledMcpjsonServers', 'disabledMcpjsonServers', 'mcpContextUris', 'allowedTools', 'hasTrustDialogAccepted', 'hasClaudeMdExternalIncludesApproved']
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical)
  if (object(v)) return Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])]))
  return v
}
function projectedClaudeFile(home: string, file: string, targets?: string[]): { ok: boolean; value: unknown } {
  const state = file === '.claude.json'
  const result = readClaudeFile(home, file, state ? CLAUDE_STATE_LIMIT : 65536)
  if (!result.ok) return { ok: false, value: null }
  if (result.text === null) return { ok: true, value: null }
  if (classifyClaudeConfig(result.text, state ? 'state' : 'settings') !== null) return { ok: false, value: null }
  try {
    const parsed: unknown = JSON.parse(result.text)
    if (!object(parsed)) return { ok: false, value: null }
    if (!state) return { ok: true, value: canonical(parsed) }
    const projection: Record<string, unknown> = {}
    for (const key of GLOBAL_STATE_KEYS) if (Object.hasOwn(parsed, key)) {
      const value = parsed[key]
      if (key === 'oauthAccount' && object(value)) {
        const account = { ...value }; delete account.profileFetchedAt; projection[key] = account
      } else projection[key] = value
    }
    if (targets && object(parsed.projects)) {
      const projects: unknown[] = []
      const candidates = new Set<string>()
      for (const target of targets) {
        const resolved = resolve(target)
        candidates.add(resolved)
        try { candidates.add(realpathSync.native(resolved)) } catch { /* unresolved target */ }
      }
      for (const target of candidates) {
        const entry = parsed.projects[target]
        if (!object(entry)) continue
        const selected: Record<string, unknown> = {}
        for (const key of PROJECT_STATE_KEYS) if (Object.hasOwn(entry, key)) selected[key] = entry[key]
        if (Object.keys(selected).length) projects.push(canonical(selected))
      }
      if (projects.length) projection.projects = projects.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    }
    return { ok: true, value: canonical(projection) }
  } catch { return { ok: false, value: null } }
}
export type ClaudeHomeParts = { home: string; env: string; settings: string; state_identity: string }
export function claudeHomeParts(env: NodeJS.ProcessEnv = process.env): ClaudeHomeParts | null {
  const home = homeDir(env)
  if (!home || !isAbsolute(home)) return null
  try {
    const stat = lstatSync(home)
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null
    try { const dir = lstatSync(join(home, '.claude')); if (!dir.isDirectory() || dir.isSymbolicLink()) return null }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null }
    const settings = projectedClaudeFile(home, '.claude/settings.json')
    const state = projectedClaudeFile(home, '.claude.json')
    if (!settings.ok || !state.ok) return null
    const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
    return { home: digest(home), env: digest(Object.entries(env).filter(([key]) => configEnv(key) || PROVIDER_ENV_NAME.test(key)).sort(([a], [b]) => a.localeCompare(b))), settings: digest(settings.value), state_identity: digest(state.value) }
  } catch { return null }
}

/** Fingerprint only the HOME inputs used by the Claude scope classifier. */
export function claudeHomeFingerprint(env: NodeJS.ProcessEnv = process.env): string | null {
  const parts = claudeHomeParts(env)
  return parts === null ? null : claudeHomePartsFingerprint(parts)
}

export function claudeHomePartsFingerprint(parts: ClaudeHomeParts): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

/** Fail closed unless the parent repository and default-profile launch can be inspected. */
export async function inspectQuotaLaunchScope(input: { provider: 'claude' | 'codex'; projectPath: string; worktreeRelativePath: string; config: BridgeConfig; env?: NodeJS.ProcessEnv; gitBudgetMs?: number }): Promise<{ commitSha: string; fingerprint: string } | null> {
  return inspectLaunchScope({ ...input, launchRelativePath: input.worktreeRelativePath }, 'scheduled_worktree')
}

/**
 * Night free-launch variant (D7). A scheduled duty launches in a worktree that
 * does not exist yet and is created from HEAD, so only its ancestors and the
 * HEAD tree are inspected. A free launch runs in a LIVE directory (the bound
 * project root or an existing subdirectory of it): that directory itself must
 * also carry no CLI-local configuration on disk, and on-disk
 * `.jerico/settings.json` is held to the same rule as the committed one.
 */
export async function inspectFreeLaunchQuotaScope(input: { provider: 'claude' | 'codex'; projectPath: string; launchRelativePath: string; config: BridgeConfig; env?: NodeJS.ProcessEnv; gitBudgetMs?: number }): Promise<{ commitSha: string; fingerprint: string } | null> {
  return inspectLaunchScope(input, 'free_launch')
}

function validJericoSettings(text: string, provider: 'claude' | 'codex'): boolean {
  try {
    const settings: unknown = JSON.parse(text)
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return false
    const obj = settings as Record<string, unknown>
    if (obj.agentPaths !== undefined) {
      if (!obj.agentPaths || typeof obj.agentPaths !== 'object' || Array.isArray(obj.agentPaths)) return false
      if ((obj.agentPaths as Record<string, unknown>)[provider] !== undefined) return false
    }
    if (obj.env !== undefined) {
      if (!obj.env || typeof obj.env !== 'object' || Array.isArray(obj.env)) return false
      for (const [key, value] of Object.entries(obj.env)) {
        if (typeof value !== 'string' || configEnv(key)) return false
      }
    }
    return true
  } catch { return false }
}

/**
 * CLI-local configuration each provider's own CLI reads from a project
 * directory. A provider is judged only by its own files: Claude Code never
 * reads `.codex/`, and Codex never reads `.claude/`, so one provider's files
 * cannot change the other's account, endpoint or profile selection. The
 * `.claude`, `.codex` and `.jerico` directories themselves are still refused as
 * symlinks for every provider, because a redirected directory hides what is
 * actually read.
 */
const PROVIDER_LOCAL_FILES: Record<'claude' | 'codex', readonly string[]> = {
  claude: ['.claude/settings.json', '.claude/settings.local.json'],
  codex: ['.codex/config.toml'],
}

/** Whether a HEAD-tree path is configuration this provider's CLI would read. */
function trackedConfigBlocks(path: string, provider: 'claude' | 'codex'): boolean {
  // A non-directory entry at a config root (file or symlink) is refused for every provider.
  if (path === '.jerico' || path === '.claude' || path === '.codex') return true
  if (provider === 'codex') return path.startsWith('.codex/')
  return path.startsWith('.claude/') && !(path.startsWith('.claude/skills/') || /\.md$/i.test(path) || path === '.claude/settings.json')
}

type ScopeReason =
  | 'project_path' | 'launch_path' | 'agent_path_override' | 'inherited_env' | 'home'
  | 'codex_home_config' | 'claude_home_config' | 'config_dir_symlink' | 'local_config'
  | 'launch_dir_symlink' | 'jerico_settings' | 'git' | 'not_repo_root' | 'tracked_config'
  | 'tracked_claude_settings' | 'tracked_jerico_settings' | 'head_changed'

async function inspectLaunchScope(input: { provider: 'claude' | 'codex'; projectPath: string; launchRelativePath: string; config: BridgeConfig; env?: NodeJS.ProcessEnv; gitBudgetMs?: number }, mode: 'scheduled_worktree' | 'free_launch'): Promise<{ commitSha: string; fingerprint: string } | null> {
  const fingerprint = createHash('sha256')
  const { provider, projectPath, launchRelativePath, config } = input
  const env = input.env ?? process.env
  // One daemon log line naming the failed check. `detail` is a path, an
  // environment variable NAME or a classifier reason; never a value.
  const refuse = (reason: ScopeReason, detail?: string): null => {
    console.warn('[daemon] usage.launch_scope.unverified', { provider, mode, reason, ...(detail === undefined ? {} : { detail }) })
    return null
  }
  if (!isAbsolute(projectPath) || isAbsolute(launchRelativePath)) return refuse('project_path')
  try { const root = lstatSync(projectPath); if (!root.isDirectory() || root.isSymbolicLink()) return refuse('project_path', projectPath) } catch { return refuse('project_path', projectPath) }
  const target = resolve(projectPath, launchRelativePath)
  const rel = relative(projectPath, target)
  if (rel.startsWith('..') || isAbsolute(rel)) return refuse('launch_path')
  // A scheduled worktree is always a fresh child; only a free launch may run
  // in the bound project root itself.
  if (!rel && mode !== 'free_launch') return refuse('launch_path')
  if (mode === 'free_launch') {
    try { const dir = lstatSync(target); if (!dir.isDirectory() || dir.isSymbolicLink()) return refuse('launch_path', target) } catch { return refuse('launch_path', target) }
  }
  if (config.agentPaths?.[provider]) return refuse('agent_path_override')
  // Provider credentials, alternate endpoints/homes and shell-level overrides
  // cannot be proven to match the background OAuth cache.
  for (const [key, value] of Object.entries(env)) {
    if (envKey(key) !== 'HOME' && configEnv(key) && value) return refuse('inherited_env', key)
  }
  const homePath = homeDir(env)
  if (!homePath || !isAbsolute(homePath)) return refuse('home')
  try { const home = lstatSync(homePath); if (!home.isDirectory() || home.isSymbolicLink()) return refuse('home') } catch { return refuse('home') }
  // An existing CLI configuration can alter profile/provider selection. Support
  // only the verified default case; unreadable files never become defaults.
  if (provider === 'codex') {
    const result = readCodexConfig(homePath)
    if (!result.ok) return refuse('codex_home_config', result.reason)
    fingerprint.update(result.fingerprint)
  }
  if (provider === 'claude') {
    try { const dir = lstatSync(join(homePath, '.claude')); if (!dir.isDirectory() || dir.isSymbolicLink()) return refuse('claude_home_config', '~/.claude') }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return refuse('claude_home_config', '~/.claude') }
  }
  if (provider === 'claude') for (const file of ['.claude/settings.json', '.claude.json']) {
    const result = projectedClaudeFile(homePath, file, [projectPath, target])
    if (!result.ok) return refuse('claude_home_config', `~/${file}`)
    fingerprint.update(JSON.stringify([file, result.value]))
  }
  // Worktree ancestors may already carry CLI-local configuration, or redirect
  // the path through a symlink. Treat either as unverified. Returns the failed
  // check, or null when the directory is clean for this provider.
  const directoryProblem = (current: string): [ScopeReason, string] | null => {
    for (const dir of ['.claude', '.codex', '.jerico']) {
      const path = join(current, dir)
      try { if (lstatSync(path).isSymbolicLink()) return ['config_dir_symlink', path] } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return ['config_dir_symlink', path] }
    }
    for (const file of PROVIDER_LOCAL_FILES[provider]) {
      const path = join(current, file)
      if (provider === 'claude' && file === '.claude/settings.json') {
        const result = readClaudeFile(current, file)
        if (!result.ok || result.text !== null && classifyClaudeConfig(result.text) !== null) return ['local_config', path]
        fingerprint.update(JSON.stringify([current, file, result.text]))
      } else {
        try { lstatSync(path); return ['local_config', path] } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return ['local_config', path] }
      }
    }
    return null
  }
  let current = projectPath
  const parts = launchPathComponents(rel)
  for (let i = 0; i < parts.length; i++) {
    const problem = directoryProblem(current)
    if (problem) return refuse(...problem)
    current = join(current, parts[i]!)
    try { if (lstatSync(current).isSymbolicLink()) return refuse('launch_dir_symlink', current) } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return refuse('launch_dir_symlink', current) }
  }
  if (mode === 'free_launch') {
    // The live launch directory is read by the CLI as-is, not recreated from HEAD.
    const problem = directoryProblem(target)
    if (problem) return refuse(...problem)
    const local = join(target, '.jerico', 'settings.json')
    try {
      const stat = lstatSync(local)
      if (!stat.isFile() || stat.size > 65536 || !validJericoSettings(readFileSync(local, 'utf8'), provider)) return refuse('jerico_settings', local)
    } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return refuse('jerico_settings', local) }
    fingerprint.update('free_launch')
  }
  const deadline = performance.now() + (input.gitBudgetMs ?? 1200)
  type GitResult = { ok: true; stdout: string } | { ok: false; detail: string }
  const git = async (...args: string[]): Promise<GitResult> => {
    const timeout = Math.floor(deadline - performance.now())
    if (timeout <= 0) return { ok: false, detail: 'git:timeout' }
    try {
      const { stdout } = await execFileAsync('git', args, { cwd: projectPath, encoding: 'utf8', timeout, maxBuffer: 65536, env: { ...env, GIT_OPTIONAL_LOCKS: '0' } })
      return { ok: true, stdout }
    } catch (error) {
      const failure = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null; code?: string | number }
      if (failure.killed) return { ok: false, detail: 'git:timeout' }
      if (failure.signal) return { ok: false, detail: `git:signal:${failure.signal}` }
      if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { ok: false, detail: 'git:maxbuffer' }
      if (typeof failure.code === 'number') return { ok: false, detail: `git:exit:${failure.code}` }
      return { ok: false, detail: `git:spawn:${failure.code ?? 'unknown'}` }
    }
  }
  // Git failure detail format: <stable command label>: git:<cause>[:<code>].
  // Labels omit dynamic arguments such as commit IDs.
  const top = await git('rev-parse', '--show-toplevel')
  if (!top.ok) return refuse('git', `rev-parse --show-toplevel: ${top.detail}`)
  try { if (!sameRepoRoot(top.stdout.trim(), projectPath)) return refuse('not_repo_root', projectPath) } catch { return refuse('not_repo_root', projectPath) }
  const headResult = await git('rev-parse', '--verify', 'HEAD^{commit}')
  if (!headResult.ok) return refuse('git', `rev-parse HEAD: ${headResult.detail}`)
  const head = headResult.stdout
  if (!/^[0-9a-f]{40,64}\s*$/.test(head)) return refuse('git', 'rev-parse HEAD')
  const paths = ['.jerico', '.claude', '.codex']
  const listing = await git('ls-tree', '-r', '--name-only', head.trim(), '--', ...paths)
  if (!listing.ok) return refuse('git', `ls-tree: ${listing.detail}`)
  const present = listing.stdout.split('\n').filter(Boolean)
  const tracked = present.find(path => trackedConfigBlocks(path, provider))
  if (tracked !== undefined) return refuse('tracked_config', tracked)
  if (provider === 'claude' && present.includes('.claude/settings.json')) {
    const entry = await git('ls-tree', head.trim(), '--', '.claude/settings.json')
    if (!entry.ok) return refuse('tracked_claude_settings', `ls-tree .claude/settings.json: ${entry.detail}`)
    if (!/^100644 blob [0-9a-f]+\t\.claude\/settings\.json\s*$/.test(entry.stdout)) return refuse('tracked_claude_settings', '.claude/settings.json')
    const content = await git('show', `${head.trim()}:.claude/settings.json`)
    if (!content.ok) return refuse('git', `show .claude/settings.json: ${content.detail}`)
    const classified = classifyClaudeConfig(content.stdout)
    if (classified !== null) return refuse('tracked_claude_settings', `.claude/settings.json: ${classified}`)
    fingerprint.update(content.stdout)
  }
  if (present.includes('.jerico/settings.json')) {
    const result = await git('show', `${head.trim()}:.jerico/settings.json`)
    if (!result.ok) return refuse('tracked_jerico_settings', `show .jerico/settings.json: ${result.detail}`)
    if (!validJericoSettings(result.stdout, provider)) return refuse('tracked_jerico_settings', '.jerico/settings.json')
  }
  // Refuse a changed HEAD during inspection. This is a point-in-time check,
  // not a reservation against a subsequent repository or account change.
  const final = await git('rev-parse', '--verify', 'HEAD^{commit}')
  if (!final.ok) return refuse('head_changed', `rev-parse HEAD (final): ${final.detail}`)
  if (final.stdout.trim() !== head.trim()) return refuse('head_changed')
  return { commitSha: head.trim(), fingerprint: fingerprint.update(head.trim()).digest('hex') }
}

export async function verifyQuotaLaunchScope(input: Parameters<typeof inspectQuotaLaunchScope>[0]): Promise<string | null> {
  return (await inspectQuotaLaunchScope(input))?.commitSha ?? null
}
