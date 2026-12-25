// Conditions and preparation of a governed launch. No process is started: the
// Pi detection and the model check are replaced, and the files are fixtures.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { PiGovernedSpawnFrame, ServerDaemonCapabilities } from '@jerico/shared'
import { PI_FIXTURE_PROFILES, piSpawnFrame } from '../../../shared/src/__tests__/pi-governed-contract.js'
import { getConfigPath } from '../profile.js'
import { detectPiGoverned, isCheckedPiRelease, piShellEnvironment, PiGovernedRefusal, preparePiGovernedLaunch, type PiGovernedInstall, type PiGovernedLaunch } from '../pty/pi-governed-launch.js'

const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')
const assets = ['pi-governed-supervisor.cjs', 'pi-governed-session.cjs', 'pi-governed-files.cjs', 'bridge-mcp.cjs'] as const
const peer: ServerDaemonCapabilities = { piGovernedV1: true, piLaunchEffortV1: true, rulesContextAckV1: true }
const config = { piGoverned: true }

let root: string
let home: string | undefined
let project: string
let install: PiGovernedInstall & { hashes: NonNullable<PiGovernedInstall['hashes']> }
let pi: string
const launches: PiGovernedLaunch[] = []

const releaseHash = () => {
  const digest = createHash('sha256')
  for (const file of ['dist/bundle/chunks/a.js', 'dist/bundle/cli.js', 'dist/bundle/index.js', 'package.json']) {
    digest.update(`${file}\0`).update(createHash('sha256').update(readFileSync(join(pi, file))).digest())
  }
  return digest.digest('hex')
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'jerico-pi-launch-')))
  home = process.env.HOME
  process.env.HOME = join(root, 'home')
  mkdirSync(dirname(getConfigPath()), { recursive: true, mode: 0o700 })
  project = join(root, 'project')
  mkdirSync(project)
  const dist = join(root, 'dist')
  mkdirSync(dist)
  writeFileSync(join(dist, 'index.js'), '')
  for (const name of assets) writeFileSync(join(dist, name), `// ${name}`)
  pi = join(root, 'pi')
  mkdirSync(join(pi, 'dist/bundle/chunks'), { recursive: true })
  for (const file of ['package.json', 'dist/bundle/cli.js', 'dist/bundle/index.js', 'dist/bundle/chunks/a.js']) writeFileSync(join(pi, file), file)
  install = {
    entry: join(dist, 'index.js'), packaged: false, platform: 'darwin',
    hashes: Object.fromEntries(assets.map(name => [name, sha(`// ${name}`)])) as Record<typeof assets[number], string>,
    releases: { '1.7.0': releaseHash() },
    detect: async settings => settings.piGoverned ? { version: '1.7.0', entry: join(pi, 'dist/bundle/cli.js'), node: '/fixture/bin/node', env: { PATH: '/usr/bin:/bin' } } : undefined,
    pin: async () => undefined,
  }
})
afterEach(() => {
  for (const launch of launches.splice(0)) launch.dispose()
  if (home === undefined) delete process.env.HOME
  else process.env.HOME = home
  rmSync(root, { recursive: true, force: true })
})

test('the capability needs every condition', async () => {
  expect(await detectPiGoverned(config, peer, install)).toBe(true)
  expect(await detectPiGoverned(config, peer, { ...install, platform: 'linux' })).toBe(true)
  const runtime = (await install.detect!(config))!
  const off: Array<[string, Parameters<typeof detectPiGoverned>]> = [
    ['no peer', [config, undefined, install]],
    ['server without governed Pi', [config, { ...peer, piGovernedV1: undefined }, install]],
    ['server without effort', [config, { ...peer, piLaunchEffortV1: undefined }, install]],
    ['server without rules acknowledgement', [config, { ...peer, rulesContextAckV1: false }, install]],
    ['switch off', [{}, peer, install]],
    ['only the manual pilot', [{ piManualPilot: true }, peer, { ...install, detect: async () => runtime }]],
    ['another platform', [config, peer, { ...install, platform: 'win32' }]],
    ['no Pi', [config, peer, { ...install, detect: async () => undefined }]],
    ['another Pi version', [config, peer, { ...install, detect: async () => ({ ...runtime, version: '1.7.1' }), releases: { '1.7.1': releaseHash() } }]],
    ['another Pi hash', [config, peer, { ...install, releases: { '1.7.0': 'x' } }]],
    ['no build hashes', [config, peer, { ...install, hashes: undefined }]],
    ['no control directory', [config, peer, { ...install, controlDirectory: () => undefined }]],
    ...assets.map(name => [`changed ${name}`, [config, peer, { ...install, hashes: { ...install.hashes, [name]: sha('other') } }]] as [string, Parameters<typeof detectPiGoverned>]),
  ]
  for (const [name, args] of off) expect([name, await detectPiGoverned(...args)]).toEqual([name, false])
  rmSync(join(root, 'dist/pi-governed-files.cjs'))
  expect(await detectPiGoverned(config, peer, install)).toBe(false)
})

test('a changed, added or writable file of the Pi release is found', () => {
  const runtime = { entry: join(pi, 'dist/bundle/cli.js'), version: '1.7.0' }
  const { releases } = install
  expect(isCheckedPiRelease(runtime, releases)).toBe(true)
  const changes: Array<[string, () => void, () => void]> = [
    ['chunk', () => writeFileSync(join(pi, 'dist/bundle/chunks/a.js'), 'x'), () => writeFileSync(join(pi, 'dist/bundle/chunks/a.js'), 'dist/bundle/chunks/a.js')],
    ['extra file', () => writeFileSync(join(pi, 'dist/bundle/chunks/b.js'), 'x'), () => rmSync(join(pi, 'dist/bundle/chunks/b.js'))],
    ['extra manifest', () => writeFileSync(join(pi, 'dist/package.json'), '{}'), () => rmSync(join(pi, 'dist/package.json'))],
    ['link', () => symlinkSync('/etc/hosts', join(pi, 'dist/bundle/l.js')), () => rmSync(join(pi, 'dist/bundle/l.js'))],
    ['writable for others', () => chmodSync(join(pi, 'dist/bundle/index.js'), 0o666), () => chmodSync(join(pi, 'dist/bundle/index.js'), 0o644)],
  ]
  for (const [name, change, restore] of changes) {
    change()
    expect([name, isCheckedPiRelease(runtime, releases)]).toEqual([name, false])
    restore()
    expect([name, isCheckedPiRelease(runtime, releases)]).toEqual([name, true])
  }
})

const frame = (profile: typeof PI_FIXTURE_PROFILES[number], change: Partial<PiGovernedSpawnFrame> = {}) => ({ ...piSpawnFrame(profile), daemonLocalPath: project, ...change })
const prepare = async (spawn: PiGovernedSpawnFrame, options: PiGovernedInstall = install, current = () => true, settings: Parameters<typeof preparePiGovernedLaunch>[0] = config) => {
  const launch = await preparePiGovernedLaunch(settings, spawn, 'https://server.test', current, options)
  if (launch) launches.push(launch)
  return launch
}
const refusal = async (...args: Parameters<typeof prepare>) => {
  try { await prepare(...args) } catch (error) { if (error instanceof PiGovernedRefusal) return error.code; throw error }
  return 'accepted'
}

test('the environment of the supervisor is closed, and secrets stay out of the paths', async () => {
  process.env.BRIDGE_TOKEN = 'machine-token'
  try {
    for (const profile of PI_FIXTURE_PROFILES) {
      const spawn = frame(profile)
      const launch = (await prepare(spawn))!
      const shell = profile === 'developer' || profile === 'executor'
      expect(Object.keys(launch.env).sort()).toEqual(['BRIDGE_PANEL_CREDENTIAL', 'BRIDGE_PANEL_ID', 'BRIDGE_PROJECT_ID', 'BRIDGE_SERVER_URL', 'BRIDGE_SPAWN_ATTEMPT_ID',
        'BRIDGE_WORKSPACE_ID', 'HOME', 'JERICO_PI_CONTROL', 'JERICO_PI_CONTROL_SECRET', 'JERICO_PI_SESSION', ...(shell ? ['JERICO_PI_SHELL_ENV'] : []), 'PATH', 'SHELL', 'TERM', 'TMPDIR'])
      expect(launch.binary).toBe('/fixture/bin/node')
      expect(launch.args).toEqual([join(root, 'dist/pi-governed-supervisor.cjs')])
      expect(launch.cwd).toBe(project)
      expect(JSON.stringify(launch.env)).not.toContain('machine-token')
      const session = JSON.parse(launch.env.JERICO_PI_SESSION!)
      expect(Object.keys(session).sort()).toEqual(['cwd', 'denied', 'enrollment', 'git', 'scratch', 'sdkEntry'])
      expect(session.sdkEntry).toBe(join(pi, 'dist/bundle/index.js'))
      expect(session.denied).toContain(realpathSync(dirname(getConfigPath())))
      expect(launch.env.JERICO_PI_SESSION).not.toContain(spawn.panelCredential)
      expect(launch.env.JERICO_PI_SESSION).not.toContain(spawn.rules.text)
      expect(statSync(session.scratch).mode & 0o777).toBe(0o700)
      expect(statSync(dirname(session.scratch)).mode & 0o777).toBe(0o700)
      expect(existsSync(launch.env.JERICO_PI_CONTROL!)).toBe(true)
    }
  } finally { delete process.env.BRIDGE_TOKEN }
})

test('the shell environment is the filtered one of the user, without any identity', () => {
  const env = piShellEnvironment({ PATH: '/bin', HOME: '/home/me', LANG: 'C', BRIDGE_TOKEN: 'a', BRIDGE_SERVER_URL: 'b', JERICO_PI_CONTROL: 'c', JERICO_X: 'd',
    CLAUDE_CODE_OAUTH_TOKEN: 'e', AWS_SECRET_ACCESS_KEY: 'f' })
  expect(env).toEqual({ PATH: '/bin', HOME: '/home/me', LANG: 'C', TERM: 'xterm-256color', COLORTERM: 'truecolor' })
})

test('every refusal has its code and leaves nothing behind', async () => {
  const governed = () => {
    const workspaces = join(dirname(getConfigPath()), 'pi-manual')
    return existsSync(workspaces) ? readdirSync(workspaces).flatMap(dir => existsSync(join(workspaces, dir, 'governed')) ? readdirSync(join(workspaces, dir, 'governed')) : []) : []
  }
  expect(await refusal(frame('reviewer'), install, undefined, {})).toBe('pi_governed_unavailable')
  expect(await refusal(frame('reviewer', { daemonLocalPath: join(root, 'missing') }))).toBe('pi_governed_request_invalid')
  expect(await refusal(frame('reviewer', { daemonLocalPath: '/' }))).toBe('pi_governed_request_invalid')
  mkdirSync(join(root, 'a*'))
  expect(await refusal(frame('reviewer', { daemonLocalPath: join(root, 'a*') }))).toBe('pi_governed_request_invalid')
  const text = '\u0001'.repeat(60_000)
  expect(await refusal(frame('reviewer', { systemPrompt: text + text, rules: { ...frame('reviewer').rules, text } }))).toBe('pi_governed_request_invalid')
  expect(await refusal(frame('reviewer'), { ...install, hashes: { ...install.hashes, 'bridge-mcp.cjs': 'x' } })).toBe('pi_runtime_unverified')
  expect(await refusal(frame('reviewer'), { ...install, releases: { '1.7.0': 'x' } })).toBe('pi_runtime_unverified')
  expect(await refusal(frame('reviewer'), { ...install, detect: async () => undefined })).toBe('pi_governed_unavailable')
  for (const code of ['pi_model_unavailable', 'pi_model_inventory_unavailable', 'pi_effort_unavailable', 'pi_effort_unsupported'] as const) {
    expect(await refusal(frame('reviewer'), { ...install, pin: async () => code })).toBe(code)
  }
  expect(governed()).toEqual([])
})

test('the exact model and effort are checked against the login of the workspace', async () => {
  const seen: unknown[] = []
  await prepare(frame('developer'), { ...install, pin: async (_launch, _runtime, workspace, model, _path, effort) => { seen.push([workspace, model, effort]); return undefined } })
  expect(seen).toEqual([['workspace-fixture', 'openai/gpt-fixture', 'high']])
})

test('a launch that is no longer wanted starts nothing, at each wait', async () => {
  for (let stopAt = 1; stopAt <= 3; stopAt++) {
    let asked = 0
    expect(await prepare(frame('reviewer'), install, () => ++asked < stopAt)).toBeUndefined()
    expect(asked).toBe(stopAt)
  }
})

test('a packaged daemon copies its checked files into the private directory and starts itself as MCP child', async () => {
  const packaged = { ...install, packaged: true, snapshot: join(root, 'dist') }
  const launch = (await prepare(frame('reviewer'), packaged))!
  const runtime = dirname(launch.args[0]!)
  expect(runtime).toBe(join(dirname(launch.env.HOME!), 'runtime'))
  expect(readdirSync(runtime).sort()).toEqual(['pi-governed-files.cjs', 'pi-governed-session.cjs', 'pi-governed-supervisor.cjs'])
  for (const name of readdirSync(runtime)) expect(statSync(join(runtime, name)).mode & 0o777).toBe(0o400)
  expect(launch.env.JERICO_PI_PACKAGED_MCP).toBe(process.execPath)
  expect(await refusal(frame('reviewer'), { ...packaged, hashes: { ...install.hashes, 'pi-governed-session.cjs': 'x' } })).toBe('pi_runtime_unverified')
})
