import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import which from 'which'
import type { BridgeConfig } from '../config.js'
import { getConfigPath } from '../profile.js'

import { PI_MANUAL_VERSION, PI_MODEL_LIMIT, PI_THINKING_LEVELS, isPiThinkingLevel, splitPiModelId, type PiModelInventory, type PiThinkingLevel } from '@jerico/shared'

const exec = promisify(execFile)

export interface PiRuntime {
  version: string
  entry: string
  node: string
  env: Record<string, string>
}

export interface PiManualLaunch {
  binary: string
  cwd: string
  args: string[]
  env: Record<string, string>
}

const resourceFlags = [
  '--no-approve', '--no-extensions', '--no-mcp', '--no-skills',
  '--no-prompt-templates', '--no-themes', '--no-context-files',
]

function cleanEnvironment(): Record<string, string> {
  // Drop relative PATH entries so qualification and the child cannot pick up
  // executables from the project itself through an implicit PATH lookup.
  const env: Record<string, string> = {
    PATH: (process.env.PATH ?? '').split(path.delimiter).filter(dir => path.isAbsolute(dir)).join(path.delimiter),
  }
  for (const key of ['LANG', 'LC_ALL', 'LC_CTYPE', 'TZ']) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  return env
}

/** Finds Pi for either mode. Which mode may use it is decided by the caller. */
export async function detectPiRuntime(config: Pick<BridgeConfig, 'piManualPilot' | 'piGoverned' | 'agentPaths'>): Promise<PiRuntime | undefined> {
  if ((config.piManualPilot !== true && config.piGoverned !== true) || process.platform === 'win32') return
  try {
    const env = cleanEnvironment()
    if (!env.PATH) return
    const executable = config.agentPaths?.pi ?? which.sync('pi', { path: env.PATH })
    if (!path.isAbsolute(executable)) return
    fs.accessSync(executable, fs.constants.X_OK)
    const entry = fs.realpathSync(executable)
    const packageDir = path.resolve(path.dirname(entry), '../..')
    const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'))
    if (manifest.name !== '@earendil-works/pi-coding-agent' || manifest.version !== PI_MANUAL_VERSION
      || manifest.bin?.pi !== 'dist/bundle/cli.js' || entry !== path.join(packageDir, manifest.bin.pi)) return

    // The official launcher uses /usr/bin/env node. Test the exact executable
    // resolved from the daemon's PATH and use it explicitly in the PTY.
    const node = which.sync('node', { path: env.PATH })
    const run = async (args: string[]) => {
      const { stdout } = await exec(node, args, { cwd: packageDir, env, encoding: 'utf8', timeout: 3_000, maxBuffer: 4096 })
      return stdout.trim()
    }
    const version = /^v(\d+)\.(\d+)\.\d+$/.exec(await run(['--version']))
    if (!version || Number(version[1]) < 22 || (Number(version[1]) === 22 && Number(version[2]) < 19)) return
    if (await run([entry, '--version']) !== PI_MANUAL_VERSION) return
    return { version: PI_MANUAL_VERSION, entry, node, env }
  } catch {
    return undefined
  }
}

function privateDirectory(parent: string, name: string): string {
  const dir = path.join(parent, name)
  try { fs.mkdirSync(dir, { mode: 0o700 }) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  const stat = fs.lstatSync(dir)
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
    throw new Error('unsafe_pi_scope')
  }
  return dir
}

function prepareWorkspace(runtime: PiRuntime, workspaceId: string, configPath: string) {
  const profileDir = fs.realpathSync(path.dirname(configPath))
  const root = privateDirectory(profileDir, 'pi-manual')
  const workspace = privateDirectory(root, createHash('sha256').update(workspaceId).digest('hex'))
  const agentDir = privateDirectory(workspace, 'agent')
  for (const name of ['auth.json', 'settings.json', 'models.json', 'SYSTEM.md', 'APPEND_SYSTEM.md']) {
    const existing = fs.lstatSync(path.join(agentDir, name), { throwIfNoEntry: false })
    if (existing && (!existing.isFile() || existing.uid !== process.getuid?.() || existing.nlink !== 1)) {
      throw new Error('unsafe_pi_scope')
    }
  }
  const home = privateDirectory(workspace, 'home')
  const sessions = privateDirectory(workspace, 'sessions')
  const tmp = privateDirectory(workspace, 'tmp')
  const env = { ...runtime.env, HOME: home, SHELL: '/bin/sh', TMPDIR: tmp, TERM: 'xterm-256color', COLORTERM: 'truecolor' }
  return { workspace, agentDir, sessions, env }
}

export function preparePiManualLaunch(
  runtime: PiRuntime,
  binding: string,
  workspaceId: string,
  projectId: string,
  configPath = getConfigPath(),
): PiManualLaunch {
  if (!path.isAbsolute(binding)) throw new Error('pi_project_path_missing')
  const cwd = fs.realpathSync(binding)
  if (!fs.statSync(cwd).isDirectory()) throw new Error('pi_project_path_missing')

  const workspace = prepareWorkspace(runtime, workspaceId, configPath)
  // Pi's /resume includes other directories when requested. Limit even that
  // view to this project and canonical cwd, including after a project relink.
  const scope = createHash('sha256').update(JSON.stringify([projectId, cwd])).digest('hex')
  return buildPiLaunch(runtime, workspace, cwd, scope)
}

export function preparePiWorkspaceManualLaunch(
  runtime: PiRuntime, workspaceId: string, configPath = getConfigPath(),
): PiManualLaunch {
  const workspace = prepareWorkspace(runtime, workspaceId, configPath)
  // All parents start at the canonical daemon profile. privateDirectory
  // refuses symlinks, foreign ownership and group/world access.
  const cwd = privateDirectory(workspace.workspace, 'cwd')
  return buildPiLaunch(runtime, workspace, cwd, 'workspace')
}

/** The login of the workspace, shared with manual Pi, and a private parent for governed launches. */
export function preparePiGovernedScope(runtime: PiRuntime, workspaceId: string, configPath = getConfigPath()): { agentDir: string; governed: string } {
  const { workspace, agentDir } = prepareWorkspace(runtime, workspaceId, configPath)
  return { agentDir, governed: privateDirectory(workspace, 'governed') }
}

function buildPiLaunch(
  runtime: PiRuntime, { agentDir, sessions, env }: ReturnType<typeof prepareWorkspace>, cwd: string, scope: string,
): PiManualLaunch {
  const sessionDir = privateDirectory(sessions, scope)
  return {
    binary: runtime.node,
    cwd,
    args: [runtime.entry, '--agent-dir', agentDir, '--session-dir', sessionDir, ...resourceFlags],
    env,
  }
}

const tableHeader = /^provider\s+model\s+context\s+max-out\s+thinking\s+images\s*$/
const tableStats = /^[\d.]+[KM]?\s+[\d.]+[KM]?\s+(?:yes|no)\s+(?:yes|no)\s*$/
const noModels = 'No models available. Use /login to log into a provider via OAuth or API key.'

export function parsePiModelInventory(stdout: string, stderr: string): PiModelInventory {
  const output = stdout.trim()
  const [header = '', ...rows] = output.split(/\r?\n/)
  const diagnostics = stderr.trim()
  if (header === `${noModels} See:` && (!diagnostics || diagnostics === `Warning: ${output}`)) {
    return { status: 'empty', models: [] }
  }
  if (!tableHeader.test(header)) return { status: 'error', models: [] }
  const modelOffset = header.indexOf('model')
  const contextOffset = header.indexOf('context')

  // Pi resolves CLI references case-insensitively. Omit case collisions so
  // the picker never promises an identity the pinned CLI cannot distinguish.
  const ids = new Map<string, string | null>()
  let partial = !!diagnostics || rows.length === 0
  for (const row of rows) {
    const provider = row.slice(0, modelOffset).trimEnd()
    const model = row.slice(modelOffset, contextOffset).trimEnd()
    const id = `${provider}/${model}`
    if (!tableStats.test(row.slice(contextOffset)) || !splitPiModelId(id)) {
      partial = true
      continue
    }
    const key = id.toLowerCase()
    const previous = ids.get(key)
    if (previous !== undefined && previous !== id) {
      ids.set(key, null)
      partial = true
    } else {
      ids.set(key, id)
    }
  }
  const models = [...ids.values()].filter((id): id is string => id !== null)
  return {
    status: partial || models.length > PI_MODEL_LIMIT ? 'partial' : 'ready',
    models: models.slice(0, PI_MODEL_LIMIT),
  }
}

const probeTimeout = 5_000
const probeOutputLimit = 256 * 1024

function probePiThinkingLevels(
  node: string,
  args: string[],
  options: { cwd: string; env: Record<string, string> },
  identity: { provider: string; model: string },
  requested?: PiThinkingLevel,
): Promise<PiThinkingLevel[] | undefined> {
  return new Promise(resolve => {
    const child = spawn(node, args, options)
    let output = ''
    let bytes = 0
    let thinkingLevels: PiThinkingLevel[] | undefined
    let state: { reasoning: boolean; level: unknown } | undefined
    let result: PiThinkingLevel[] | undefined
    let finished = false

    const timer = setTimeout(() => child.kill('SIGKILL'), probeTimeout)
    child.once('error', () => child.kill('SIGKILL'))
    child.stdin.on('error', () => child.kill('SIGKILL'))
    child.once('close', code => {
      clearTimeout(timer)
      resolve(code === 0 ? result : undefined)
    })
    const count = (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > probeOutputLimit) child.kill('SIGKILL')
      return bytes <= probeOutputLimit
    }
    child.stderr.on('data', count)
    child.stdout.on('data', (chunk: Buffer) => {
      if (!count(chunk) || finished) return
      output += chunk.toString('utf8')
      let newline: number
      while ((newline = output.indexOf('\n')) >= 0) {
        const line = output.slice(0, newline)
        output = output.slice(newline + 1)
        try {
          const reply = JSON.parse(line)
          if (reply?.type !== 'response' || reply.success !== true) continue
          if (reply.id === 'state' && reply.command === 'get_state') {
            const model = reply.data?.model
            if (model?.provider !== identity.provider || model.id !== identity.model
              || typeof model.reasoning !== 'boolean') continue
            state = { reasoning: model.reasoning, level: reply.data.thinkingLevel }
          }
          if (reply.id === 'levels' && reply.command === 'get_available_thinking_levels') {
            const levels: unknown = reply.data?.levels
            if (Array.isArray(levels) && levels.length <= PI_THINKING_LEVELS.length
              && levels.every(isPiThinkingLevel) && new Set(levels).size === levels.length) {
              thinkingLevels = levels
            }
          }
        } catch {
          // Diagnostics are private. Only the two correlated RPC responses are consumed.
        }
        if (state && thinkingLevels) {
          const levels = state.reasoning ? thinkingLevels : []
          if (requested === undefined || !levels.includes(requested) || state.level === requested) result = levels
          finished = true
          child.stdin.end()
          return
        }
      }
    })
    // Keep stdin open through startup and until both replies have arrived.
    child.stdin.write('{"id":"state","type":"get_state"}\n{"id":"levels","type":"get_available_thinking_levels"}\n')
  })
}

let activeProbes = 0

export async function discoverPiModels(
  runtime: PiRuntime,
  workspaceId: string,
  configPath = getConfigPath(),
  selection?: { model: string; effort?: PiThinkingLevel },
): Promise<PiModelInventory> {
  if (activeProbes >= 4) return { status: 'busy', models: [] }
  activeProbes++
  try {
    const { workspace, agentDir, sessions, env } = prepareWorkspace(runtime, workspaceId, configPath)
    const cwd = privateDirectory(workspace, 'inventory')
    const sessionDir = privateDirectory(sessions, 'inventory')
    // Offline mode disables catalog refresh and package installation. Node's
    // permission mode also denies child processes (including command-backed
    // config values) and limits writes to the private workspace profile.
    const args = [
      '--permission', '--allow-fs-read=*', `--allow-fs-write=${workspace}`,
      runtime.entry, '--agent-dir', agentDir, '--session-dir', sessionDir,
      ...resourceFlags, '--offline',
    ]
    const { stdout, stderr } = await exec(runtime.node, [...args, '--list-models'], {
      cwd, env, encoding: 'utf8', timeout: probeTimeout, killSignal: 'SIGKILL', maxBuffer: probeOutputLimit,
    })
    const inventory = parsePiModelInventory(stdout, stderr)
    if (!selection || (inventory.status !== 'ready' && inventory.status !== 'partial')
      || !inventory.models.includes(selection.model)) return inventory

    const identity = splitPiModelId(selection.model)!
    const rpcArgs = [...args, '--mode', 'rpc', '--no-session', '--provider', identity.provider, '--model', identity.model]
    if (selection.effort !== undefined) rpcArgs.push('--thinking', selection.effort)
    const thinkingLevels = await probePiThinkingLevels(runtime.node, rpcArgs, { cwd, env }, identity, selection.effort)
    return { ...inventory, thinkingLevels }
  } catch {
    // Pi diagnostics may contain profile file paths or configuration values.
    return { status: 'error', models: [] }
  } finally {
    activeProbes--
  }
}

export async function pinPiLaunchModel(
  launch: PiManualLaunch, runtime: PiRuntime, workspaceId: string, id: string, configPath = getConfigPath(),
  effort?: PiThinkingLevel,
): Promise<'pi_model_unavailable' | 'pi_model_inventory_unavailable' | 'pi_effort_unavailable' | 'pi_effort_unsupported' | undefined> {
  const identity = splitPiModelId(id)
  if (!identity) return 'pi_model_unavailable'
  const inventory = await discoverPiModels(runtime, workspaceId, configPath, effort === undefined ? undefined : { model: id, effort })
  if (inventory.status !== 'ready' && inventory.status !== 'partial' && inventory.status !== 'empty') {
    return 'pi_model_inventory_unavailable'
  }
  if (!inventory.models.includes(id)) return 'pi_model_unavailable'
  if (effort !== undefined) {
    if (!inventory.thinkingLevels) return 'pi_effort_unavailable'
    if (!inventory.thinkingLevels.includes(effort)) return 'pi_effort_unsupported'
    // Use the same offline startup catalog as the check. Provider requests
    // during the interactive session still use the model's configured endpoint.
    launch.args.push('--offline', '--thinking', effort)
  }
  launch.args.push('--provider', identity.provider, '--model', identity.model)
}
