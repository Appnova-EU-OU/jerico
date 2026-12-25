import { checkProfileAdmission } from './profile-admission.ts'
/**
 * Desktop-side mirror of packages/daemon/src/profile.ts.
 * Reads BRIDGE_PROFILE at call time (not module load) so the env var
 * set in main() before app.whenReady() is always visible.
 */
import { homedir } from 'node:os'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { shouldPersistPlaintextToken } from '@jerico/shared/windows-token'
import { writeSettingsFile } from '@jerico/shared/settings-file'

function profileHome(): string {
  return process.env.HOME || homedir()
}

/** Keep the admission scan and all profile artifacts under the same root. */
function bridgeHome(): string {
  return profileHome()
}

function jericoDir(): string {
  return path.join(profileHome(), '.jerico')
}

const SAFE_PROFILE_RE = /^[a-zA-Z0-9-]+$/

export class EndpointConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EndpointConfigurationError'
  }
}

function activeProfile(): string | undefined {
  const p = process.env['BRIDGE_PROFILE'] || undefined
  if (p !== undefined && !SAFE_PROFILE_RE.test(p)) {
    throw new EndpointConfigurationError(
      `Profile "${p}" contains unsafe characters. Use only letters, numbers, and hyphens.`,
    )
  }
  try { return checkProfileAdmission(p, profileHome()) }
  catch (err) { throw new EndpointConfigurationError(err instanceof Error ? err.message : String(err)) }
}

export function getConfigPath(): string {
  const p = activeProfile()
  if (!p) return path.join(jericoDir(), 'settings.json')
  return path.join(jericoDir(), 'profiles', p, 'settings.json')
}

export type SupervisorStop = 'config_error' | 'transient_exhausted' | 'crash_loop'

/**
 * Profile-scoped reason the supervisor stopped restarting the daemon, readable even after the daemon
 * has exited. Only a stop the supervisor itself decided counts: a running supervisor with no child
 * and a persisted `stop/config_error` or `give_up/{transient_exhausted,crash_loop}` verdict.
 */
export function readSupervisorStop(): SupervisorStop | null {
  try {
    const file = path.join(path.dirname(getConfigPath()), 'supervisor.json')
    const state = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      desired?: string
      childPid?: number | null
      lastDecision?: { kind?: string; reason?: string } | null
    } | null
    if (state?.desired !== 'running' || state.childPid !== null) return null
    const { kind, reason } = state.lastDecision ?? {}
    if (kind === 'stop' && reason === 'config_error') return 'config_error'
    if (kind === 'give_up' && (reason === 'transient_exhausted' || reason === 'crash_loop')) return reason
    return null
  } catch {
    return null
  }
}

/** supervisor.json and its stop marker live next to the profile's settings (mirror of daemon profile.ts). */
export function getSupervisorStatePath(): string {
  return path.join(path.dirname(getConfigPath()), 'supervisor.json')
}
export function getSupervisorStopPath(): string {
  return path.join(path.dirname(getConfigPath()), 'supervisor.stop')
}

/** The fields the reconcile trigger needs; null for a missing, unreadable or malformed file. */
export function readSupervisorFile(): { pid: number; desired: string; childPid: number | null; lastDecision: { kind?: string } | null } | null {
  try {
    const state = JSON.parse(fs.readFileSync(getSupervisorStatePath(), 'utf8')) as Record<string, unknown> | null
    if (!state || typeof state !== 'object' || !Number.isSafeInteger(state['pid']) || (state['pid'] as number) <= 0 || typeof state['desired'] !== 'string') return null
    const decision = state['lastDecision']
    return {
      pid: state['pid'] as number,
      desired: state['desired'],
      childPid: typeof state['childPid'] === 'number' ? state['childPid'] : null,
      lastDecision: decision && typeof decision === 'object' ? { kind: typeof (decision as { kind?: unknown }).kind === 'string' ? (decision as { kind: string }).kind : undefined } : null,
    }
  } catch {
    return null
  }
}

/** Profile-scoped supervisor result, readable even after the daemon has exited. */
export function readSupervisorCrashLoop(): boolean {
  return readSupervisorStop() === 'crash_loop'
}

/** Marker for "the first-launch intro has already played". Profile-scoped like
 *  everything else here, so a dev profile gets its own first launch and does
 *  not consume the prod one. */
export function getIntroSeenPath(): string {
  const p = activeProfile()
  if (!p) return path.join(jericoDir(), 'intro-seen')
  return path.join(jericoDir(), 'profiles', p, 'intro-seen')
}

/** The pre-profile config belongs to the unnamed profile. */
export function getLegacyConfigPath(): string {
  return path.join(bridgeHome(), '.bridge', 'config.json')
}

export function getKeychainAccount(): string {
  const profile = activeProfile()
  return profile === 'default' ? 'profile:default' : (profile ?? 'default')
}

export function getPlistName(): string {
  const p = activeProfile()
  return p ? `com.jerico.bridge-agent.${p}.plist` : 'com.jerico.bridge-agent.plist'
}

/** File name of the daemon binary shipped in the app's resources. */
export function bundledDaemonName(): string {
  return process.platform === 'win32' ? 'bridge-agent.exe' : 'bridge-agent'
}

/**
 * Has the daemon's login service been registered on this machine?
 *
 * macOS: the LaunchAgent plist exists. Windows has no registration at all — the
 * daemon is a plain process the app starts on every launch, and the app itself
 * is the login item (docs/specs/windows-desktop.md D3) — so there is nothing
 * that could be missing.
 */
export function isLoginServiceRegistered(): boolean {
  if (process.platform === 'win32') return true
  return fs.existsSync(path.join(profileHome(), 'Library', 'LaunchAgents', getPlistName()))
}

/** Health port. Must stay byte-for-byte in step with the daemon's own
 *  getHealthPort() (packages/daemon/src/profile.ts) — see the comment there for
 *  why every profile past `dev` gets its own port instead of sharing 3102. */
export function getHealthPort(): number {
  const explicit = process.env['HEALTH_PORT']
  if (explicit) {
    const n = parseInt(explicit, 10)
    if (Number.isFinite(n)) return n
  }
  const p = activeProfile()
  if (!p) return 3101
  if (p === 'dev') return 3102
  let h = 0x811c9dc5
  const hashed = process.platform === 'win32' ? p.toLowerCase() : p // NTFS: ZZR1 and zzr1 are one profile
  for (let i = 0; i < hashed.length; i++) {
    h ^= hashed.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return 3103 + (h % 97)
}

/** The profile this app instance belongs to, as the daemon reports it in
 *  /health. `null` is the unnamed prod profile. */
export function getProfileName(): string | null {
  return activeProfile() ?? null
}

export function getAuthFailedFlagPath(): string {
  const p = activeProfile()
  const filename = p ? `auth-failed-${p}` : 'auth-failed'
  return path.join(bridgeHome(), '.bridge', filename)
}

/** Rejected-endpoint flag (mirror of daemon profile.ts):
 *  ~/.bridge/endpoint-rejected[-<profile>].
 *
 *  It exists to be READ: a daemon that refuses its endpoint is otherwise
 *  indistinguishable from one that is merely down, and this file is the durable
 *  signal that survives the daemon not answering at all. */
export function getEndpointRejectedFlagPath(): string {
  const p = activeProfile()
  const filename = p ? `endpoint-rejected-${p}` : 'endpoint-rejected'
  return path.join(bridgeHome(), '.bridge', filename)
}

/** What the daemon wrote in that flag, as far as it can be trusted. Absent
 *  file, unreadable file or missing fields all mean "no named fault" rather
 *  than a guess. */
export function readEndpointRejectedFlag(): { reason: string; remedy: string | null } | null {
  try {
    const raw = fs.readFileSync(getEndpointRejectedFlagPath(), 'utf-8')
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const rec = parsed as Record<string, unknown>
    const reason = typeof rec['reason'] === 'string' ? rec['reason'].trim() : ''
    if (!reason) return null
    const remedy = typeof rec['remedy'] === 'string' && rec['remedy'].trim() ? rec['remedy'].trim() : null
    return { reason, remedy }
  } catch {
    return null
  }
}

/** Daemon lock file (mirror of daemon profile.ts): ~/.bridge/daemon.lock or
 *  ~/.bridge/<p>.daemon.lock. Holds the 0600 shutdownToken used to authenticate
 *  the /shutdown + /reconnect RPCs on the daemon health server. */
export function getLockPath(): string {
  const p = activeProfile()
  const filename = p ? `${p}.daemon.lock` : 'daemon.lock'
  return path.join(bridgeHome(), '.bridge', filename)
}

export interface ServerConfig {
  /** WS URL written into the daemon settings (server field) */
  wsUrl: string
  /** Host/port/protocol for the token-validate HTTP request */
  validateHost: string
  validatePort: number
  validateSecure: boolean
  /** Base HTTP(S) URL passed to bridge-agent auth. */
  authServerUrl: string
  /** Browser page where the user generates a daemon token */
  connectPageUrl: string
}

/** Browser destinations exposed by the tray surface. They are derived from
 * the same resolved endpoint contract the daemon/auth flows consume, so a
 * named profile can never silently inherit a production browser URL. */
export interface WebEndpointConfig {
  homeUrl: string
  connectPageUrl: string
  privacyUrl: string
  serverHost: string
}

const PROD_SERVER_CONFIG: ServerConfig = {
  wsUrl: 'wss://lcars.jerico.appnova.io/ws/daemon',
  validateHost: 'lcars.jerico.appnova.io',
  validatePort: 443,
  validateSecure: true,
  authServerUrl: 'https://lcars.jerico.appnova.io',
  connectPageUrl: 'https://jerico.appnova.io/connect',
}

const DEV_SERVER_CONFIG: ServerConfig = {
  wsUrl: 'ws://localhost:3100/ws/daemon',
  validateHost: 'localhost',
  validatePort: 3100,
  validateSecure: false,
  authServerUrl: 'http://localhost:3100',
  connectPageUrl: 'http://localhost:5174/connect',
}

function isLoopback(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1'
}

function parseEndpoint(
  value: unknown,
  field: string,
  secureProtocol: 'wss:' | 'https:',
  localProtocol: 'ws:' | 'http:',
): URL {
  if (typeof value !== 'string' || !value.trim()) {
    throw new EndpointConfigurationError(`Named profile settings must include a non-empty "${field}" URL.`)
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new EndpointConfigurationError(`Named profile setting "${field}" is not a valid URL.`)
  }
  if (url.username || url.password) {
    throw new EndpointConfigurationError(`Named profile setting "${field}" must not contain credentials.`)
  }
  if (url.protocol !== secureProtocol && url.protocol !== localProtocol) {
    throw new EndpointConfigurationError(
      `Named profile setting "${field}" must use ${secureProtocol} (or ${localProtocol} on localhost).`,
    )
  }
  if (url.protocol === localProtocol && !isLoopback(url.hostname)) {
    throw new EndpointConfigurationError(
      `Named profile setting "${field}" may use ${localProtocol} only with a loopback host.`,
    )
  }
  return url
}

function writeMigratedSettings(profile: string, configPath: string, settings: Record<string, unknown>): void {
  try {
    if ('token' in settings && !shouldPersistPlaintextToken({ configPath, name: profile })) delete settings['token']
    writeSettingsFile(configPath, settings)
  } catch (err) {
    throw new EndpointConfigurationError(
      `Could not persist migrated endpoint settings at ${configPath}: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

function legacyEndpointUpgrade(
  profile: string,
  configPath: string,
  settings: Record<string, unknown>,
): Record<string, unknown> {
  const hasAuth = settings['authServer'] !== undefined
  const hasConnect = settings['connectPage'] !== undefined
  if (hasAuth || hasConnect) return settings

  const ws = parseEndpoint(settings['server'], 'server', 'wss:', 'ws:')
  if (ws.pathname !== '/ws/daemon' || ws.search || ws.hash) {
    throw new EndpointConfigurationError('Named profile setting "server" must end at /ws/daemon.')
  }

  let authServer: string
  let connectPage: string
  if (ws.toString() === PROD_SERVER_CONFIG.wsUrl) {
    authServer = PROD_SERVER_CONFIG.authServerUrl
    connectPage = PROD_SERVER_CONFIG.connectPageUrl
  } else if (ws.toString() === DEV_SERVER_CONFIG.wsUrl) {
    authServer = DEV_SERVER_CONFIG.authServerUrl
    connectPage = DEV_SERVER_CONFIG.connectPageUrl
  } else if (isLoopback(ws.hostname)) {
    const httpProtocol = ws.protocol === 'wss:' ? 'https:' : 'http:'
    const origin = `${httpProtocol}//${ws.host}`
    authServer = origin
    connectPage = `${origin}/connect`
  } else {
    throw new EndpointConfigurationError(
      `Profile "${profile}" uses a legacy server-only configuration whose auth and connect endpoints are ambiguous. Add "authServer" and "connectPage" explicitly.`,
    )
  }

  const upgraded = { ...settings, authServer, connectPage }
  writeMigratedSettings(profile, configPath, upgraded)
  return upgraded
}

function customServerConfig(profile: string): ServerConfig {
  const configPath = path.join(jericoDir(), 'profiles', profile, 'settings.json')
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf-8'))
  } catch {
    throw new EndpointConfigurationError(
      `Profile "${profile}" has no readable endpoint configuration at ${configPath}.`,
    )
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new EndpointConfigurationError(`Profile "${profile}" settings must be a JSON object.`)
  }
  const settings = legacyEndpointUpgrade(profile, configPath, raw as Record<string, unknown>)
  const ws = parseEndpoint(settings['server'], 'server', 'wss:', 'ws:')
  const auth = parseEndpoint(settings['authServer'], 'authServer', 'https:', 'http:')
  const connect = parseEndpoint(settings['connectPage'], 'connectPage', 'https:', 'http:')
  if (ws.pathname !== '/ws/daemon' || ws.search || ws.hash) {
    throw new EndpointConfigurationError('Named profile setting "server" must end at /ws/daemon.')
  }
  if ((auth.pathname !== '/' && auth.pathname !== '') || auth.search || auth.hash) {
    throw new EndpointConfigurationError('Named profile setting "authServer" must be an origin without a path.')
  }
  if (connect.search || connect.hash) {
    throw new EndpointConfigurationError('Named profile setting "connectPage" must not contain a query or fragment.')
  }
  return {
    wsUrl: ws.toString(),
    validateHost: auth.hostname,
    validatePort: auth.port ? Number(auth.port) : auth.protocol === 'https:' ? 443 : 80,
    validateSecure: auth.protocol === 'https:',
    authServerUrl: auth.origin,
    connectPageUrl: connect.toString(),
  }
}

/**
 * Server endpoints, profile-aware.
 * - dev profile → local stack (ws://localhost:3100); the dev token is minted on
 *   the local web app, so it is ONLY valid against the local server. Pointing the
 *   dev daemon at prod causes auth-reject crash loops.
 * - prod → the canonical Jerico service.
 */
export function getServerConfig(): ServerConfig {
  const profile = activeProfile()
  if (!profile) return { ...PROD_SERVER_CONFIG }
  if (profile === 'dev') {
    return { ...DEV_SERVER_CONFIG }
  }
  return customServerConfig(profile)
}

export function getWebEndpointConfig(): WebEndpointConfig {
  const config = getServerConfig()
  return {
    homeUrl: new URL('/', config.connectPageUrl).toString(),
    connectPageUrl: config.connectPageUrl,
    privacyUrl: new URL('/privacy', config.connectPageUrl).toString(),
    serverHost: new URL(config.wsUrl).host,
  }
}

/** Built-in profiles do not use endpoint overrides from their settings file. */
export function getEndpointWarning(): string | null {
  const profile = activeProfile()
  if (profile && profile !== 'dev') return null
  const configPath = getConfigPath()
  if (!fs.existsSync(configPath)) return null
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid settings')
    const settings = raw as Record<string, unknown>
    const cfg = profile === 'dev' ? DEV_SERVER_CONFIG : PROD_SERVER_CONFIG
    for (const [key, expected] of [['server', cfg.wsUrl], ['authServer', cfg.authServerUrl], ['connectPage', cfg.connectPageUrl]] as const) {
      if (settings[key] !== undefined && settings[key] !== expected)
        return 'The desktop uses its built-in server. Sign-in will be refused until the conflicting server setting is removed from local settings.'
    }
    return null
  } catch {
    return 'Local settings could not be read. This profile uses its built-in server; the token will be sent to the address shown below.'
  }
}
