import fs from 'fs'
import path from 'path'
import os from 'os'
import {
  consentSatisfied,
  CURRENT_CONSENT_VERSION,
  validateDaemonEndpoint,
  type EndpointRejection,
} from '@jerico/shared'
import { getActiveProfile, getConfigPath, getLegacyConfigPath } from './profile.js'
import { getToken, getTokenStorePlatform, type TokenResult } from './token-store.js'
import { EXIT_CONFIG_ERROR, EXIT_TEMPORARY_FAILURE } from './supervisor/decision.js'
import { shouldPersistPlaintextToken } from '@jerico/shared/windows-token'
import { writeSettingsFile, readSettingsFile } from '@jerico/shared/settings-file'

export { consentSatisfied, CURRENT_CONSENT_VERSION } from '@jerico/shared'
export type { EndpointRejection } from '@jerico/shared'

export interface BridgeConfig {
  server: string
  token: string
  name: string
  /** Global agent binary path overrides (key = agentKey, value = absolute path) */
  agentPaths?: Record<string, string>
  /** Per-project local path overrides (key = projectId, value = absolute path on this machine) */
  projectPaths?: Record<string, string>
  projectPathSources?: Record<string, 'cli' | 'auto'>
  /** Claude API tier — free | pro | max_5x | max_20x */
  claudeTier?: string
  /** Operator override for the machine's active panel cap; clamped by resolveActivePanelCap. */
  maxActivePanels?: number
  /** npm dist-tag channel for self-update (default 'latest').
   *  Persisted via mergeSettings / saveConfig. */
  updateChannel?: string
  /** Owner-approved profile-local development channel; absent means off. */
  dutyNativeChannel?: 'development'
  /** Owner-controlled, explicitly selected protected-input transport. */
  dutyProtectedInput?: 'protected_input_v1'
  /** Explicit owner-profile opt-in for the first-party hook transport. */
  dutyHookRewake?: 'hook_rewake_v1'
  /** Owner-controlled opt-in for the manual Pi terminal. */
  piManualPilot?: boolean
  /** Owner-controlled switch for Pi workers and project orchestrators. */
  piGoverned?: boolean
  /** Capability + data-access consent version. Present iff user acknowledged the disclosure. */
  consentVersion?: typeof CURRENT_CONSENT_VERSION
  /** Set when `server` breaks the endpoint contract (#571). The value is still
   *  carried, so a caller that only wants to DISPLAY it can, but nothing may
   *  dial it: `startDaemonConnection()` refuses, and `start` idles instead. */
  endpointRejection?: EndpointRejection
}

/** Project-level settings from .jerico/settings.json in cwd */
export interface ProjectSettings {
  /** Override agent binary paths (key = agentKey, value = absolute path) */
  agentPaths?: Record<string, string>
  /** Override the agent binary to prefer in this project */
  preferredAgent?: string
  /** Shell hooks — see lifecycle hooks (ISSUE 7) */
  hooks?: Record<string, string>
  /** Additional env vars injected into spawned agents in this project */
  env?: Record<string, string>
}

function parseStringRecord(obj: Record<string, unknown>, key: string): Record<string, string> | undefined {
  const val = obj[key]
  if (!val || typeof val !== 'object' || Array.isArray(val)) return undefined
  return Object.fromEntries(
    Object.entries(val as Record<string, unknown>).filter(([, v]) => typeof v === 'string') as [string, string][]
  )
}

const CONFIG_PATH = path.join(os.homedir(), '.bridge', 'config.json')

// Re-export so existing callers that import getConfigPath from config.ts keep working.
export { getConfigPath }

/**
 * Which settings.json this process reads.
 *
 * Prefer the profile/default ~/.jerico path. Only fall back to legacy
 * ~/.bridge/config.json for prod (no profile); when BRIDGE_PROFILE is set, a
 * missing profile config is a hard error.
 */
function resolveConfigPath(): string {
  const activeConfigPath = getConfigPath()
  const hasProfile = !!process.env.BRIDGE_PROFILE
  if (fs.existsSync(activeConfigPath) || hasProfile) return activeConfigPath
  return process.platform === 'win32' ? getLegacyConfigPath() : CONFIG_PATH
}

/**
 * Rewrite stale server URLs to the canonical lcars CF Worker endpoint.
 *
 * Users with old config files containing sslip.io or direct-IP URLs auto-migrate
 * to the Cloudflare Worker, gaining WSS encryption + edge proxy for free.
 *
 * The endpoint contract (#571) is applied to the result of this, never to the
 * input: two of the stale shapes are plaintext to a remote host, which the
 * contract refuses — judging before the rewrite would refuse a config the
 * daemon is about to fix by itself.
 */
const STALE_URL_PATTERNS = [
  /23-88-110-113\.sslip\.io/i,
  /23\.88\.110\.113:443\/ws\/daemon$/,
  /23\.88\.110\.113:3100\/ws\/daemon$/,
]
const CANONICAL_SERVER = 'wss://lcars.jerico.appnova.io/ws/daemon'

function migrateStaleServerUrl(server: string): string | null {
  if (!server || !STALE_URL_PATTERNS.some((re) => re.test(server))) return null
  return CANONICAL_SERVER
}

/**
 * Judge the configured endpoint without loading (or exiting on) anything else.
 *
 * `start` needs the verdict before it decides whether to open a socket, and it
 * must not inherit loadConfig()'s process.exit(1) paths to get it — under
 * launchd's `KeepAlive { SuccessfulExit false }` a non-zero exit is a job that
 * respawns every 30 seconds, forever, with no UI to say why.
 *
 * A missing, unreadable or server-less config returns null: those are
 * pre-existing conditions with their own handling, and labelling them
 * "endpoint rejected" would put a wrong reason on the tray.
 *
 * `configPath` is injectable so this is testable against a temp file rather
 * than the caller's real profile.
 */
export function getDaemonEndpointRejection(configPath?: string): EndpointRejection | null {
  const target = configPath ?? resolveConfigPath()
  let obj: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(target, 'utf-8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    obj = parsed as Record<string, unknown>
  } catch {
    return null
  }
  const raw = typeof obj['server'] === 'string' ? obj['server'] : ''
  if (!raw) return null
  const server = migrateStaleServerUrl(raw) ?? raw
  const result = validateDaemonEndpoint(server)
  if (result.ok) return null
  const { ok: _ok, ...rejection } = result
  void _ok
  return rejection
}

/**
 * The command that actually repairs a refused endpoint, profile included.
 *
 * Every surface that names a remedy uses this one string. The first version of
 * this fix printed "bridge-agent auth", which does not work: with an invalid
 * value already on disk, plain `auth` exits 1 before it writes anything. Only
 * an explicit `--daemon-server` can replace it.
 */
export function endpointRepairCommand(): string {
  const profile = process.env['BRIDGE_PROFILE']
  const prefix = profile ? `bridge-agent --profile ${profile}` : 'bridge-agent'
  return `${prefix} auth --daemon-server wss://<host>/ws/daemon`
}

/**
 * The only supported way to turn the configured endpoint into an HTTP origin.
 *
 * Three call sites used to each re-derive this from `config.server` with their
 * own copy of the same regex, and none of them asked whether the endpoint was
 * usable — so a refused endpoint still received `Authorization: Bearer <token>`
 * through `cleanup-orphans` and `link-project`, which is the exact sentence
 * this change exists to prevent (#571 review B1).
 *
 * Returns null when there is no usable endpoint. A caller cannot obtain an
 * origin it could then send the token to; it has to handle the null.
 */
export function getServerHttpOrigin(config: BridgeConfig): string | null {
  if (config.endpointRejection || !config.server) return null
  // Re-judged here, not merely trusted. `loadConfig()` attaches the rejection
  // and empties `server`, but this helper must hold even for a config assembled
  // some other way — and a single deleted line in loadConfig must not silently
  // reopen the leak this function exists to close.
  if (!validateDaemonEndpoint(config.server).ok) return null
  return config.server
    .replace(/^wss?:/, (m) => (m === 'wss:' ? 'https:' : 'http:'))
    .replace(/\/ws(\/.*)?$/, '')
}

/**
 * May this config be dialed, and if not, why not?
 *
 * The socket guard's decision, as a function, so it can be tested without a
 * token, a Keychain or a network. Like getServerHttpOrigin it re-judges rather
 * than trusting `endpointRejection` to have been attached.
 */
export function endpointDialRefusal(config: BridgeConfig): EndpointRejection | null {
  if (config.endpointRejection) return config.endpointRejection
  const result = validateDaemonEndpoint(config.server)
  if (result.ok) return null
  const { ok: _ok, ...rejection } = result
  void _ok
  return rejection
}

/** Native opt-in is accepted only from an owner-controlled profile settings path. */
function ownerControlledProfileSettings(configPath: string): boolean {
  if (path.resolve(configPath) !== path.resolve(getConfigPath()) || typeof process.getuid !== 'function') return false
  const home = path.resolve(process.env['HOME'] || os.homedir())
  const target = path.resolve(configPath)
  if (!target.startsWith(home + path.sep)) return false
  let current = target
  try {
    for (;;) {
      const stat = fs.lstatSync(current)
      if (stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0) return false
      if (current === target ? !stat.isFile() : !stat.isDirectory()) return false
      if (current === home) return true
      const parent = path.dirname(current)
      if (parent === current || !parent.startsWith(home)) return false
      current = parent
    }
  } catch { return false }
}

/**
 * Exit code for a failed config/token load. POSIX keeps 1 (byte-identical). On
 * Windows a supervisor distinguishes a config/token-store error (78: stop, do not
 * restart-loop) from a transient token-store failure (75: restart with backoff).
 */
export function configFailureExitCode(tokenStatus?: string): number {
  if (process.platform !== 'win32') return 1
  return tokenStatus === 'unavailable' || tokenStatus === 'io_error' ? EXIT_TEMPORARY_FAILURE : EXIT_CONFIG_ERROR
}

export function loadConfig(opts?: { preloadedToken?: TokenResult }): BridgeConfig {
  const configPath = resolveConfigPath()
  if (!fs.existsSync(configPath)) {
    const hint = process.env.BRIDGE_PROFILE
      ? `bridge-agent --profile ${process.env.BRIDGE_PROFILE} auth`
      : 'bridge-agent auth'
    console.error(`[bridge] Config not found. Run: ${hint}`)
    process.exit(configFailureExitCode())
  }
  const raw = fs.readFileSync(configPath, 'utf-8')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    console.error('[bridge] Invalid config file at', configPath)
    process.exit(configFailureExitCode())
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    console.error('[bridge] Config must be a JSON object. Run: bridge-agent auth')
    process.exit(configFailureExitCode())
  }
  const obj = parsed as Record<string, unknown>
  let server = typeof obj['server'] === 'string' ? obj['server'] : ''
  // Reuse a token already resolved by the startup gate so connecting does not
  // repeat a full Keychain lookup (which can take 43 s when locked).
  const tokenResult = opts?.preloadedToken ?? getToken()
  const token = tokenResult.token ?? ''
  const name   = typeof obj['name']   === 'string' ? obj['name']   : 'bridge-agent'
  if (tokenResult.source !== 'none') {
    console.log(JSON.stringify({ ts: Date.now(), level: 'info', event: 'config.token_source', source: tokenResult.source, found: tokenResult.found }))
  }

  // One-time auto-migration of stale server URLs — the corrected config is
  // saved back. See migrateStaleServerUrl().
  const migrated = migrateStaleServerUrl(server)
  if (migrated) {
    console.warn('[daemon] config.url_migration: migrating stale URL to canonical endpoint')
    server = migrated
    obj['server'] = server
    try {
      const latest = readSettingsFile(configPath)
      const latestServer = typeof latest['server'] === 'string' ? latest['server'] : ''
      const latestMigration = migrateStaleServerUrl(latestServer)
      if (latestMigration) {
        latest['server'] = latestMigration
        server = latestMigration
        if ('token' in latest && !shouldPersistPlaintextToken({ configPath: getConfigPath(), name: getActiveProfile() })) delete latest['token']
        writeSettingsFile(configPath, latest)
      } else if (latestServer) {
        server = latestServer
      }
    } catch {
      console.warn('[daemon] config.url_migration: failed to save migrated config')
    }
  }
  if (!server || !token) {
    if (tokenResult.status && tokenResult.status !== 'found' && tokenResult.status !== 'missing') {
      if (getTokenStorePlatform() === 'win32') {
        console.error(`[bridge] Windows token store: ${tokenResult.status}. Restore DPAPI access or run: bridge-agent auth`)
      } else {
        console.error(`[bridge] macOS Keychain is unavailable (${tokenResult.status}). Unlock your login keychain and try again.`)
      }
    } else {
      console.error('[bridge] Config missing server or token. Run: bridge-agent auth')
    }
    process.exit(configFailureExitCode(tokenResult.status))
  }
  const config: BridgeConfig = { server, token, name }

  // #571 read side: the writer has always validated this value; now the reader
  // does too. Deliberately NOT a process.exit — see getDaemonEndpointRejection.
  const endpointResult = validateDaemonEndpoint(server)
  if (!endpointResult.ok) {
    const { ok: _ok, ...rejection } = endpointResult
    void _ok
    config.endpointRejection = rejection
    // The value is REMOVED, not merely flagged. Flagging it left every caller
    // free to build an origin out of it and send the token there — which two
    // commands did (#571 review B1). The redacted copy on the rejection is what
    // diagnostics use; `server` being empty is what makes the leak unreachable
    // even from a caller that never heard of `endpointRejection`.
    config.server = ''
    console.error(JSON.stringify({
      ts: Date.now(),
      level: 'error',
      event: 'config.endpoint_rejected',
      code: rejection.code,
      reason: rejection.reason,
      server: '[redacted]',
      configPath,
      remedy: endpointRepairCommand(),
    }))
  }

  const agentPaths   = parseStringRecord(obj, 'agentPaths')
  const projectPaths = parseStringRecord(obj, 'projectPaths')
  if (agentPaths)   config.agentPaths   = agentPaths
  // Normalize stale agent key overrides from pre-migration config
  if (config.agentPaths?.['gemini'] && !config.agentPaths['agy']) {
    config.agentPaths['agy'] = config.agentPaths['gemini']
    delete config.agentPaths['gemini']
  }
  if (projectPaths) config.projectPaths = projectPaths
  const projectPathSources = parseStringRecord(obj, 'projectPathSources') as Record<string, 'cli' | 'auto'> | undefined
  if (projectPathSources) config.projectPathSources = projectPathSources
  if (typeof obj['claudeTier'] === 'string') config.claudeTier = obj['claudeTier'] as string
  if (typeof obj['maxActivePanels'] === 'number' && Number.isFinite(obj['maxActivePanels'])) {
    config.maxActivePanels = obj['maxActivePanels']
  }
  if (typeof obj['updateChannel'] === 'string') config.updateChannel = obj['updateChannel'] as string
  if (obj['dutyNativeChannel'] === 'development' && ownerControlledProfileSettings(configPath)) config.dutyNativeChannel = 'development'
  if (obj['dutyProtectedInput'] === 'protected_input_v1' && ownerControlledProfileSettings(configPath)) config.dutyProtectedInput = 'protected_input_v1'
  if (obj['dutyHookRewake'] === 'hook_rewake_v1' && ownerControlledProfileSettings(configPath)) config.dutyHookRewake = 'hook_rewake_v1'
  if (obj['piManualPilot'] === true && ownerControlledProfileSettings(configPath)) config.piManualPilot = true
  if (obj['piGoverned'] === true && ownerControlledProfileSettings(configPath)) config.piGoverned = true
  if (consentSatisfied(obj['consentVersion'], CURRENT_CONSENT_VERSION)) {
    config.consentVersion = CURRENT_CONSENT_VERSION
  }
  return config
}

export function saveConfig(config: BridgeConfig): void {
  const configPath = getConfigPath()
  // Strip token from config before writing — Keychain (or file fallback) is source of truth
  const { token: _, tokenStripped, ...safeFields } = config as BridgeConfig & { tokenStripped?: string }
  const safeConfig: Record<string, unknown> = safeFields
  void _
  void tokenStripped
  let previous: Record<string, unknown> = {}
  try { previous = readSettingsFile(configPath) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  if (typeof previous['token'] === 'string' && shouldPersistPlaintextToken({ configPath, name: getActiveProfile() })) {
    safeConfig['token'] = previous['token']
  }
  // A caller that omits the cap must not erase an operator's existing override.
  if (safeConfig['maxActivePanels'] === undefined && previous['maxActivePanels'] !== undefined) {
    safeConfig['maxActivePanels'] = previous['maxActivePanels']
  }
  if (safeConfig['dutyNativeChannel'] === undefined && previous['dutyNativeChannel'] !== undefined) {
    safeConfig['dutyNativeChannel'] = previous['dutyNativeChannel']
  }
  if (safeConfig['dutyProtectedInput'] === undefined && previous['dutyProtectedInput'] !== undefined) safeConfig['dutyProtectedInput'] = previous['dutyProtectedInput']
  if (safeConfig['dutyHookRewake'] === undefined && previous['dutyHookRewake'] !== undefined) safeConfig['dutyHookRewake'] = previous['dutyHookRewake']
  if (safeConfig['piManualPilot'] === undefined && previous['piManualPilot'] !== undefined) safeConfig['piManualPilot'] = previous['piManualPilot']
  if (safeConfig['piGoverned'] === undefined && previous['piGoverned'] !== undefined) safeConfig['piGoverned'] = previous['piGoverned']
  writeSettingsFile(configPath, safeConfig)
}

export function mergeSettings(patch: Record<string, unknown>): void {
  const configPath = getConfigPath()
  let existing: Record<string, unknown> = {}
  try { existing = readSettingsFile(configPath) } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
  }
  // A settings patch cannot supply a credential. An existing Windows legacy
  // copy stays until the profile's DPAPI sidecar decrypts successfully.
  const { token: _, ...safePatch } = patch
  void _
  const merged = { ...existing, ...safePatch }
  if ('token' in existing && !shouldPersistPlaintextToken({ configPath, name: getActiveProfile() })) delete merged['token']
  writeSettingsFile(configPath, merged)
}

/**
 * Load project-level settings from .jerico/settings.json in the given directory (or cwd).
 * Returns empty object if the file does not exist or fails to parse.
 */
export function loadProjectSettings(cwd?: string): ProjectSettings {
  const settingsPath = path.join(cwd ?? process.cwd(), '.jerico', 'settings.json')
  if (!fs.existsSync(settingsPath)) return {}
  try {
    const raw = fs.readFileSync(settingsPath, 'utf-8')
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const obj = parsed as Record<string, unknown>
    const result: ProjectSettings = {}
    if (typeof obj['preferredAgent'] === 'string') result.preferredAgent = obj['preferredAgent']
    const hooks      = parseStringRecord(obj, 'hooks')
    const env        = parseStringRecord(obj, 'env')
    const agentPaths = parseStringRecord(obj, 'agentPaths')
    if (hooks)      result.hooks      = hooks
    if (env)        result.env        = env
    if (agentPaths) result.agentPaths = agentPaths
    // Normalize stale agent key overrides from pre-migration config
    if (result.agentPaths?.['gemini'] && !result.agentPaths['agy']) {
      result.agentPaths['agy'] = result.agentPaths['gemini']
      delete result.agentPaths['gemini']
    }
    return result
  } catch {
    console.warn('[bridge] Failed to parse .jerico/settings.json, ignoring')
    return {}
  }
}
