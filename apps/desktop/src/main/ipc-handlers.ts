import { ipcMain, shell, app } from 'electron'
import * as http from 'node:http'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { consentSatisfied, CURRENT_CONSENT_VERSION } from '@jerico/shared'
import { inspectSidecar, shouldPersistPlaintextToken } from '@jerico/shared/windows-token'
import { writeSettingsFile, readSettingsFile } from '@jerico/shared/settings-file'
import { isSetupComplete } from './setup-check.js'
import { getLoginItem, isStoreBuild, setLoginItem, WINDOWS_STARTUP_SETTINGS_URL } from './utils/store-build.js'
import { getPlatformLifecycle } from './lifecycle/factory.js'
import { pollOnce, pollVersion } from './utils/health.js'

// AGY's prompt lane can spend 2s on version detection, 75s on the CLI,
// and 12s on OAuth fallback; Claude then has its own keychain and network
// deadlines. Leave room for these sequential bounds and scheduling overhead.
const USAGE_REFRESH_TIMEOUT_MS = 150_000
const USAGE_BACKGROUND_AUTH_TIMEOUT_MS = 30_000
import type { HealthUsage } from './utils/health-classify.js'
import {
  DAEMON_AUTH_TIMEOUT_MS,
  DAEMON_HEAL_KEYCHAIN_TIMEOUT_MS,
  DAEMON_PROBE_KEYCHAIN_TIMEOUT_MS,
  spawnBridgeAgent,
} from './utils/spawn.js'
import {
  getConfigPath,
  getHealthPort,
  getLockPath,
  getLegacyConfigPath,
  getServerConfig,
  getEndpointWarning,
  getAuthFailedFlagPath,
  getProfileName,
  bundledDaemonName,
  isLoginServiceRegistered,
} from './utils/profile.js'
import { preferredFailureLine, foreignRegistrationFault } from './utils/daemon-failure.js'
import type { WizardController } from './wizard.js'
import { ApprovalStore, authArgs, validateTokenHttp } from './utils/auth-target.js'
import type { ValidateOutcome } from './utils/auth-target.js'

const LEGACY_CONFIG_PATH = getLegacyConfigPath()

/** Host of a ws(s)://…/ws/daemon URL, for display. The full URL is noise in a
 *  520pt column and the host is the part that answers "which server". */
function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** What the Finish screen states about this machine. Every field is read at
 *  call time from the same sources the daemon uses, so the screen cannot claim
 *  a service is installed when the plist is not there. */
function connectionSummary(): { machine: string; server: string; serviceInstalled: boolean } {
  let machine = os.hostname().replace(/\.local$/, '')
  try {
    const settingsPath = getConfigPath()
    if (fs.existsSync(settingsPath)) {
      const raw = JSON.parse(fs.readFileSync(settingsPath, 'utf-8')) as Record<string, unknown>
      if (typeof raw['name'] === 'string' && raw['name']) machine = raw['name']
    }
  } catch {
    // Unreadable settings — the hostname is a truthful fallback.
  }
  let server = 'Configuration required'
  try { server = hostOf(getServerConfig().wsUrl) } catch { /* surfaced on endpoint-specific screens */ }
  return {
    machine,
    server,
    serviceInstalled: isLoginServiceRegistered(),
  }
}

// Phase B fix (#10): guard that prevents setup:complete / startTray from
// running before the permission gate has passed.  Set from index.ts after
// runPermissionGate() succeeds, and from permissions:gate-complete on re-check.
let _gatePassed = false
export function setGatePassed(v: boolean): void { _gatePassed = v }

/** Why a token check failed, so the screen can say something true. Collapsing
 *  every outcome to "Token validation failed" told a user with a flaky network
 *  that their token was bad, which sends them off regenerating tokens that were
 *  fine. */
function validateMessage(r: Extract<ValidateOutcome, { ok: false }>): string {
  switch (r.reason) {
    case 'rejected':
      return 'The server did not accept this token. Generate a new one and paste it here.'
    case 'server-error':
      return `The server answered with an error (${r.detail ?? 'unknown'}). This is not your token — try again shortly.`
    case 'timeout':
      return 'The server did not answer in time. Check your connection and try again.'
    case 'unreachable':
      return 'Could not reach the server. Check your connection and try again.'
  }
}

/** Write a settings file the way a reader can survive.
 *
 *  Every writer here used plain writeFileSync, which truncates and then fills.
 *  The desktop and the daemon both target the same profile-scoped path, so a
 *  reader between those two steps sees a truncated file: a chaos run measured
 *  torn JSON on 6000 of 6000 reads under contention. Nothing crashed, because
 *  every reader fails closed — but "fails closed" for isSetupComplete() means
 *  "not set up", which is how a wizard flashes in front of someone who is.
 *
 *  Write to a temp file in the same directory, then rename. rename(2) is atomic
 *  within a filesystem, so a reader sees either the old file or the new one. */
function writeSettingsAtomic(configPath: string, data: Record<string, unknown>): void {
  if ('token' in data && !shouldPersistPlaintextToken({ configPath, name: getProfileName() })) delete data['token']
  writeSettingsFile(configPath, data)
}

export function registerIpcHandlers(wizard: WizardController, onSetupComplete?: () => void): void {
  const approvals = new ApprovalStore()
  const legacySources = new Map<number, { id: string; digest: string }>()
  const legacyDigest = (server: string, token: string): string => createHash('sha256').update(JSON.stringify([server, token])).digest('hex')
  /** Persist metadata after the daemon auth helper has stored the token. */
  function writeSettingsWithoutToken(name?: string): void {
    let existing: Record<string, unknown> = {}
    try {
      existing = readSettingsFile(getConfigPath())
    } catch (error) { const code = (error as NodeJS.ErrnoException).code; if (code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error }
    // The macOS caller required a successful Keychain write before reaching here.
    if (process.platform === 'darwin') delete existing['token']
    const settings = {
      ...existing,
      name: name ?? (typeof existing['name'] === 'string' ? existing['name'] : os.hostname()),
    }
    writeSettingsAtomic(getConfigPath(), settings)
  }

  ipcMain.handle('setup:check', (): { complete: boolean } => ({
    complete: isSetupComplete(),
  }))

  ipcMain.handle('setup:connection-summary', () => connectionSummary())

  ipcMain.handle('server:endpoints', (event) => {
    try {
      const cfg = getServerConfig()
      const approval = approvals.issue(event.sender.id, 'manual', cfg, getEndpointWarning())
      const connect = new URL(approval.target.connectPageUrl)
      return { ok: true, ...approval.target, approvalId: approval.id, connectPageLabel: `${connect.host}${connect.pathname}` }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'This profile has no valid server configuration.' }
    }
  })

  /** Everything the Manage window states about this installation, read at call
   *  time from the same sources the daemon uses. Assembled in one place because
   *  the alternative — six round trips from the renderer — makes a screen whose
   *  whole job is telling the truth arrive in pieces, each capable of being
   *  stale relative to the others. */
  ipcMain.handle('manage:summary', async () => {
    const base = connectionSummary()
    const health = await pollOnce(getHealthPort()).catch(() => null)
    const version = await pollVersion(getHealthPort()).catch(() => null)

    let claudeTier = 'pro'
    try {
      const raw = JSON.parse(fs.readFileSync(getConfigPath(), 'utf-8')) as Record<string, unknown>
      if (typeof raw['claudeTier'] === 'string') claudeTier = raw['claudeTier']
    } catch { /* absent or unreadable — the default is the documented one */ }

    return {
      ...base,
      appVersion: app.getVersion(),
      arch: process.arch,
      // Only true in a packaged build; `pnpm dev` is never signed.
      // The Windows v1 installer is unsigned (spec D8): packaged is not signed there.
      // A Store package is signed by the Store.
      signed: app.isPackaged && (process.platform !== 'win32' || isStoreBuild()),
      daemonVersion: version,
      daemonRunning: health?.state === 'green',
      activePanels: health?.activePanels ?? 0,
      documentsFolderReadable: health?.documentsFolderReadable ?? null,
      claudeTier,
      // Stated rather than implied: the token's home is the one claim this app
      // makes about security, and Manage is where a suspicious user checks it.
      tokenStore: process.platform === 'darwin'
        ? 'macOS Keychain · com.jerico.bridge-agent'
        : getConfigPath().replace(os.homedir(), '~'),
      profile: process.env['BRIDGE_PROFILE'] || null,
    }
  })

  /**
   * The agent usage window's data.
   *
   * Polls the daemon rather than reading a cached copy from the tray: the window
   * can be open while the tray is not pushing, and a detail surface that shows a
   * different number from the register it was opened from is worse than a slow
   * one. `usage: null` from the daemon means it does not report limits at all —
   * distinct from an empty array, which means it does and has nothing yet.
   */
  /** Explicit user action; passive detail reads never request provider work. */
  ipcMain.handle('usage:refresh', async (): Promise<{
    usage: HealthUsage[] | null
    daemonReachable: boolean
    foreign?: boolean
    refreshStatus: 'completed' | 'rejected' | 'failed' | 'timed_out' | 'unverified'
  }> => {
    let token = ''
    try { token = (JSON.parse(fs.readFileSync(getLockPath(), 'utf-8')) as { shutdownToken?: string }).shutdownToken ?? '' } catch { /* no local control token */ }
    type RefreshStatus = 'completed' | 'rejected' | 'failed' | 'timed_out' | 'unverified'
    let refreshStatus: RefreshStatus = 'failed'
    if (token) {
      refreshStatus = await new Promise<RefreshStatus>((resolve) => {
        let settled = false
        const finish = (status: RefreshStatus): void => { if (!settled) { settled = true; resolve(status) } }
        const req = http.request({ host: '127.0.0.1', port: getHealthPort(), path: `/usage/refresh?token=${encodeURIComponent(token)}`, method: 'POST', timeout: USAGE_REFRESH_TIMEOUT_MS }, (res) => {
          let body = ''
          res.on('data', (chunk: Buffer) => { if (body.length < 1024 * 1024) body += chunk.toString() })
          res.on('error', () => finish('failed'))
          res.on('end', () => {
            if (res.statusCode === 403) return finish('rejected')
            if (res.statusCode !== 200) return finish('failed')
            try {
              const value = JSON.parse(body) as { ok?: boolean; refreshProtocol?: number }
              finish(value.ok !== true ? 'failed' : value.refreshProtocol === 1 ? 'completed' : 'unverified')
            } catch { finish('unverified') }
          })
        })
        req.on('error', () => finish('failed'))
        req.on('timeout', () => { finish('timed_out'); req.destroy() })
        req.end()
      })
    }
    const result = await pollOnce(getHealthPort())
    if (result.foreign === true) return { usage: null, daemonReachable: true, foreign: true, refreshStatus: 'rejected' }
    return { usage: result.usage, daemonReachable: result.state !== 'red', refreshStatus }
  })

  ipcMain.handle('usage:background-auth', async (_event, action: unknown): Promise<boolean> => {
    if (action !== 'enable' && action !== 'disable') return false
    let token = ''
    try { token = (JSON.parse(fs.readFileSync(getLockPath(), 'utf-8')) as { shutdownToken?: string }).shutdownToken ?? '' } catch { return false }
    if (!token) return false
    return await new Promise<boolean>((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: getHealthPort(), path: `/usage/background-auth/${action}?token=${encodeURIComponent(token)}`, method: 'POST', timeout: USAGE_BACKGROUND_AUTH_TIMEOUT_MS }, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => { body += chunk })
        res.on('end', () => { try { resolve(res.statusCode === 200 && (JSON.parse(body) as { ok?: boolean }).ok === true) } catch { resolve(false) } })
      })
      req.on('error', () => resolve(false))
      req.on('timeout', () => { req.destroy(); resolve(false) })
      req.end()
    })
  })

  ipcMain.handle('usage:detail', async (): Promise<{
    usage: HealthUsage[] | null
    daemonReachable: boolean
    foreign?: boolean
  }> => {
    const result = await pollOnce(getHealthPort())
    // A foreign profile's numbers are somebody else's; classifyHealth already
    // blanks them, and this must not paper over that with an empty array.
    if (result.foreign === true) return { usage: null, daemonReachable: true, foreign: true }
    return { usage: result.usage, daemonReachable: result.state !== 'red' }
  })

  ipcMain.handle('manage:set-claude-tier', (_event, tier: string): { ok: boolean } => {
    const allowed = new Set(['free', 'pro', 'max_5x', 'max_20x'])
    if (!allowed.has(tier)) return { ok: false }
    try {
      let existing: Record<string, unknown> = {}
      try {
        existing = readSettingsFile(getConfigPath())
      } catch (error) { const code = (error as NodeJS.ErrnoException).code; if (code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error }
      writeSettingsAtomic(getConfigPath(), { ...existing, claudeTier: tier })
      return { ok: true }
    } catch (err) {
      console.warn('[jerico-desktop] could not write claudeTier', err)
      return { ok: false }
    }
  })

  ipcMain.handle('setup:complete', async (): Promise<void> => {
    // Re-run the permission gate to defend against TOCTOU: grants may have
    // been revoked between the initial gate pass and setup completion.
    const { runPermissionGate } = await import('./permission-gate.js')
    const recheck = await runPermissionGate()
    if (!recheck.passed) {
      console.warn('[jerico-desktop] setup:complete blocked — permission gate re-check failed', recheck.status)
      return
    }
    wizard.close()
    onSetupComplete?.()
  })

  ipcMain.handle('system:open-external', async (_event, url: string): Promise<void> => {
    await shell.openExternal(url)
  })

  ipcMain.handle('system:get-logs-path', (): { out: string; err: string } => {
    const lifecycle = getPlatformLifecycle(getHealthPort())
    return lifecycle.logsPath()
  })

  // openExternal only takes http(s), so the renderer cannot open a file itself. The path
  // is resolved here from the lifecycle, never accepted from the renderer.
  ipcMain.handle('system:open-logs', async (): Promise<void> => {
    const { out } = getPlatformLifecycle(getHealthPort()).logsPath()
    const failure = await shell.openPath(out)
    if (failure) console.warn('[jerico-desktop] open-logs failed', { reason: failure })
  })

  // Auth
  ipcMain.handle('auth:open-url', async (event, approvalId?: string): Promise<void> => {
    try {
      if (approvalId === undefined) {
        await shell.openExternal(getServerConfig().connectPageUrl)
        return
      }
      const target = approvals.peek(approvalId, event.sender.id, 'manual')
      if (!target) return
      await shell.openExternal(target.connectPageUrl)
    } catch (err) {
      console.warn('[jerico-desktop] auth URL blocked by endpoint configuration', err)
    }
  })

  ipcMain.handle(
    'auth:save',
    async (event, token: string, approvalId: string): Promise<{ ok: boolean; error?: string }> => {
      const target = approvals.consume(approvalId, event.sender.id, 'manual')
      if (!target || typeof token !== 'string' || !token.trim()) return { ok: false, error: 'Approval expired or is invalid. Review the server and try again.' }
      const validation = await validateTokenHttp(token, target.authServerUrl)
      if (!validation.ok) return { ok: false, error: validateMessage(validation) }
      // Phase B fix (A): pass token via BRIDGE_AUTH_TOKEN env var, NOT argv,
      // so it's not visible to other local processes via ps(1).
      // Daemon's runAuth() reads + deletes the env var before use.
      const spawned = await spawnBridgeAgent(
        authArgs(target),
        // Windows auth requires DPAPI in the daemon. On macOS the desktop opts
        // into strict Keychain storage (#556).
        { BRIDGE_AUTH_TOKEN: token, ...(process.platform === 'darwin' ? { BRIDGE_REQUIRE_KEYCHAIN: '1' } : {}) },
        DAEMON_AUTH_TIMEOUT_MS,
      )

      if (spawned.code !== 0) {
        // #556 / SPEC-OPUS 4.4: fixed message by exit code; never show or log
        // child stderr, and never imply the helper failed prior to committing
        // (a timeout or error after commit still leaves the write possible).
        console.warn('[jerico-desktop] auth helper failed', { exitCode: spawned.code })
        return {
          ok: false,
          error: spawned.stderr?.includes('conflicts with configured daemon server')
            ? 'The configured daemon server conflicts with the approved server. Update the profile settings before retrying.'
            : process.platform === 'darwin'
              ? 'The token could not be confirmed in the Keychain.'
              : `The authentication helper could not confirm that the token was stored (status ${String(spawned.code)}).`,
        }
      }

      console.log('[jerico-desktop] auth:save routed through daemon setToken via BRIDGE_AUTH_TOKEN')
      try { writeSettingsWithoutToken() }
      catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? 'UNKNOWN'
        console.warn('[jerico-desktop] token is stored but settings could not be saved', { code })
        return { ok: false, error: `The token was saved, but profile settings could not be completed (${String(code)}). Retry authentication.` }
      }
      try { fs.unlinkSync(getAuthFailedFlagPath()) } catch { /* absent is normal */ }
      return { ok: true }
    },
  )

  // Config migration
  ipcMain.handle(
    'config:detect-legacy',
    // configPath and server are returned so the screen can show WHAT it found
    // rather than asserting that it found something. A migration step that says
    // "carried over" with nothing to point at is unauditable by the person
    // whose credentials are being moved.
    async (event): Promise<{
      found: boolean
      tokenValid?: boolean
      configPath?: string
      server?: string
      approvalId?: string
      authServerUrl?: string
      warning?: string | null
    }> => {
      // The legacy file predates profiles and belongs only to unnamed prod.
      // Reading it under a named profile crosses both credential and endpoint
      // boundaries, even if validation is later rejected.
      try {
        if (getProfileName() !== null) return { found: false }
      } catch {
        return { found: false }
      }
      if (process.platform === 'win32' && inspectSidecar({ configPath: getConfigPath(), name: null }).status !== 'missing') {
        return { found: false }
      }
      if (!fs.existsSync(LEGACY_CONFIG_PATH)) return { found: false }
      try {
        const raw = JSON.parse(
          fs.readFileSync(LEGACY_CONFIG_PATH, 'utf-8'),
        ) as Record<string, unknown>
        if (typeof raw['server'] !== 'string' || typeof raw['token'] !== 'string') {
          return { found: false }
        }
        const approval = approvals.issue(event.sender.id, 'legacy', getServerConfig(), getEndpointWarning())
        legacySources.set(event.sender.id, { id: approval.id, digest: legacyDigest(raw['server'], raw['token']) })
        return {
          found: true,
          approvalId: approval.id, authServerUrl: approval.target.authServerUrl, warning: approval.target.warning,
          configPath: LEGACY_CONFIG_PATH.replace(os.homedir(), '~'),
          server: hostOf(raw['server']),
        }
      } catch {
        return { found: false }
      }
    },
  )

  ipcMain.handle(
    'config:migrate-legacy',
    async (event, approvalId: string): Promise<{ ok: boolean; error?: string }> => {
      const target = approvals.consume(approvalId, event.sender.id, 'legacy')
      if (!target) return { ok: false, error: 'Approval expired or is invalid. Review the server and try again.' }
      const source = legacySources.get(event.sender.id)
      legacySources.delete(event.sender.id)
      try {
        if (getProfileName() !== null) {
          return { ok: false, error: 'Global legacy configuration is available only to the unnamed profile.' }
        }
      } catch {
        return { ok: false, error: 'The active profile name is invalid.' }
      }
      if (process.platform === 'win32' && inspectSidecar({ configPath: getConfigPath(), name: null }).status !== 'missing') {
        return { ok: false, error: 'This profile already has a Windows token store. Open Jerico again or sign in with a new token.' }
      }
      // #556. Migration used to copy the legacy token straight into
      // settings.json in plaintext — and this is the ORDINARY upgrade path for
      // anyone who used the CLI first, so it was the more common of the two
      // leaks, not the edge case. The token now goes where every other token
      // goes: through the daemon to the platform token store.
      // Its sibling detect-legacy is wrapped and this was not, so a file that
      // vanished or was truncated between the two calls — an ordinary TOCTOU —
      // sent a raw ENOENT or SyntaxError to the renderer instead of a sentence.
      let raw: Record<string, unknown>
      try {
        raw = JSON.parse(fs.readFileSync(LEGACY_CONFIG_PATH, 'utf-8')) as Record<string, unknown>
      } catch {
        return { ok: false, error: 'The existing configuration could not be read. Sign in with a new token instead.' }
      }
      const token = typeof raw['token'] === 'string' ? raw['token'] : ''
      if (!source || source.id !== approvalId || typeof raw['server'] !== 'string' || source.digest !== legacyDigest(raw['server'], token)) {
        return { ok: false, error: 'The existing configuration changed. Review it again before carrying over the token.' }
      }
      const name = typeof raw['name'] === 'string' ? raw['name'] : os.hostname()
      if (!token) return { ok: false, error: 'The existing config has no token to carry over.' }

      const spawned = await spawnBridgeAgent(
        authArgs(target),
        // Windows auth requires DPAPI in the daemon. On macOS the desktop opts
        // into strict Keychain storage (#556).
        {
          BRIDGE_AUTH_TOKEN: token,
          ...(process.platform === 'darwin' ? { BRIDGE_REQUIRE_KEYCHAIN: '1' } : {}),
          ...(process.platform === 'win32' ? { BRIDGE_AUTH_MIGRATE_LEGACY: '1' } : {}),
        },
        DAEMON_AUTH_TIMEOUT_MS,
      )
      if (spawned.code !== 0) {
        console.warn('[jerico-desktop] migrate auth helper failed', { exitCode: spawned.code })
        return {
          ok: false,
          error: spawned.stderr?.includes('conflicts with configured daemon server')
            ? 'The configured daemon server conflicts with the approved server. Update the profile settings before retrying.'
            : process.platform === 'darwin'
              ? 'The token could not be confirmed in the Keychain.'
              : `The authentication helper could not confirm that the carried-over token was stored (status ${String(spawned.code)}).`,
        }
      }

      try {
        writeSettingsWithoutToken(name)
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? 'UNKNOWN'
        console.warn('[jerico-desktop] token is stored but migrated settings could not be saved', { code })
        return { ok: false, error: `The token was saved, but profile settings could not be completed (${String(code)}). Retry migration.` }
      }
      return { ok: true }
    },
  )

  // Permissions
  ipcMain.handle('permissions:open-fda', async (): Promise<void> => {
    // Darwin 22 = macOS 13 (Ventura); prior versions use the AllFilesAccess pane key
    const darwinMajor = parseInt(os.release().split('.')[0] ?? '0', 10)
    const url =
      darwinMajor >= 22
        ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'
        : 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFilesAccess'
    await shell.openExternal(url)
  })

  ipcMain.handle('permissions:probe-and-open-fda', async (): Promise<void> => {
    // Spawn bridge-agent probe-fda: the access attempt causes macOS to add the binary
    // to the FDA list (toggled off) so the user can find and enable it without hunting.
    await spawnBridgeAgent(['probe-fda'])
    // Give TCC a moment to register the entry before System Settings opens.
    await new Promise<void>((r) => setTimeout(r, 1500))
    const darwinMajor = parseInt(os.release().split('.')[0] ?? '0', 10)
    const url =
      darwinMajor >= 22
        ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'
        : 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFilesAccess'
    await shell.openExternal(url)
  })

  ipcMain.handle('permissions:reveal-bridge-agent', async (): Promise<void> => {
    const bridgePath = app.isPackaged
      ? path.join(process.resourcesPath, bundledDaemonName())
      : path.join(app.getAppPath(), '..', '..', 'packages', 'daemon', 'dist')
    shell.showItemInFolder(path.resolve(bridgePath))
  })

  ipcMain.handle('permissions:check-documents-access', async (): Promise<{ readable: boolean }> => {
    // Query the launchd-managed daemon's Documents-service observation. A
    // child-spawn from Electron has a different TCC context and is not evidence
    // about the already-running daemon. This is not a Full Disk Access verdict.
    try {
      const healthPort = getHealthPort()
      const { pollOnce } = await import('./utils/health.js')
      const health = await pollOnce(healthPort, { freshProbe: true })
      if (health.state !== 'red') {
        return { readable: !!health.documentsFolderReadable }
      }
    } catch {
      // Daemon unreachable — fall through to unknown
    }
    // Daemon is down — unknown must not be rendered as a successful read.
    return { readable: false }
  })

  ipcMain.handle(
    'permissions:set-login-item',
    (_event, enabled: boolean): { didStick: boolean } => setLoginItem(app, enabled, isStoreBuild()),
  )

  ipcMain.handle('permissions:get-login-item', (): boolean => getLoginItem(app, isStoreBuild()))

  // Microsoft Store package: the startup task is switched in Windows Settings only.
  ipcMain.handle('system:is-store-build', (): boolean => isStoreBuild())

  ipcMain.handle('permissions:open-startup-settings', async (): Promise<void> => {
    await shell.openExternal(WINDOWS_STARTUP_SETTINGS_URL)
  })

  // Phase B: permission gate IPC
  ipcMain.handle('permissions:check', async (): Promise<{
    passed: boolean
    keychain: boolean
    launchAgent: boolean
    bridgeDir: boolean
    jericoDir: boolean
  }> => {
    const { runPermissionGate } = await import('./permission-gate.js')
    const result = await runPermissionGate()
    return { passed: result.passed, ...result.status }
  })

  ipcMain.handle('permissions:gate-complete', async (): Promise<{ ok: boolean }> => {
    // Re-check the gate. If passed, resume the normal startup flow:
    //   if !isSetupComplete() → wizard.show() (user continues in wizard)
    //   else → onSetupComplete (startTray)
    const { runPermissionGate } = await import('./permission-gate.js')
    const result = await runPermissionGate()
    if (result.passed) {
      _gatePassed = true
      wizard.close()
      if (!isSetupComplete()) {
        wizard.show()
      } else {
        onSetupComplete?.()
      }
      return { ok: true }
    }
    console.warn('[jerico-desktop] gate-complete: still blocked', result.status)
    return { ok: false }
  })

  ipcMain.handle('permissions:install-launchagent', async (): Promise<{ ok: boolean; error?: string }> => {
    const healthPort = getHealthPort()
    const lifecycle = getPlatformLifecycle(healthPort)
    const result = await lifecycle.install()
    if (result.code !== 0) {
      const errLog = lifecycle.logsPath().err
      try {
        const tail = fs.readFileSync(errLog, 'utf8').slice(-4096)
        if (tail.includes('Config not found') || tail.includes('Config missing server or token') || tail.includes('token missing at startup')) {
          return { ok: false, error: 'Sign-in required — please re-authenticate' }
        }
      } catch { /* ignore log read failures */ }
      const fault = foreignRegistrationFault(result.stderr)
      if (fault) {
        // The first-run wizard's highest-stakes screen. `install-service` cannot
        // repair this — launchd will not re-read the plist file of a bootstrapped
        // label — so the honest answer names the repair and where to run it, rather
        // than dropping the daemon's path-bearing diagnostic into a checklist row.
        return {
          ok: false,
          error: `${fault.message} Use “Re-register login service” in the jerico menu bar icon, `
            + 'or run `bridge-agent restart` in a terminal.',
        }
      }
      // The daemon prints its humanised sentence first and the machine reason
      // second (install-service.failed / install-service.failed.detail); show the
      // sentence rather than whichever line happens to be last.
      return { ok: false, error: preferredFailureLine(result.stderr) ?? `exit code ${String(result.code)}` }
    }
    return { ok: true }
  })

  ipcMain.handle('permissions:heal-keychain', async (): Promise<{ ok: boolean; error?: string }> => {
    // Step 1: run probe to verify Keychain read/write operability.
    const probeResult = await spawnBridgeAgent(
      ['probe-keychain'],
      undefined,
      DAEMON_PROBE_KEYCHAIN_TIMEOUT_MS,
    )
    if (probeResult.code !== 0) {
      console.log(JSON.stringify({ ts: Date.now(), level: 'error', event: 'permissions.heal_keychain_probe_failed', exitCode: probeResult.code }))
      return { ok: false, error: 'Unlock the login keychain, choose Always Allow, and try again. Nothing was changed.' }
    }

    // Step 2: run daemon-side heal-keychain (never writes plaintext to disk).
    const healResult = await spawnBridgeAgent(
      ['heal-keychain'],
      undefined,
      DAEMON_HEAL_KEYCHAIN_TIMEOUT_MS,
    )
    if (healResult.code !== 0) {
      const reason = healResult.code === 3
        ? 'Complete setup first.'
        : healResult.code === 75
          ? 'Unlock the login keychain, choose Always Allow, and try again. Nothing was changed.'
          : 'Could not be verified; the existing copy was kept.'
      console.log(JSON.stringify({ ts: Date.now(), level: 'error', event: 'permissions.heal_keychain_failed', exitCode: healResult.code }))
      return { ok: false, error: reason }
    }

    console.log(JSON.stringify({ ts: Date.now(), level: 'info', event: 'permissions.heal_keychain_ok' }))
    return { ok: true }
  })

  // Daemon
  ipcMain.handle(
    'daemon:install',
    async (): Promise<{ ok: boolean; error?: string }> => {
      const healthPort = getHealthPort()
      const lifecycle = getPlatformLifecycle(healthPort)
      const result = await lifecycle.install()
      if (result.code !== 0) {
        return { ok: false, error: result.stderr.trim() || `exit code ${String(result.code)}` }
      }
      const deadline = Date.now() + 8000
      while (Date.now() < deadline) {
        const health = await pollOnce(healthPort)
        if (health.state !== 'red') return { ok: true }
        await new Promise<void>((r) => setTimeout(r, 500))
      }
      return { ok: false, error: 'Daemon did not become healthy within 8s' }
    },
  )

  ipcMain.handle(
    'daemon:run-now',
    async (): Promise<{ ok: boolean; error?: string }> => {
      const healthPort = getHealthPort()
      const lifecycle = getPlatformLifecycle(healthPort)
      const result = await lifecycle.start()
      if (result.code !== 0) {
        return { ok: false, error: result.stderr.trim() || `exit code ${String(result.code)}` }
      }
      const deadline = Date.now() + 8000
      while (Date.now() < deadline) {
        const health = await pollOnce(healthPort)
        if (health.state !== 'red') return { ok: true }
        await new Promise<void>((r) => setTimeout(r, 500))
      }
      return { ok: false, error: 'Daemon did not become healthy within 8s' }
    },
  )

  ipcMain.handle(
    'daemon:uninstall',
    async (): Promise<{ ok: boolean; error?: string }> => {
      const lifecycle = getPlatformLifecycle(getHealthPort())
      const result = await lifecycle.uninstall()
      if (result.code !== 0) {
        return { ok: false, error: result.stderr.trim() || `exit code ${String(result.code)}` }
      }
      return { ok: true }
    },
  )

  ipcMain.handle('bridge:get-consent-status', (): { consented: boolean } => {
    const configPath = getConfigPath()
    try {
      const raw = readSettingsFile(configPath)
      return { consented: consentSatisfied(raw['consentVersion'], CURRENT_CONSENT_VERSION) }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || error instanceof SyntaxError) return { consented: false }
      throw error
    }
  })

  // TODO(#403): route through mergeSettings() so other config fields are preserved atomically
  ipcMain.handle('bridge:record-consent', (): { ok: boolean } => {
    try {
      const configPath = getConfigPath()
      let existing: Record<string, unknown> = {}
      try { existing = readSettingsFile(configPath) }
      catch (error) { const code = (error as NodeJS.ErrnoException).code; if (code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error }
      const updated = { ...existing, consentVersion: CURRENT_CONSENT_VERSION }
      writeSettingsAtomic(configPath, updated)
      console.log('[bridge] consent.accepted', { version: CURRENT_CONSENT_VERSION })
      return { ok: true }
    } catch (err) {
      console.error('[bridge] consent.record.failed', String(err))
      return { ok: false }
    }
  })


  ipcMain.handle('app:quit', (): void => {
    console.log('[bridge] app.quit — requested via renderer')
    app.quit()
  })
}
