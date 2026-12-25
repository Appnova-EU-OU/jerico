import { admitProfile, getStoreExeCopyPath } from '../profile.js'
import { removeStoreExeCopy } from '../store-exe.js'
import { execSync } from 'node:child_process'
import { existsSync, unlinkSync, rmdirSync, readFileSync, lstatSync, rmSync } from 'node:fs'
import path from 'path'
import { canRemoveSharedMcpWrapper, getActiveProfile, getAllArtifactPaths, getPlistName, getSharedMcpWrapperPath, getSupervisorStatePath, getSupervisorStopPath } from '../profile.js'
import {
  deleteToken,
  deleteAllTokens,
  getTokenStorePlatform,
  type DeleteAllTokensResult,
  type DeleteTokenResult,
  type RemainingStoreCount,
} from '../token-store.js'
import { winStopDaemon } from './win-lifecycle.js'
import { removeHookBlock } from '../hooks/install.js'
import { HOOK_TARGETS } from '../hooks/targets.js'
import { hasOtherLiveDaemonLock, sharedHelperIsReferenced } from '../hooks/legacy-cleanup.js'
import { getAgyHooksDir, getProcessHooksDir } from '../profile.js'

export interface UninstallResult {
  stopped: boolean
  plistRemoved: boolean
  wrapperRemoved: boolean
  lockRemoved: boolean
  logsRemoved: boolean
  configRemoved: boolean
  hookDescriptorRemoved: boolean
  hookScriptRemoved: boolean
  residueRemoved: boolean
  storeExeRemoved: boolean
  dirsRemoved: string[]
  errors: Array<{ step: string; error: string }>
}

/** Remove a single file path, ENOENT-safe. Returns true if removed or already absent. */
function tryUnlink(filePath: string, dryRun: boolean, label: string, result: UninstallResult): boolean {
  try {
    lstatSync(filePath)
    if (dryRun) {
      console.log(`[bridge] uninstall.dry_run — would remove: ${filePath}`)
      return true
    }
    unlinkSync(filePath)
    console.log(`[bridge] uninstall.${label}.removed`, { path: filePath })
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return true
    const msg = err instanceof Error ? err.message : String(err)
    console.warn(`[bridge] uninstall.step.failed`, { step: label, error: msg })
    result.errors.push({ step: label, error: msg })
    return false
  }
}

/** Remove a directory only if empty. Never rm -rf. */
function tryRmdir(dirPath: string, dryRun: boolean, result: UninstallResult): void {
  if (!existsSync(dirPath)) return
  if (dryRun) {
    console.log(`[bridge] uninstall.dry_run — would rmdir (if empty): ${dirPath}`)
    return
  }
  try {
    rmdirSync(dirPath)
    console.log(`[bridge] uninstall.dir.removed`, { path: dirPath })
    result.dirsRemoved.push(dirPath)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if ((err as NodeJS.ErrnoException).code === 'ENOTEMPTY') {
      console.log(`[bridge] uninstall.dir_not_empty`, { path: dirPath })
    } else if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`[bridge] uninstall.step.failed`, { step: 'rmdir', error: msg })
      result.errors.push({ step: `rmdir:${dirPath}`, error: msg })
    }
  }
}

/** Remove the one profile-derived evidence tree. Refuse symlinks so recursive
 * removal can never follow a replacement outside the canonical profile root. */
function tryRemoveEvidenceRoot(dirPath: string, dryRun: boolean, result: UninstallResult): void {
  if (!existsSync(dirPath)) return
  if (dryRun) {
    console.log(`[bridge] uninstall.dry_run — would remove completion evidence: ${dirPath}`)
    return
  }
  try {
    const stat = lstatSync(dirPath)
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('completion evidence root is not a real directory')
    }
    rmSync(dirPath, { recursive: true, force: false })
    console.log('[bridge] uninstall.completion_evidence.removed', { path: dirPath })
    result.dirsRemoved.push(dirPath)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.warn('[bridge] uninstall.step.failed', { step: 'completion_evidence', error: msg })
    result.errors.push({ step: 'completion_evidence', error: msg })
  }
}

/** Injection seam for tests: collaborators that would otherwise need a process-global module mock. */
export interface UninstallDeps {
  winStopDaemon?: typeof winStopDaemon
  deleteToken?: typeof deleteToken
  deleteAllTokens?: typeof deleteAllTokens
  execSync?: typeof execSync
  killProcess?: typeof process.kill
  removeHookBlock?: typeof removeHookBlock
  hasOtherLiveDaemonLock?: typeof hasOtherLiveDaemonLock
  sharedHelperIsReferenced?: typeof sharedHelperIsReferenced
  exit?: (code: number) => never
}

export async function runUninstall(opts: { all?: boolean; dryRun?: boolean; force?: boolean; json?: boolean }, deps: UninstallDeps = {}): Promise<void> {
  admitProfile()
  const { dryRun = false, force = false, json = false } = opts
  const stopWinDaemon = deps.winStopDaemon ?? winStopDaemon
  const removeToken = deps.deleteToken ?? deleteToken
  const removeAllTokens = deps.deleteAllTokens ?? deleteAllTokens
  const runExecSync = deps.execSync ?? execSync
  const killProcess = deps.killProcess ?? ((pid: number, signal?: string | number) => process.kill(pid, signal))
  const removeHook = deps.removeHookBlock ?? removeHookBlock
  const checkOtherLiveDaemonLock = deps.hasOtherLiveDaemonLock ?? hasOtherLiveDaemonLock
  const checkSharedHelperReferenced = deps.sharedHelperIsReferenced ?? sharedHelperIsReferenced
  const exitProcess = deps.exit ?? ((code: number) => process.exit(code))
  const windows = getTokenStorePlatform() === 'win32'
  const darwin = getTokenStorePlatform() === 'darwin'
  const removesAllDarwinProfiles = darwin && !process.env['BRIDGE_PROFILE']

  if (process.getuid !== undefined && process.getuid() === 0) {
    console.error('[bridge] uninstall.aborted.root_user — do not run uninstall as root')
    exitProcess(1)
  }

  if (!dryRun && !force && process.stdin.isTTY) {
    const confirmed = await promptConfirm(removesAllDarwinProfiles)
    if (!confirmed) {
      console.log('[bridge] uninstall.cancelled')
      exitProcess(0)
    }
  }

  console.log('[bridge] uninstall.start', { dryRun })

  const result: UninstallResult = {
    stopped: false,
    plistRemoved: false,
    wrapperRemoved: false,
    lockRemoved: false,
    logsRemoved: false,
    configRemoved: false,
    hookDescriptorRemoved: false,
    hookScriptRemoved: false,
    residueRemoved: false,
    storeExeRemoved: false,
    dirsRemoved: [],
    errors: [],
  }

  const artifacts = getAllArtifactPaths()
  const removeSharedMcpWrapper = canRemoveSharedMcpWrapper()
  const plistName = getPlistName()
  const plistLabel = plistName.replace('.plist', '')

  // Step 1: stop via launchctl bootout or the Windows supervisor handshake.
  if (!dryRun && windows) {
    const stop = stopWinDaemon({ purge: true })
    result.stopped = stop.ok
    if (!stop.ok) {
      result.errors.push({ step: 'daemon.stop', error: stop.reason })
      console.error(`[bridge] uninstall.daemon.stop_failed — ${stop.reason}`)
      if (force) console.error("[bridge] --force does not override a failed daemon stop; files and tokens were retained.")
      if (json) process.stdout.write(JSON.stringify(result, null, 2) + '\n')
      exitProcess(1)
    }
    console.log('[bridge] uninstall.daemon.stopped')
  } else if (!dryRun) {
    try {
      runExecSync(`launchctl bootout gui/$(id -u)/${plistLabel} 2>/dev/null`, { stdio: 'pipe', timeout: 5000 })
      console.log('[bridge] uninstall.daemon.stopped')
      result.stopped = true
    } catch {
      console.log('[bridge] uninstall.daemon.not_managed')
    }

    // Step 2: if PID still alive from lock file, SIGKILL after 3s
    if (existsSync(artifacts.lock)) {
      try {
        const { pid } = JSON.parse(readFileSync(artifacts.lock, 'utf-8')) as { pid: number }
        if (pid) {
          const deadline = Date.now() + 3000
          while (Date.now() < deadline) {
            try {
              killProcess(pid, 0) // probe — throws if dead
              await new Promise<void>((r) => setTimeout(r, 300))
            } catch {
              break
            }
          }
          try {
            killProcess(pid, 0) // still alive?
            killProcess(pid, 9)
            console.log('[bridge] uninstall.daemon.killed', { pid })
            result.stopped = true
          } catch {
            // already dead — good
            result.stopped = true
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        console.warn('[bridge] uninstall.daemon.kill_failed', { error: msg })
        result.errors.push({ step: 'daemon.kill', error: msg })
      }
    }
  } else {
    console.log('[bridge] uninstall.dry_run — would stop daemon via launchctl bootout')
  }

  // Step 3: remove plist
  result.plistRemoved = tryUnlink(artifacts.plist, dryRun, 'plist', result)

  // Step 4: remove wrapper
  result.wrapperRemoved = tryUnlink(artifacts.wrapper, dryRun, 'wrapper', result)

  // Step 5: remove lock
  result.lockRemoved = tryUnlink(artifacts.lock, dryRun, 'lock', result)

  // Step 6: remove logs
  const logOutRemoved = tryUnlink(artifacts.logOut, dryRun, 'log_out', result)
  const logErrRemoved = tryUnlink(artifacts.logErr, dryRun, 'log_err', result)
  const logLifecycleRemoved = tryUnlink(artifacts.logLifecycle, dryRun, 'log_lifecycle', result)
  result.logsRemoved = logOutRemoved && logErrRemoved && logLifecycleRemoved

  // Profile-owned residue which otherwise changes the next install's behaviour.
  const spawnManifestRemoved = tryUnlink(artifacts.spawnManifest, dryRun, 'spawn_manifest', result)
  const introSeenRemoved = tryUnlink(artifacts.introSeen, dryRun, 'intro_seen', result)
  const ownMcpWrapperRemoved = getActiveProfile() === null
    || tryUnlink(artifacts.mcpWrapper, dryRun, 'mcp_wrapper', result)
  const sharedMcpWrapperRemoved = !removeSharedMcpWrapper
    || tryUnlink(getSharedMcpWrapperPath(), dryRun, 'shared_mcp_wrapper', result)
  result.residueRemoved = spawnManifestRemoved && introSeenRemoved && ownMcpWrapperRemoved && sharedMcpWrapperRemoved

  let pendingDarwinTokenCleanup: DeleteTokenResult | null = null

  // Remove local credentials before removing the profile settings file.
  if (dryRun) {
    console.log(windows
      ? `[bridge] uninstall.dry_run — would delete Windows token files for ${opts.all ? 'all profiles' : 'the active profile'}`
      : removesAllDarwinProfiles
        ? '[bridge] uninstall.dry_run — would delete Keychain tokens for all profiles (including named profiles) and strip tokens from their settings files'
        : darwin
          ? '[bridge] uninstall.dry_run — would delete Keychain token entry for the active profile'
          : '[bridge] uninstall.dry_run — would strip token from the active profile settings file')
  } else if (windows && opts.all) {
    const allTokenCleanup = removeAllTokens()
    if (allTokenCleanup.status === 'failed') {
      result.errors.push({ step: 'token_cleanup_all', error: `${allTokenCleanup.failedCount} Windows token deletion(s) failed` })
      console.warn('[bridge] uninstall.token.all_dpapi_cleanup_failed', { failedCount: allTokenCleanup.failedCount })
    } else console.log('[bridge] uninstall.token.all_dpapi_cleanup_complete')
  } else {
    const tokenCleanup = removeToken()
    if (removesAllDarwinProfiles && tokenCleanup.keychain === 'failed') {
      // On unnamed macOS, Step 11 runs the full service sweep and confirms
      // global absence. Defer the per-profile Keychain verdict until then so
      // printed text and exit code agree when the sweep finishes cleanly.
      pendingDarwinTokenCleanup = tokenCleanup
    } else {
      reportTokenCleanupOutcome(tokenCleanup, result)
    }
  }

  if (!existsSync(artifacts.config)) {
    // already absent — idempotent
    result.configRemoved = true
  } else if (!dryRun) {
    try {
      const stat = lstatSync(artifacts.config)
      if (!stat.isFile()) {
        console.warn('[bridge] uninstall.config.not_regular_file', { path: artifacts.config })
        result.errors.push({ step: 'config', error: 'not a regular file — skipped (symlink attack guard)' })
      } else {
        unlinkSync(artifacts.config)
        console.log('[bridge] uninstall.config.removed', { path: artifacts.config })
        result.configRemoved = true
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.warn('[bridge] uninstall.step.failed', { step: 'config', error: msg })
      result.errors.push({ step: 'config', error: msg })
    }
  } else {
    console.log(`[bridge] uninstall.dry_run — would remove config (auth token): ${artifacts.config}`)
    result.configRemoved = true
  }

  // Completion evidence is the only recursively-owned profile artifact. Its
  // path is derived centrally and never accepted from a caller.
  tryRemoveEvidenceRoot(artifacts.completionEvidenceRoot, dryRun, result)

  // Step 7.5: remove hook artifacts
  result.hookDescriptorRemoved = tryUnlink(artifacts.hookDescriptor, dryRun, 'hook_descriptor', result)
  
  if (artifacts.hookScript && !checkOtherLiveDaemonLock()) { // shared cleanup only after every sibling is gone
    let blockRemoved = false
    if (!dryRun) {
      try {
        const statuses = []
        for (const target of HOOK_TARGETS) {
          // Recheck after every awaited removal: retain everything not yet
          // removed as soon as a sibling is admitted during filesystem work.
          if (checkOtherLiveDaemonLock()) break
          statuses.push(await removeHook(target))
        }
        const blockStatus = statuses.find(status => !['installed', 'already-present', 'target-missing'].includes(status)) ?? 'installed'
        // Note: InstallResult is shared by install and remove paths. 
        // In the remove path, 'already-present' means the block was already ABSENT (i.e. successfully not there).
        if (statuses.length !== HOOK_TARGETS.length || checkOtherLiveDaemonLock()) {
          console.log('[bridge] uninstall.shared_hooks.retained', { reason: 'sibling_admitted_during_cleanup' })
        } else if (blockStatus === 'installed' || blockStatus === 'already-present' || blockStatus === 'target-missing') {
          console.log('[bridge] uninstall.hook_block.removed', { status: blockStatus })
          blockRemoved = true
        } else {
          console.warn('[bridge] uninstall.step.refused', { step: 'hook_block', status: blockStatus })
          result.errors.push({ step: 'hook_block', error: `left the script in place because the block is still there (${blockStatus})` })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        console.warn('[bridge] uninstall.step.failed', { step: 'hook_block', error: msg })
        result.errors.push({ step: 'hook_block', error: `left the script in place because the block is still there (threw: ${msg})` })
      }
    } else {
      console.log(`[bridge] uninstall.dry_run — would remove hook block from settings`)
      blockRemoved = true
    }
    if (blockRemoved && !checkSharedHelperReferenced(artifacts.hookScript) && !checkOtherLiveDaemonLock()) {
      result.hookScriptRemoved = tryUnlink(artifacts.hookScript, dryRun, 'hook_script', result)
      const legacyRules = path.join(path.dirname(artifacts.hookScript), 'jerico-rules-hook.sh')
      if (!checkSharedHelperReferenced(legacyRules) && !checkOtherLiveDaemonLock()) tryUnlink(legacyRules, dryRun, 'rules_script', result)
    }
  } else if (artifacts.hookScript) {
    console.log('[bridge] uninstall.shared_hooks.retained', { reason: 'other_profile_live_or_unknown' })
  }

  // These paths are private to the stopped profile; remove only known files.
  for (const name of ['jerico-hook.sh', 'jerico-rules-hook.sh']) {
    tryUnlink(path.join(getProcessHooksDir(), name), dryRun, 'process_hook', result)
  }
  tryUnlink(path.join(getAgyHooksDir(), '.agents', 'hooks.json'), dryRun, 'agy_hooks', result)

  // Step 8: prod-only — remove update lock + state (not profile-isolated)
  if (artifacts.updateLock) tryUnlink(artifacts.updateLock, dryRun, 'update_lock', result)
  if (artifacts.updateState) tryUnlink(artifacts.updateState, dryRun, 'update_state', result)

  if (process.platform === 'win32') {
    tryUnlink(getSupervisorStatePath(), dryRun, 'supervisor_state', result)
    tryUnlink(getSupervisorStopPath(), dryRun, 'supervisor_stop', result)
  }

  if (windows) {
    try {
      if (!dryRun) removeStoreExeCopy(getStoreExeCopyPath())
      result.storeExeRemoved = true
      // Empty-only rmdir of the profile's bin dir once the exe copy and lock file are gone.
      tryRmdir(path.dirname(getStoreExeCopyPath()), dryRun, result)
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      result.errors.push({ step: 'store_exe', error })
      console.warn('[bridge] uninstall.store_exe.failed', { error })
    }
  }

  // Step 9: rmdir daemon-owned parent directories if empty.
  const bridgeDir = path.dirname(artifacts.lock)
  tryRmdir(path.dirname(artifacts.mcpWrapper), dryRun, result)
  tryRmdir(bridgeDir, dryRun, result)

  // Step 10: rmdir ~/.jerico/profiles/<p>/ + ~/.jerico/ if empty
  const profileEnv = process.env['BRIDGE_PROFILE']
  const jericoDir = profileEnv
    ? path.resolve(path.dirname(artifacts.config), '..', '..')
    : path.dirname(artifacts.config)
  if (profileEnv) {
    tryRmdir(path.join(jericoDir, 'profiles', profileEnv), dryRun, result)
    tryRmdir(path.join(jericoDir, 'profiles'), dryRun, result)
  }
  tryRmdir(jericoDir, dryRun, result)

  // Step 11: global uninstall — clean up all profile Keychain entries and settings.
  // Runs even if earlier steps failed (SPEC-OPUS 4.3).
  if (!dryRun && !windows && !profileEnv) {
    const allTokenCleanup = removeAllTokens()
    if (pendingDarwinTokenCleanup) {
      reportTokenCleanupOutcome(
        pendingDarwinTokenCleanup,
        result,
        isGlobalDarwinKeychainSweepConfirmedClean(allTokenCleanup),
      )
      pendingDarwinTokenCleanup = null
    }
    if (allTokenCleanup.status === 'failed') {
      const storeSummary = formatRemainingStores(allTokenCleanup.remainingStores)
      const errorText = storeSummary
        ? `${storeSummary}. Other files may already be removed; running uninstall again is safe.`
        : `${allTokenCleanup.failedCount} Keychain deletion(s) failed. Other files may already be removed; running uninstall again is safe.`
      result.errors.push({ step: 'token_cleanup_all', error: errorText })
      console.warn('[bridge] uninstall.token.all_keychain_cleanup_failed', {
        failedCount: allTokenCleanup.failedCount,
        ...(allTokenCleanup.remainingStores ? { remainingStores: allTokenCleanup.remainingStores } : {}),
      })
      console.error(`[bridge] Global token cleanup incomplete (${storeSummary || `${allTokenCleanup.failedCount} failure(s)`}). Other files may already be removed; running uninstall again is safe.`)
    } else console.log('[bridge] uninstall.token.all_keychain_cleanup_complete', { status: allTokenCleanup.status })
  }

  const removedCount = [result.plistRemoved, result.wrapperRemoved, result.lockRemoved, result.logsRemoved, result.configRemoved].filter(Boolean).length
  console.log('[bridge] uninstall.complete', { removedCount, errorCount: result.errors.length, dryRun })

  if (json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n')
  }

  exitProcess(result.errors.length > 0 ? 1 : 0)
}

function isGlobalDarwinKeychainSweepConfirmedClean(res: DeleteAllTokensResult): boolean {
  if (res.status === 'deleted') return true
  if (res.status === 'failed' && res.remainingStores && res.remainingStores.length > 0) {
    return !res.remainingStores.some((s) => s.store === 'keychain')
  }
  return false
}

function reportTokenCleanupOutcome(
  tokenCleanup: DeleteTokenResult,
  result: UninstallResult,
  keychainResolvedByGlobalSweep = false,
): void {
  const effectiveKeychain = keychainResolvedByGlobalSweep && tokenCleanup.keychain === 'failed'
    ? 'deleted'
    : tokenCleanup.keychain
  const effectiveRemainingStores = keychainResolvedByGlobalSweep
    ? tokenCleanup.remainingStores?.filter((s) => s.store !== 'keychain')
    : tokenCleanup.remainingStores
  const tokenStatus = {
    file: tokenCleanup.file.status,
    ...(tokenCleanup.legacyFile ? { legacyFile: tokenCleanup.legacyFile.status } : {}),
    ...(tokenCleanup.tempResidue ? { tempResidue: tokenCleanup.tempResidue.status } : {}),
    keychain: effectiveKeychain,
    ...(tokenCleanup.dpapi ? { dpapi: tokenCleanup.dpapi } : {}),
  }
  const tokenFailed = tokenCleanup.file.status === 'failed'
    || tokenCleanup.legacyFile?.status === 'failed'
    || tokenCleanup.tempResidue?.status === 'failed'
    || effectiveKeychain === 'failed'
    || tokenCleanup.dpapi === 'failed'
  if (tokenFailed) {
    const storeSummary = formatRemainingStores(effectiveRemainingStores)
    const detail = storeSummary
      ? `${storeSummary}. Other files may already be removed; running uninstall again is safe.`
      : `file=${tokenCleanup.file.status === 'failed' ? tokenCleanup.file.code : tokenCleanup.file.status}; keychain=${effectiveKeychain}`
    result.errors.push({ step: 'token_cleanup', error: tokenCleanup.dpapi ? `${detail}; dpapi=${tokenCleanup.dpapi}` : detail })
    console.warn('[bridge] uninstall.token.cleanup_failed', {
      ...tokenStatus,
      ...(effectiveRemainingStores && effectiveRemainingStores.length > 0 ? { remainingStores: effectiveRemainingStores } : {}),
    })
    if (storeSummary) {
      console.error(`[bridge] Token cleanup incomplete (${storeSummary}). Other files may already be removed; running uninstall again is safe.`)
    }
  } else {
    console.log('[bridge] uninstall.token.cleanup_complete', tokenStatus)
  }
}

function formatRemainingStores(stores?: RemainingStoreCount[]): string {
  if (!stores || stores.length === 0) return ''
  return stores.map((s) => `${s.store}: ${s.count}`).join(', ')
}

async function promptConfirm(removesAllProfiles: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    process.stdout.write(
      removesAllProfiles
        ? 'This will stop the daemon, remove the login service, delete auth tokens for\n' +
          'all profiles (including named profiles such as dev), config, logs, and\n' +
          'wrapper script. This cannot be undone.\n' +
          'Type "yes" to continue: '
        : 'This will stop the daemon, remove the login service, delete the auth token,\n' +
          'config, logs, and wrapper script. This cannot be undone.\n' +
          'Type "yes" to continue: ',
    )
    let input = ''
    process.stdin.setEncoding('utf-8')
    process.stdin.resume()
    process.stdin.on('data', (chunk: string) => {
      input += chunk
      if (input.includes('\n')) {
        process.stdin.pause()
        resolve(input.trim().toLowerCase() === 'yes')
      }
    })
  })
}
