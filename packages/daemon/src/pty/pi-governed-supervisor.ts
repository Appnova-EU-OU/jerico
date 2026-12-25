// The daemon starts this entry on the panel's terminal, with a closed
// environment and a private home. It owns the terminal input and the control
// channel, and it is the only process that knows both the Bridge credential and
// the place of the provider login. No child gets both.
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, realpathSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { createInterface, type Interface } from 'node:readline'
import type { Duplex } from 'node:stream'
import {
  PI_LIMITS, PI_PROFILE_ACCESS, PiControlDecoder, PiControlEncoder, PiControlFrameError,
  type PiControlBody, type PiControlFrame, type PiProfile,
} from '@jerico/shared'
import { runGitRequest } from './pi-governed-git.js'
import type { PiGovernedSelection } from './pi-governed-paths.js'

const BRIDGE_FIELDS = ['BRIDGE_SERVER_URL', 'BRIDGE_WORKSPACE_ID', 'BRIDGE_PROJECT_ID', 'BRIDGE_PANEL_ID',
  'BRIDGE_SPAWN_ATTEMPT_ID', 'BRIDGE_PANEL_CREDENTIAL'] as const

/** Everything the supervisor was told, taken out of its environment once. */
function takeLaunch(env: NodeJS.ProcessEnv) {
  const take = (name: string): string => {
    const value = env[name]
    if (!value) throw new Error('launch_invalid')
    return value
  }
  return {
    selection: JSON.parse(take('JERICO_PI_SESSION')) as PiGovernedSelection,
    control: take('JERICO_PI_CONTROL'),
    secret: take('JERICO_PI_CONTROL_SECRET'),
    shellEnv: env.JERICO_PI_SHELL_ENV,
    packagedMcp: env.JERICO_PI_PACKAGED_MCP,
    bridge: Object.fromEntries(BRIDGE_FIELDS.map(name => [name, take(name)])),
  }
}

async function supervise(launch: ReturnType<typeof takeLaunch>, launchDir: string): Promise<void> {
  const { selection } = launch
  const { scratch } = selection
  const install = __dirname
  const executable = launch.packagedMcp
  if (executable && (!isAbsolute(executable) || install !== join(launchDir, 'runtime'))) throw new Error('launch_invalid')
  const base = { HOME: scratch, TMPDIR: scratch, PATH: dirname(process.execPath) }

  const children = new Map<ChildProcess, Promise<void>>()
  let ending = false
  let force: NodeJS.Timeout | undefined
  let last: NodeJS.Timeout | undefined
  const channel = connect(launch.control)
  const daemon = new PiControlEncoder('supervisorToDaemon')
  const tell = (body: PiControlBody<'supervisorToDaemon'>): void => { if (!channel.destroyed) channel.write(daemon.encode(body)) }

  function shutDown(code: number, fatal?: string): void {
    if (ending) return
    ending = true
    process.exitCode = code
    if (fatal) tell({ t: 'fatal', code: fatal })
    channel.end()
    terminal.close()
    for (const child of children.keys()) child.kill('SIGTERM')
    // The model process gets a moment to stop its shell commands and to store a renewed login.
    force = setTimeout(() => { for (const child of children.keys()) child.kill('SIGKILL') }, 1500)
    // `close` also waits for the pipes of a child, and another process can hold one open.
    last = setTimeout(() => finish(), 3000)
    if (children.size === 0) finish()
  }
  let finish!: () => void
  const finished = new Promise<void>(done => { finish = done })

  function start(name: string, command: string, args: string[], options: Parameters<typeof spawn>[2]): ChildProcess {
    const child = spawn(command, args, options)
    children.set(child, new Promise(done => {
      child.once('close', () => {
        children.delete(child)
        done()
        if (ending && children.size === 0) finish()
      })
    }))
    // One process alone is useless: the end of any child ends the panel.
    child.once('error', () => shutDown(1, `${name}_start_failed`))
    child.once('exit', () => shutDown(1, `${name}_ended`))
    return child
  }

  // ── Terminal input ─────────────────────────────────────────────────────────
  let terminal: Interface
  let model: ChildProcess | undefined
  let modelReady = false
  const local = new Set<string>()
  const note = (text: string): void => { process.stdout.write(`\r\n[jerico] ${text}\r\n`) }
  // Ctrl-C stops the turn, not the panel.
  const interrupt = (): void => { if (modelReady) model?.kill('SIGINT') }
  const typed = (line: string): void => {
    if (!line.trim()) return
    if (!modelReady) { note('Pi is still starting. The line was not sent.'); return }
    if (Buffer.byteLength(line) > PI_LIMITS.submitTextBytes) { note('This line is too long. It was not sent.'); return }
    const dispatchId = randomUUID()
    local.add(dispatchId)
    try {
      toModel({ t: 'submit', dispatchId, kind: 'user', text: line, sha256: createHash('sha256').update(line).digest('hex') })
    } catch { local.delete(dispatchId); note('This line is too long. It was not sent.') }
  }
  // A terminal that is gone ends the panel.
  process.stdin.on('error', () => shutDown(1))
  function openTerminal(): void {
    terminal = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY === true, prompt: '' })
    terminal.on('SIGINT', interrupt)
    terminal.on('line', typed)
    terminal.on('error', () => shutDown(1))
    // Ctrl-D closes the interface although the terminal is still there. Without a
    // new one, lines do nothing and Ctrl-C becomes a signal to every process of
    // the panel. A terminal that has ended is not opened again, so this cannot loop.
    terminal.once('close', () => {
      if (!ending && process.stdin.isTTY && !process.stdin.readableEnded && !process.stdin.destroyed) openTerminal()
    })
  }
  openTerminal()

  // ── Model process ──────────────────────────────────────────────────────────
  const modelEncoder = new PiControlEncoder('supervisorToModel')
  let modelLink: Duplex | undefined
  const toModel = (body: PiControlBody<'supervisorToModel'>): void => {
    if (modelLink && !modelLink.destroyed) modelLink.write(modelEncoder.encode(body))
  }
  const fileEncoder = new PiControlEncoder('supervisorToFileChild')
  let files: ChildProcess | undefined
  const running = new Set<number>()

  function fromModel(frame: PiControlFrame<'modelToSupervisor'>): void {
    if (frame.t === 'file' || frame.t === 'git') {
      const refuse = (text: string): void => toModel({ t: 'result', id: frame.id, ok: false, text, truncated: false })
      if (!files) return refuse('this profile has no project read tools')
      if (running.has(frame.id)) return shutDown(1, 'model_protocol')
      if (running.size >= PI_LIMITS.fileRequests) return refuse('too many reads at once, try again')
      running.add(frame.id)
      if (frame.t === 'file') {
        files.stdin!.write(fileEncoder.encode({ t: 'file', id: frame.id, op: frame.op, args: frame.args }))
      } else if (!selection.git) {
        running.delete(frame.id)
        refuse('git is not available on this machine')
      } else {
        void runGitRequest({ git: selection.git, root: selection.cwd, home: scratch, denied: selection.denied }, frame).then(result => {
          running.delete(frame.id)
          toModel(result)
        })
      }
      return
    }
    if (frame.t === 'ready') modelReady = true
    // Only the state of a typed line reaches the daemon, never its refusal: no one waits for it there.
    if (frame.t === 'refused' && local.has(frame.dispatchId)) {
      local.delete(frame.dispatchId)
      note(frame.reason === 'pi_queue_full' ? 'Too many texts are waiting. The line was not sent.' : 'The line was not sent.')
      return
    }
    const { v: _v, seq: _seq, ...body } = frame
    tell(body)
  }

  function launchChildren(profile: PiProfile): void {
    const access = PI_PROFILE_ACCESS[profile]
    const bridge = start('bridge', executable ?? process.execPath,
      executable ? ['bridge-mcp', '--pi-governed-stdio'] : [join(install, 'bridge-mcp.cjs'), '--pi-governed-stdio'],
      { cwd: scratch, env: { ...base, HTTP_MODE: 'false', ...launch.bridge }, stdio: ['pipe', 'pipe', 'ignore'] })
    bridge.stdin!.on('error', () => shutDown(1, 'bridge_ended'))

    const node = (flags: string[], entry: string): string[] => [...flags, join(install, entry)]
    if (access.files === 'read') {
      const entry = join(install, 'pi-governed-files.cjs')
      files = start('files', process.execPath,
        node(['--permission', `--allow-fs-read=${entry}`, `--allow-fs-read=${selection.cwd}`], 'pi-governed-files.cjs'),
        { cwd: selection.cwd, env: { PATH: base.PATH, JERICO_PI_FILES: JSON.stringify({ root: selection.cwd, denied: selection.denied }) },
          stdio: ['pipe', 'pipe', 'ignore'] })
      files.stdin!.on('error', () => shutDown(1, 'files_ended'))
      const decoder = new PiControlDecoder('fileChildToSupervisor')
      files.stdout!.on('data', (chunk: Buffer) => {
        const { frames, error } = decoder.push(chunk)
        for (const { id, ok, text, truncated } of frames) {
          if (running.delete(id)) toModel({ t: 'result', id, ok, text, truncated })
        }
        if (error) shutDown(1, 'files_protocol')
      })
    }

    const adapter = join(install, 'pi-governed-session.cjs')
    const bundle = dirname(selection.sdkEntry)
    const packageDir = resolve(bundle, '../..')
    const login = join(selection.enrollment, 'auth.json')
    // Without a shell the process can read the SDK, the login and its scratch
    // directory, and nothing of the project.
    const limits = access.shell ? [] : [
      '--permission', '--no-warnings', ...(process.allowedNodeEnvironmentFlags.has('--allow-net') ? ['--allow-net'] : []),
      // Pi looks for dist/package.json. The checked release does not have it.
      ...[adapter, bundle, join(packageDir, 'package.json'), join(packageDir, 'dist/package.json'), scratch, selection.enrollment].map(path => `--allow-fs-read=${path}`),
      ...[scratch, login, `${login}.lock`].map(path => `--allow-fs-write=${path}`),
    ]
    model = start('model', process.execPath, [...limits, adapter], {
      cwd: access.shell ? selection.cwd : scratch,
      env: {
        ...base, SHELL: '/bin/sh', TERM: 'xterm-256color', PI_OFFLINE: '1', PI_CODING_AGENT_DIR: scratch,
        JERICO_PI_SESSION: JSON.stringify(selection),
        ...(access.shell && launch.shellEnv ? { JERICO_PI_SHELL_ENV: launch.shellEnv } : {}),
      },
      stdio: ['ignore', 'inherit', 'inherit', 'pipe', 'pipe'],
    })
    const mcp = model.stdio[3] as Duplex
    modelLink = model.stdio[4] as Duplex
    for (const link of [mcp, modelLink]) link.on('error', () => shutDown(1, 'model_ended'))
    mcp.pipe(bridge.stdin!)
    bridge.stdout!.pipe(mcp)
    const decoder = new PiControlDecoder('modelToSupervisor')
    modelLink.on('data', (chunk: Buffer) => {
      const { frames, error } = decoder.push(chunk)
      for (const frame of frames) if (!ending) fromModel(frame)
      if (error) shutDown(1, 'model_protocol')
    })
  }

  // ── Daemon ─────────────────────────────────────────────────────────────────
  const decoder = new PiControlDecoder('daemonToSupervisor')
  let started = false
  channel.once('connect', () => tell({ t: 'hello', secret: launch.secret, pid: process.pid }))
  channel.on('error', () => shutDown(1))
  channel.once('close', () => shutDown(1))
  channel.on('data', (chunk: Buffer) => {
    const { frames, error } = decoder.push(chunk)
    for (const frame of frames) {
      if (ending) return
      if (frame.t === 'stop') return shutDown(0)
      if ((frame.t === 'start') === started) return shutDown(1, 'daemon_protocol')
      const { v: _v, seq: _seq, ...body } = frame
      if (body.t === 'start') {
        started = true
        try { launchChildren(body.profile) } catch { return shutDown(1, 'launch_failed') }
      }
      try {
        toModel(body as PiControlBody<'supervisorToModel'>)
      } catch (error) {
        if (!(error instanceof PiControlFrameError)) throw error
        // Encoded again with another `seq`, a frame at the limit can be too large.
        if (body.t === 'start') return shutDown(1, 'pi_governed_request_invalid')
        if (body.t === 'submit') tell({ t: 'refused', dispatchId: body.dispatchId, reason: 'pi_text_too_large' })
        else console.error('Pi rules are too large for this frame, the old rules stay')
      }
    }
    if (error) shutDown(1, 'daemon_protocol')
  })

  const owner = process.ppid
  const watch = setInterval(() => { if (process.ppid !== owner) shutDown(1) }, 1000)
  const stop = (): void => shutDown(0)
  process.on('SIGTERM', stop)
  process.on('SIGHUP', stop)
  process.on('SIGINT', interrupt)
  if (owner <= 1) shutDown(1)
  await finished
  clearTimeout(force)
  clearTimeout(last)
  clearInterval(watch)
}

async function main(): Promise<void> {
  const launch = takeLaunch(process.env)
  const { scratch } = launch.selection
  const launchDir = dirname(scratch)
  const stat = lstatSync(launchDir)
  const home = lstatSync(scratch)
  if (scratch !== join(launchDir, 'home') || process.env.HOME !== scratch
    || !/^governed-[a-zA-Z0-9]{6}$/.test(basename(launchDir)) || realpathSync(launchDir) !== launchDir
    || !stat.isDirectory() || stat.uid !== process.getuid!() || (stat.mode & 0o077) !== 0
    || !home.isDirectory() || home.uid !== process.getuid!() || (home.mode & 0o077) !== 0) throw new Error('launch_invalid')
  try {
    await supervise(launch, launchDir)
  } finally {
    const current = lstatSync(launchDir, { throwIfNoEntry: false })
    if (current?.isDirectory() && current.dev === stat.dev && current.ino === stat.ino) rmSync(launchDir, { recursive: true, force: true })
  }
  process.exit()
}

main().catch(() => {
  // The message could hold a path from the profile.
  console.error('Pi supervisor unavailable')
  process.exit(1)
})
