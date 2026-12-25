// Prepares one governed Pi process. Every file that will run is compared with a
// stored hash, and every directory it may write is private to this user.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import which from 'which'
import {
  PI_GOVERNED_VERSIONS, PI_PROFILE_ACCESS, splitPiModelId,
  type PiGovernedLaunchRefusal, type PiGovernedSpawnFrame, type ServerDaemonCapabilities,
} from '@jerico/shared'
import type { BridgeConfig } from '../config.js'
import { getConfigPath } from '../profile.js'
import { filterEnv } from './env-filter.js'
import { createControlDirectory, PiGovernedControl, startFrameFits, type PiGovernedStart } from './pi-governed-control.js'
import type { PiGovernedSelection } from './pi-governed-paths.js'
import { detectPiRuntime, pinPiLaunchModel, preparePiGovernedScope, type PiManualLaunch, type PiRuntime } from './pi-manual.js'

const adapterNames = ['pi-governed-supervisor.cjs', 'pi-governed-session.cjs', 'pi-governed-files.cjs'] as const
const assetNames = [...adapterNames, 'bridge-mcp.cjs'] as const
export type PiGovernedAssetHashes = Record<typeof assetNames[number], string>
declare const __JERICO_PI_GOVERNED_ASSET_HASHES__: PiGovernedAssetHashes | undefined

/** Manifest and bundled JavaScript of each checked npm release, with relative names. */
const piReleaseHashes: Record<typeof PI_GOVERNED_VERSIONS[number], string> = {
  '1.7.0': 'c1246015aff68032b8f73b09e29c0f96176fc13a78ca922fd72d658ead1462e5',
}

/** Tests replace the installation. Production never passes this. */
export interface PiGovernedInstall {
  /** The daemon entry, next to the adapter files. */
  entry?: string
  hashes?: PiGovernedAssetHashes
  releases?: Readonly<Record<string, string>>
  configPath?: string
  packaged?: boolean
  /** Directory of the packaged files. */
  snapshot?: string
  platform?: NodeJS.Platform
  detect?: typeof detectPiRuntime
  pin?: typeof pinPiLaunchModel
  controlDirectory?: typeof createControlDirectory
}

type PiGovernedConfig = Pick<BridgeConfig, 'piGoverned' | 'piManualPilot' | 'agentPaths'>

export interface PiGovernedLaunch extends PiManualLaunch {
  governed: PiGovernedControl
  /** Ends the channel, and removes the private directory once the processes are gone. */
  dispose(): void
}

export class PiGovernedRefusal extends Error {
  constructor(readonly code: PiGovernedLaunchRefusal) { super(code) }
}

const sha256 = (content: Buffer): string => createHash('sha256').update(content).digest('hex')

/** A file that only this user or root can replace. */
function trustedFile(file: string, maxBytes: number): Buffer {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.size === 0 || stat.size > maxBytes || (stat.mode & 0o022) !== 0
    || (stat.uid !== process.getuid?.() && stat.uid !== 0)) throw new Error('unsafe_file')
  return fs.readFileSync(file)
}

function piReleaseDigest(packageDir: string): string {
  const files = ['package.json']
  for (const dir of ['dist/bundle', 'dist/bundle/chunks']) {
    for (const entry of fs.readdirSync(path.join(packageDir, dir), { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name === 'chunks' && dir === 'dist/bundle') continue
      if (!entry.isFile() || files.length > 400) throw new Error('unexpected_file')
      files.push(`${dir}/${entry.name}`)
    }
  }
  // This manifest would change how Node loads the bundle.
  if (fs.existsSync(path.join(packageDir, 'dist/package.json'))) throw new Error('unexpected_file')
  const digest = createHash('sha256')
  for (const file of files.sort()) {
    digest.update(`${file}\0`).update(createHash('sha256').update(trustedFile(path.join(packageDir, file), 32 * 1024 * 1024)).digest())
  }
  return digest.digest('hex')
}

export function isCheckedPiRelease(runtime: Pick<PiRuntime, 'entry' | 'version'>, releases: Readonly<Record<string, string>> = piReleaseHashes): boolean {
  const expected = releases[runtime.version]
  try { return !!expected && piReleaseDigest(path.resolve(path.dirname(runtime.entry), '../..')) === expected }
  catch { return false }
}

interface Assets {
  /** Directory with the adapter files, when they can run from where they are. */
  dir?: string
  /** Packaged daemon: the files are in its snapshot and are copied for each launch. */
  contents?: Array<{ name: string; content: Buffer }>
  executable?: string
}

/** The adapter files of this daemon build. A missing or changed file is an error. */
function checkedAssets(install: PiGovernedInstall): Assets {
  const hashes = install.hashes ?? (typeof __JERICO_PI_GOVERNED_ASSET_HASHES__ === 'undefined' ? undefined : __JERICO_PI_GOVERNED_ASSET_HASHES__)
  if (!hashes) throw new Error('no_build_hashes')
  const read = (dir: string, name: typeof assetNames[number], trusted: boolean) => {
    const file = path.join(dir, name)
    const content = trusted ? trustedFile(file, 16 * 1024 * 1024) : fs.readFileSync(file)
    if (sha256(content) !== hashes[name]) throw new Error('changed_file')
    return { name, content }
  }
  if (install.packaged ?? 'pkg' in process) {
    const executable = process.execPath
    if (!path.isAbsolute(executable) || fs.realpathSync(executable) !== executable) throw new Error('unsafe_file')
    // The snapshot is inside this executable. Its own MCP server is started as a subcommand.
    return { executable, contents: adapterNames.map(name => read(install.snapshot ?? __dirname, name, false)) }
  }
  const entry = install.entry ?? process.argv[1]
  if (!entry || !path.isAbsolute(entry)) throw new Error('no_daemon_entry')
  const dir = path.dirname(fs.realpathSync(entry))
  for (const name of assetNames) read(dir, name, true)
  return { dir }
}

/**
 * The conditions for `piWorkerV1` and `piProjectOrchestratorV1`. The peer part
 * belongs to one connection, so a daemon asks again after every reconnect.
 */
export async function detectPiGoverned(
  config: PiGovernedConfig, peer: ServerDaemonCapabilities | undefined, install: PiGovernedInstall = {},
): Promise<boolean> {
  if (peer?.piGovernedV1 !== true || peer.piLaunchEffortV1 !== true || peer.rulesContextAckV1 !== true || config.piGoverned !== true) return false
  const platform = install.platform ?? process.platform
  if (platform !== 'darwin' && platform !== 'linux') return false
  try {
    checkedAssets(install)
    const control = (install.controlDirectory ?? createControlDirectory)()
    if (!control) return false
    fs.rmSync(control, { recursive: true, force: true })
    const runtime = await (install.detect ?? detectPiRuntime)(config)
    return !!runtime && (PI_GOVERNED_VERSIONS as readonly string[]).includes(runtime.version) && isCheckedPiRelease(runtime, install.releases)
  } catch {
    return false
  }
}

/** What a Claude panel's shell has, without any identity of this daemon or its children. */
export function piShellEnvironment(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const { env } = filterEnv(source, 'pi')
  for (const key of Object.keys(env)) if (key.startsWith('BRIDGE_') || key.startsWith('JERICO_')) delete env[key]
  return { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' }
}

/** Directories with Jerico's own logins and tokens. A project folder can contain them, for example a home directory. */
function deniedDirectories(configPath: string): string[] {
  const home = process.env.HOME || os.homedir()
  const denied = new Set<string>()
  for (const dir of [path.dirname(configPath), path.join(home, '.jerico'), path.join(home, '.bridge')]) {
    try { denied.add(fs.realpathSync(dir)) } catch { /* does not exist */ }
  }
  return [...denied]
}

/**
 * Prepares everything except the process itself. `current` is asked after every
 * wait: a closed socket or a cancelled attempt ends the launch with `undefined`.
 * The frame has passed `piGovernedSpawnRefusal`.
 */
export async function preparePiGovernedLaunch(
  config: PiGovernedConfig, frame: PiGovernedSpawnFrame, serverOrigin: string, current: () => boolean, install: PiGovernedInstall = {},
): Promise<PiGovernedLaunch | undefined> {
  const refuse = (code: PiGovernedLaunchRefusal): never => { throw new PiGovernedRefusal(code) }
  const configPath = install.configPath ?? getConfigPath()
  if (config.piGoverned !== true) return refuse('pi_governed_unavailable')
  let cwd: string
  try {
    cwd = fs.realpathSync(frame.daemonLocalPath)
    if (!fs.statSync(cwd).isDirectory()) throw new Error()
  } catch { return refuse('pi_governed_request_invalid') }
  // Node reads an asterisk in a permission path as a pattern.
  if (cwd.includes('*') || cwd === '/') return refuse('pi_governed_request_invalid')

  const identity = splitPiModelId(frame.model)
  if (!identity) return refuse('pi_model_invalid')
  const start: PiGovernedStart = {
    profile: frame.role, provider: identity.provider, modelId: identity.model, effort: frame.piEffort,
    systemPrompt: frame.systemPrompt, rules: frame.rules,
  }
  if (!startFrameFits(start)) return refuse('pi_governed_request_invalid')

  let assets: Assets
  try { assets = checkedAssets(install) } catch { return refuse('pi_runtime_unverified') }
  const runtime = await (install.detect ?? detectPiRuntime)(config)
  if (!current()) return undefined
  if (!runtime || !(PI_GOVERNED_VERSIONS as readonly string[]).includes(runtime.version)) return refuse('pi_governed_unavailable')
  if (!isCheckedPiRelease(runtime, install.releases)) return refuse('pi_runtime_unverified')

  let scope: ReturnType<typeof preparePiGovernedScope>
  try { scope = preparePiGovernedScope(runtime, frame.workspaceId, configPath) } catch { return refuse('pi_governed_unavailable') }
  const refusal = await (install.pin ?? pinPiLaunchModel)({ binary: runtime.node, cwd, args: [], env: {} }, runtime, frame.workspaceId, frame.model, configPath, frame.piEffort)
  if (!current()) return undefined
  if (refusal) return refuse(refusal)

  const launchDir = fs.mkdtempSync(path.join(scope.governed, 'governed-'))
  const created = fs.lstatSync(launchDir)
  const remove = (): void => {
    const now = fs.lstatSync(launchDir, { throwIfNoEntry: false })
    if (now?.isDirectory() && now.dev === created.dev && now.ino === created.ino) fs.rmSync(launchDir, { recursive: true, force: true })
  }
  let control: PiGovernedControl | undefined
  try {
    const scratch = path.join(launchDir, 'home')
    fs.mkdirSync(scratch, { mode: 0o700 })
    const runDir = assets.dir ?? path.join(launchDir, 'runtime')
    if (assets.contents) {
      fs.mkdirSync(runDir, { mode: 0o700 })
      for (const { name, content } of assets.contents) fs.writeFileSync(path.join(runDir, name), content, { flag: 'wx', mode: 0o400 })
    }
    const git = which.sync('git', { path: runtime.env.PATH, nothrow: true })
    const selection: PiGovernedSelection = {
      sdkEntry: path.join(path.dirname(runtime.entry), 'index.js'), enrollment: scope.agentDir, scratch, cwd,
      denied: deniedDirectories(configPath), ...(git ? { git } : {}),
    }
    control = await PiGovernedControl.listen(start)
    if (!current()) { control.end(); remove(); return undefined }
    const governed = control
    return {
      binary: runtime.node, cwd, args: [path.join(runDir, adapterNames[0])], governed,
      dispose: () => {
        governed.end()
        // The supervisor removes it too. This covers a supervisor that was killed.
        setTimeout(remove, 5000).unref?.()
      },
      env: {
        PATH: path.dirname(runtime.node), HOME: scratch, TMPDIR: scratch, TERM: 'xterm-256color', SHELL: '/bin/sh',
        BRIDGE_SERVER_URL: serverOrigin, BRIDGE_PANEL_CREDENTIAL: frame.panelCredential,
        BRIDGE_WORKSPACE_ID: frame.workspaceId, BRIDGE_PROJECT_ID: frame.projectId,
        BRIDGE_PANEL_ID: frame.agentId, BRIDGE_SPAWN_ATTEMPT_ID: frame.spawnAttemptId,
        ...(assets.executable ? { JERICO_PI_PACKAGED_MCP: assets.executable } : {}),
        ...control.env,
        JERICO_PI_SESSION: JSON.stringify(selection),
        ...(PI_PROFILE_ACCESS[frame.role].shell ? { JERICO_PI_SHELL_ENV: JSON.stringify(piShellEnvironment()) } : {}),
      },
    }
  } catch {
    control?.end()
    remove()
    return refuse('pi_governed_unavailable')
  }
}
