import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { detectPiRuntime, parsePiModelInventory, preparePiManualLaunch, preparePiWorkspaceManualLaunch } from '../pty/pi-manual.js'
import { getConfigPath } from '../profile.js'
import { PtyManager } from '../pty/manager.js'
import { SimulatorManager } from '../simulator/manager.js'
import { __test_handleMessage, __test_setCachedAgents, buildReadyCapabilities } from '../ws/client.js'

let root: string
let shellPath: string
let home: string
let pi: string
let node: string
let project: string

beforeEach(() => {
  shellPath = process.env.PATH ?? ''
  home = process.env.HOME ?? ''
  root = mkdtempSync(join(tmpdir(), 'jerico-pi-test-'))
  const bin = join(root, 'bin')
  const pkg = join(root, 'pi-coding-agent')
  const entry = join(pkg, 'dist', 'bundle', 'cli.js')
  project = join(root, 'project')
  mkdirSync(bin)
  mkdirSync(project)
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({
    name: '@earendil-works/pi-coding-agent', version: '1.7.0', bin: { pi: 'dist/bundle/cli.js' },
  }))
  writeFileSync(entry, '1.7.0\n', { mode: 0o700 })
  pi = join(bin, 'pi')
  node = join(bin, 'node')
  if (process.platform === 'win32') return
  symlinkSync(entry, pi)
  writeFileSync(node, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo v22.19.0; else /bin/cat "$1"; fi\n', { mode: 0o700 })
  process.env.PATH = bin
  process.env.HOME = root
  mkdirSync(dirname(getConfigPath()), { recursive: true })
})

afterEach(() => {
  process.env.PATH = shellPath
  process.env.HOME = home
  __test_setCachedAgents([])
  rmSync(root, { recursive: true, force: true })
})

test('qualifies the opted-in exact npm entry and daemon PATH interpreter', async () => {
  if (process.platform === 'win32') return
  expect(await detectPiRuntime({})).toBeUndefined()
  expect((await detectPiRuntime({ piManualPilot: true }))?.node).toBe(node)
  expect((await detectPiRuntime({ piManualPilot: true, agentPaths: { pi } }))?.entry).toBe(realpathSync(pi))
  expect(await detectPiRuntime({ piManualPilot: true, agentPaths: { pi: join(root, 'missing') } })).toBeUndefined()

  writeFileSync(node, '#!/bin/sh\necho v22.18.9\n')
  expect(await detectPiRuntime({ piManualPilot: true })).toBeUndefined()
  rmSync(node)
  expect(await detectPiRuntime({ piManualPilot: true })).toBeUndefined()
})

const flag = (args: string[], name: string) => args[args.indexOf(name) + 1]!

test('scopes auth and HOME by workspace and native resume by project and canonical cwd', async () => {
  if (process.platform === 'win32') return
  const runtime = (await detectPiRuntime({ piManualPilot: true }))!
  const alias = join(root, 'alias')
  symlinkSync(project, alias)
  const launch = preparePiManualLaunch(runtime, alias, 'workspace-a', 'project-a')
  const same = preparePiManualLaunch(runtime, project, 'workspace-a', 'project-a')
  const otherProject = preparePiManualLaunch(runtime, project, 'workspace-a', 'project-b')
  const otherWorkspace = preparePiManualLaunch(runtime, project, 'workspace-b', 'project-a')
  const moved = preparePiManualLaunch(runtime, root, 'workspace-a', 'project-a')
  expect(launch.cwd).toBe(realpathSync(project))
  expect(launch).toEqual(same)
  expect(launch.env.HOME).toBe(otherProject.env.HOME)
  expect(launch.env.HOME).not.toBe(otherWorkspace.env.HOME)
  expect(flag(launch.args, '--agent-dir')).not.toBe(flag(otherWorkspace.args, '--agent-dir'))
  const sessionDir = (args: string[]) => flag(args, '--session-dir')
  expect(new Set([launch, otherProject, otherWorkspace, moved].map(item => sessionDir(item.args))).size).toBe(4)
  expect(launch.args).toContain('--no-approve')
  expect(launch.args).toContain('--no-mcp')
  expect(launch.args).toContain('--no-context-files')
  expect(launch.args).toContain('--no-extensions')
  expect(Object.keys(launch.env).some(key => key.startsWith('BRIDGE_'))).toBe(false)

  symlinkSync(join(root, 'outside-auth.json'), join(flag(launch.args, '--agent-dir'), 'auth.json'))
  expect(() => preparePiManualLaunch(runtime, project, 'workspace-a', 'project-a')).toThrow('unsafe_pi_scope')
})

test('daemon rejects automation and version skew before state, then launches without role or MCP setup', async () => {
  if (process.platform === 'win32') return
  const config = { server: 'http://127.0.0.1:1', token: 'fixture-daemon-token', name: 'Pi fixture', piManualPilot: true }
  __test_setCachedAgents([{ key: 'pi', binaryPath: pi, displayName: 'Pi', authStatus: 'unknown', version: '1.7.0' }])
  const frames: Array<Record<string, unknown>> = []
  const ws = { readyState: 1, send: (wire: string) => frames.push(JSON.parse(wire)) } as never
  const manager = new PtyManager()
  const simulator = new SimulatorManager('daemon-fixture')
  let launch: Parameters<PtyManager['spawn']> | undefined
  manager.spawn = (...args) => { launch = args; return true }
  const base = {
    type: 'spawn', agentId: 'pi-fixture', daemonId: 'daemon-fixture', agentKey: 'pi',
    spawnAttemptId: 'a00aaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    piManualV1: true, workspaceId: 'workspace-a', projectId: 'project-a',
    daemonLocalPath: project, cwd: root, cols: 100, rows: 28,
  } as const
  const send = async (patch: Record<string, unknown>, peerPiManual = true, peerPiEffort = true) => {
    await __test_handleMessage({ ...base, ...patch } as never, ws, manager, config, simulator, { peerPiManual, peerPiEffort })
  }
  await send({ model: 'fixture' })
  await send({ sessionId: 'fixture' })
  await send({ role: 'developer' })
  await send({ panelCredential: 'fixture' })
  await send({ piManualV1: undefined })
  await send({}, false)
  await send({ model: 'fixture/@cf/demo/model', piEffort: 'high' }, true, false)
  expect(frames.at(-1)?.message).toBe('pi_effort_unavailable')
  await send({ piEffort: 'high' })
  expect(frames.at(-1)?.message).toBe('pi_effort_invalid')
  expect(launch).toBeUndefined()
  expect(frames.some(frame => frame.type === 'agent_spawned' || frame.type === 'session_started')).toBe(false)
  expect(existsSync(join(dirname(getConfigPath()), 'pi-manual'))).toBe(false)

  const id = 'fixture/@cf/demo/model'
  // The version executable is also the inventory child. The test table uses
  // the spacing of the pinned Pi's padded six-column stdout.
  const table = piTable([['fixture', '@cf/demo/model'], ['other', '@cf/demo/model']])
  writeFileSync(node, `#!/bin/sh
case "$1" in
  --version) echo v22.19.0;;
  --permission)
    case "$*" in
      *'--mode rpc'*)
        read -r state
        read -r levels
        printf '%s\n' '{"id":"levels","type":"response","command":"get_available_thinking_levels","success":true,"data":{"levels":["off","medium","high"]}}'
        printf '%s\n' '{"id":"state","type":"response","command":"get_state","success":true,"data":{"model":{"provider":"fixture","id":"@cf/demo/model","reasoning":true},"thinkingLevel":"high"}}'
        ;;
      *) printf '%s\n' '${table}';;
    esac;;
  *) /bin/cat "$1";;
esac
`)

  await send({ model: 'fixture/@cf/stale/model' })
  expect(launch).toBeUndefined()
  expect(frames.at(-1)?.message).toBe('pi_model_unavailable')
  await send({ model: id, piEffort: 'xhigh' })
  expect(launch).toBeUndefined()
  expect(frames.at(-1)?.message).toBe('pi_effort_unsupported')
  await send({ model: id, piEffort: 'medium' })
  expect(launch).toBeUndefined()
  expect(frames.at(-1)?.message).toBe('pi_effort_unavailable')
  await send({ model: id, piEffort: 'high' })
  expect(launch?.[12]?.args.slice(-7)).toEqual(['--offline', '--thinking', 'high', '--provider', 'fixture', '--model', '@cf/demo/model'])

  await send({ model: id })
  expect(launch?.[12]?.args).not.toContain('--thinking')
  expect(launch?.[12]?.args.slice(-4)).toEqual(['--provider', 'fixture', '--model', '@cf/demo/model'])
  expect(launch?.[12]?.args).toContain('--no-approve')
  expect(launch?.[12]?.env.BRIDGE_TOKEN).toBeUndefined()
  expect(frames.find(frame => frame.type === 'agent_spawned')?.model).toBe(id)

  await send({})
  expect(launch?.[12]?.args).not.toContain('--model')
  expect(launch?.[12]?.args).not.toContain('--thinking')
  expect(launch?.[8]).toBeUndefined()
  expect(launch?.[12]?.cwd).toBe(realpathSync(project))
  expect(launch?.[12]?.env.BRIDGE_TOKEN).toBeUndefined()
  expect(frames.some(frame => frame.type === 'session_started')).toBe(false)
  expect(frames.find(frame => frame.type === 'mcp_status')?.mcpConfigured).toBe(false)
  expect(frames.find(frame => frame.type === 'agent_spawned')?.cwd).toBe(realpathSync(project))
})

function piTable(entries: Array<[string, string]>): string {
  const rows = [['provider', 'model', 'context', 'max-out', 'thinking', 'images'],
    ...entries.map(([provider, model]) => [provider, model, '128K', '16.4K', 'no', 'yes'])]
  const widths = rows[0]!.map((_, index) => Math.max(...rows.map(row => row[index]!.length)))
  return rows.map(row => row.map((column, index) => column.padEnd(widths[index]!)).join('  ')).join('\n')
}

test('Pi inventory distinguishes an empty profile from malformed or partial output', () => {
  const noLogin = 'No models available. Use /login to log into a provider via OAuth or API key. See:\n  /fixture/providers.md\n  /fixture/models.md'
  expect(parsePiModelInventory(noLogin, `Warning: ${noLogin}\n`)).toEqual({ status: 'empty', models: [] })
  expect(parsePiModelInventory(noLogin, 'Unexpected diagnostics')).toEqual({ status: 'error', models: [] })
  const models = piTable([['fixture', '@cf/demo/model'], ['provider with spaces', 'invalid']])
  expect(parsePiModelInventory(models, '')).toEqual({ status: 'partial', models: ['fixture/@cf/demo/model'] })
  expect(parsePiModelInventory(piTable([['fixture', 'Same'], ['fixture', 'same']]), '')).toEqual({ status: 'partial', models: [] })
})

test('workspace spawn requires negotiation and isolates its cwd and resume directory', async () => {
  if (process.platform === 'win32') return
  const config = { server: 'http://127.0.0.1:1', token: 'fixture-daemon-token', name: 'Pi fixture', piManualPilot: true }
  __test_setCachedAgents([{ key: 'pi', binaryPath: pi, displayName: 'Pi', authStatus: 'unknown', version: '1.7.0' }])
  const runtime = (await detectPiRuntime(config))!
  const a = preparePiWorkspaceManualLaunch(runtime, 'workspace-a')
  const b = preparePiWorkspaceManualLaunch(runtime, 'workspace-b')
  const linkedProject = preparePiManualLaunch(runtime, a.cwd, 'workspace-a', 'project-a')
  expect(a.cwd).toBe(realpathSync(a.cwd))
  expect(a.cwd).not.toBe(b.cwd)
  expect(a.cwd).not.toBe(a.env.HOME)
  expect(flag(a.args, '--session-dir')).not.toBe(flag(b.args, '--session-dir'))
  expect(flag(a.args, '--session-dir')).not.toBe(flag(linkedProject.args, '--session-dir'))
  expect(flag(a.args, '--agent-dir')).toBe(flag(linkedProject.args, '--agent-dir'))
  expect(flag(a.args, '--agent-dir')).not.toBe(flag(b.args, '--agent-dir'))

  const ready = { version: 1, providers: {} } as const
  const options = { piManual: true, piEffort: true, piWorkspaceManual: true }
  expect(buildReadyCapabilities(ready, { ...options, platform: 'darwin' }).piWorkspaceManualV1).toBe(true)
  expect(buildReadyCapabilities(ready, { ...options, platform: 'win32' }).piWorkspaceManualV1).toBeUndefined()
  expect(buildReadyCapabilities(ready, { ...options, piWorkspaceManual: false }).piWorkspaceManualV1).toBeUndefined()

  const frames: Array<Record<string, unknown>> = []
  const ws = { readyState: 1, send: (wire: string) => frames.push(JSON.parse(wire)) } as never
  const manager = new PtyManager()
  const simulator = new SimulatorManager('daemon-fixture')
  let launch: Parameters<PtyManager['spawn']> | undefined
  manager.spawn = (...args) => { launch = args; return true }
  const base = {
    type: 'spawn', agentId: 'workspace-fixture', daemonId: 'daemon-fixture', agentKey: 'pi',
    spawnAttemptId: 'a00aaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    piManualV1: true, piWorkspaceManualV1: true, workspaceId: 'workspace-a', cols: 100, rows: 28,
  } as const
  async function send(patch: Record<string, unknown> = {}, peerPiWorkspaceManual = true) {
    await __test_handleMessage({ ...base, ...patch } as never, ws, manager, config, simulator,
      { peerPiManual: true, peerPiEffort: true, peerPiWorkspaceManual })
  }

  await send({}, false)
  expect(frames.at(-1)?.message).toBe('pi_workspace_manual_unavailable')
  for (const patch of [{ cwd: b.cwd }, { daemonLocalPath: b.cwd }, { projectId: 'project-a' },
    { role: 'developer' }, { sessionId: 'resume' }, { personaId: 'persona' }, { runnerCmd: 'fixture' },
    { automation: true }, { groupId: 'group' }, { panelCredential: 'fixture' }]) {
    await send(patch)
    expect(frames.at(-1)?.message).toBe('pi_manual_only')
  }
  expect(launch).toBeUndefined()
  expect(manager.getLivePanels()).toEqual([])

  await send()
  expect(launch).toBeDefined()
  const spawned = frames.find(frame => frame.type === 'agent_spawned')
  expect(spawned).toMatchObject({ workspaceId: 'workspace-a', cwd: a.cwd })
  expect(spawned?.projectId).toBeUndefined()
  expect(spawned?.role).toBeUndefined()
  expect(frames.find(frame => frame.type === 'mcp_status')?.mcpConfigured).toBe(false)

  rmdirSync(a.cwd)
  symlinkSync(b.cwd, a.cwd)
  expect(() => preparePiWorkspaceManualLaunch(runtime, 'workspace-a')).toThrow('unsafe_pi_scope')
})
