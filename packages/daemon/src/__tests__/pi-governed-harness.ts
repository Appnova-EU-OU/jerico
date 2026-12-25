// Runs the real supervisor, model process and file child with Node, in scratch
// directories. The Bridge MCP child and the Pi SDK are small stand-ins. Nothing
// here starts Pi, a daemon or an agent.
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSync } from 'esbuild'
import which from 'which'
import { piToolsForProfile, type PiProfile } from '@jerico/shared'
import { PiGovernedControl, type PiControlEvents, type PiDeliveryAnswer, type PiGovernedStart } from '../pty/pi-governed-control.js'
import type { PiGovernedSelection } from '../pty/pi-governed-paths.js'
import { piGovernedBuildOptions, piGovernedEntries } from '../../scripts/pi-governed-assets.mjs'

export const node = realpathSync(which.sync('node'))
let bundles: Record<string, string> | undefined

/** The three child bundles, built once per test process with the options of the release build. */
export function childBundles(): Record<string, string> {
  return bundles ??= Object.fromEntries(piGovernedEntries.map(({ name, entry }) => {
    const { outputFiles } = buildSync({ ...piGovernedBuildOptions, entryPoints: [join(import.meta.dir, '../pty', entry)], write: false })
    return [name, outputFiles[0]!.text]
  }))
}

/** A stand-in for the MCP child: the tool list of the profile, and answers from a file. */
const bridgeStub = (log: string, answers: string) => `
const fs = require('node:fs')
const { createInterface } = require('node:readline')
const note = line => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(line) + '\\n')
note({ process: 'bridge', argv: process.argv.slice(2), cwd: process.cwd(), env: process.env })
const claims = JSON.parse(Buffer.from(process.env.BRIDGE_PANEL_CREDENTIAL.split('.')[1], 'base64url').toString())
const names = JSON.parse(fs.readFileSync(${JSON.stringify(answers)}, 'utf8')).tools[claims[7]]
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stub', version: '1' } } })
  else if (method === 'tools/list') send({ id, result: { tools: names.map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })) } })
  else if (method === 'tools/call') {
    note({ process: 'bridge', call: params })
    const answer = JSON.parse(fs.readFileSync(${JSON.stringify(answers)}, 'utf8')).calls[params.name] ?? { body: { ok: true } }
    send({ id, result: { content: [{ type: 'text', text: JSON.stringify(answer.body) }], ...(answer.isError ? { isError: true } : {}) } })
  } else if (id !== undefined) send({ id, result: {} })
}).on('close', () => process.exit(0))
`

/**
 * A stand-in for the SDK with the shapes of Pi 1.7.0 that the adapter uses. The
 * prompt is a script: each line "call <tool> <json>" runs a tool, "fail" ends
 * with a provider error, "hang" waits for an abort, other text is answered.
 */
export const fakeSdk = (log: string) => `
import fs from 'node:fs'
const note = line => fs.appendFileSync(process.env.HOME_LOG ?? ${JSON.stringify(log)}, JSON.stringify(line) + '\\n')
export class ModelRuntime {
  static async create(options) { return new ModelRuntime(options) }
  constructor(options) { this.options = options }
  async getAvailable(provider) { return JSON.parse(fs.readFileSync(this.options.authPath, 'utf8')).models.filter(model => model.provider === provider) }
  getError() {}
  async settleCredentialWrites() {}
}
export const SettingsManager = { inMemory: settings => settings }
export const SessionManager = { inMemory: cwd => ({ cwd }) }
export const createExtensionRuntime = () => ({})
export const createBashToolDefinition = (cwd, { spawnHook }) => ({
  name: 'bash', label: 'bash', description: 'bash', parameters: {},
  async execute(_id, { command }) {
    const { spawnSync } = await import('node:child_process')
    const context = spawnHook({ command, cwd, env: process.env })
    const run = spawnSync('/bin/sh', ['-c', context.command], { cwd: context.cwd, env: context.env, encoding: 'utf8' })
    return { content: [{ type: 'text', text: run.stdout + run.stderr }], details: {} }
  },
})
export async function createAgentSession(options) {
  const listeners = new Set()
  const emit = event => { for (const listener of listeners) listener(event) }
  const tools = new Map(options.customTools.map(tool => [tool.name, tool]))
  const build = () => options.resourceLoader.getSystemPrompt() + '\\n\\n<cwd>\\n' + options.cwd + '\\n</cwd>'
  let active = [...options.tools]
  let prompt = build()
  let abort
  const session = {
    model: options.model, thinkingLevel: options.thinkingLevel ?? 'medium',
    get systemPrompt() { return prompt },
    getAvailableThinkingLevels: () => ['off', 'medium', 'high'],
    getActiveToolNames: () => [...active],
    setActiveToolsByName(names) { active = names; prompt = build() },
    async bindExtensions() {},
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    async prompt(text) {
      if (abort) throw new Error('Agent is already processing.')
      let stop
      const stopped = new Promise(resolve => { stop = resolve })
      abort = stop
      note({ process: 'model', prompt: text, system: prompt })
      let reason = 'stop'
      for (const line of text.split('\\n')) {
        const call = /^call (\\S+) (.*)$/.exec(line)
        if (call) {
          emit({ type: 'tool_execution_start', toolName: call[1] })
          let answer
          try { answer = (await tools.get(call[1]).execute('id', JSON.parse(call[2]))).content[0].text } catch (error) { answer = 'ERROR ' + error.message }
          note({ process: 'model', tool: call[1], answer })
        }
        if (line === 'fail') reason = 'error'
        if (line === 'hang') { await stopped; reason = 'aborted' }
      }
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'answer\\u001b[31m' } })
      emit({ type: 'message_end', message: { role: 'assistant', stopReason: reason, errorMessage: reason === 'error' ? 'provider failed' : undefined } })
      abort = undefined
    },
    async abort() { abort?.() },
    dispose() {},
  }
  note({ process: 'model', argv: process.execArgv, cwd: process.cwd(), env: process.env, settings: options.settingsManager })
  return { session }
}
`

/**
 * A pseudo-terminal in front of the supervisor, as its controlling terminal like
 * under the daemon. Our input is typed into it. The end of our input closes the
 * terminal. With `detached` it is not the controlling one, so no SIGHUP follows.
 */
const terminalRelay = `
import fcntl, os, select, subprocess, sys, termios
master, slave = os.openpty()
controlling = sys.argv[1] != 'detached'
child = subprocess.Popen(sys.argv[2:], stdin=slave, stdout=slave, stderr=slave, start_new_session=True,
                         preexec_fn=(lambda: fcntl.ioctl(0, termios.TIOCSCTTY, 0)) if controlling else None)
os.close(slave)
sources = [0, master]
while child.poll() is None:
    for source in select.select(sources, [], [], 0.1)[0]:
        try:
            data = os.read(source, 4096)
        except OSError:
            data = b''
        if not data:
            sources = []
            os.close(master)
            break
        os.write(master if source == 0 else 1, data)
    if not sources:
        break
code = child.wait()
sys.exit(code if code >= 0 else 128 - code)
`

export interface HarnessOptions {
  profile: PiProfile
  /** Runs the supervisor on a real pseudo-terminal. `process` is then the relay. */
  terminal?: 'controlling' | 'detached'
  /** The stand-in MCP child leaves a process behind that holds its output pipe open. */
  holdBridgePipe?: boolean
  systemPrompt?: string
  /** Real Pi package instead of the stand-in. */
  sdkEntry?: string
  helloMs?: number
  shellEnv?: Record<string, string>
  extraEnv?: Record<string, string>
  prepare?(paths: { root: string; project: string; enrollment: string }): void
}

const rulesText = '[JERICO RULES]\n1. A fixture rule.'
export const until = async (what: string, check: () => unknown, ms = 15_000): Promise<void> => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`)
    await Bun.sleep(10)
  }
}

export class Harness {
  readonly verdicts: Array<{ dispatchId: string } & PiDeliveryAnswer> = []
  readonly turns: string[] = []
  readonly rules: Array<{ source: string; digest: string; textDigest: string }> = []
  readonly events: string[] = []
  output = ''
  lost: string | undefined
  exit: number | null | undefined

  private constructor(
    readonly root: string, readonly project: string, readonly enrollment: string, readonly launchDir: string,
    readonly log: string, readonly answers: string, readonly control: PiGovernedControl, readonly start: PiGovernedStart, readonly process: ChildProcess,
  ) {
    for (const stream of [process.stdout!, process.stderr!]) stream.on('data', (chunk: Buffer) => { this.output += chunk.toString('utf8') })
    process.once('exit', code => { this.exit = code })
    const events: PiControlEvents = {
      ready: () => { this.events.push('ready') },
      verdict: (dispatchId, answer) => { this.verdicts.push({ dispatchId, ...answer }); this.events.push(`verdict:${answer.verdict}`) },
      turn: state => { this.turns.push(state); this.events.push(`turn:${state}`) },
      rulesInPrompt: (source, digest, textDigest) => { this.rules.push({ source, digest, textDigest }) },
      lost: reason => { this.lost = reason },
    }
    control.attach(events)
  }

  static async open(options: HarnessOptions): Promise<Harness> {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'jerico-pi-governed-')))
    const dirs = { project: join(root, 'project'), enrollment: join(root, 'agent'), install: join(root, 'install'), launch: join(root, 'governed-abc123') }
    for (const dir of Object.values(dirs)) mkdirSync(dir, { mode: 0o700 })
    const scratch = join(dirs.launch, 'home')
    mkdirSync(scratch, { mode: 0o700 })
    const log = join(root, 'log.jsonl')
    const answers = join(root, 'answers.json')
    writeFileSync(log, '')
    writeFileSync(answers, JSON.stringify({ calls: {}, tools: Object.fromEntries((['orchestrator', 'planner', 'reviewer', 'developer', 'executor'] as const)
      .map(profile => [profile, piToolsForProfile(profile)])) }))
    for (const [name, text] of Object.entries(childBundles())) writeFileSync(join(dirs.install, name), text)
    writeFileSync(join(dirs.install, 'bridge-mcp.cjs'), bridgeStub(log, answers) + (options.holdBridgePipe
      ? `const held = require('node:child_process').spawn('/bin/sleep', ['25'], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] })
held.unref()
note({ process: 'bridge', held: held.pid })
` : ''))
    writeFileSync(join(dirs.enrollment, 'auth.json'), JSON.stringify({ secret: 'LOGIN-SECRET', models: [{ provider: 'fixture', id: 'model' }] }), { mode: 0o600 })
    let sdkEntry = options.sdkEntry
    if (!sdkEntry) {
      const bundle = join(root, 'pi/dist/bundle')
      mkdirSync(bundle, { recursive: true })
      writeFileSync(join(root, 'pi/package.json'), '{"type":"module"}')
      sdkEntry = join(bundle, 'index.js')
      // A process without write permission for the project can still write its scratch directory.
      writeFileSync(sdkEntry, fakeSdk(join(scratch, 'model.jsonl')))
    }
    options.prepare?.({ root, project: dirs.project, enrollment: dirs.enrollment })
    const start: PiGovernedStart = {
      profile: options.profile, provider: 'fixture', modelId: 'model',
      systemPrompt: options.systemPrompt ?? `You are the ${options.profile}.\n\n${rulesText}`,
      rules: { packId: 'builtin', packVersion: 1, digest: 'a'.repeat(64), text: rulesText, chars: rulesText.length },
    }
    const control = await PiGovernedControl.listen(start, { helloMs: options.helloMs })
    const claims = ['user', 'd'.repeat(64), 'panel', '11111111-1111-4111-8111-111111111111', 'pi_governed_v1', 'workspace', 'project', options.profile]
    const git = which.sync('git', { nothrow: true })
    const selection: PiGovernedSelection = { sdkEntry, enrollment: dirs.enrollment, scratch, cwd: dirs.project, denied: [join(dirs.project, 'denied')], ...(git ? { git } : {}) }
    const supervisor = join(dirs.install, 'pi-governed-supervisor.cjs')
    const [command, commandArgs] = options.terminal
      ? [which.sync('python3'), ['-c', terminalRelay, options.terminal, node, supervisor]]
      : [node, [supervisor]]
    const child = spawn(command, commandArgs, {
      cwd: dirs.project, stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        PATH: join(node, '..'), HOME: scratch, TMPDIR: scratch, TERM: 'xterm-256color', SHELL: '/bin/sh',
        BRIDGE_SERVER_URL: 'http://127.0.0.1:9', BRIDGE_WORKSPACE_ID: 'workspace', BRIDGE_PROJECT_ID: 'project', BRIDGE_PANEL_ID: 'panel',
        BRIDGE_SPAWN_ATTEMPT_ID: claims[3]!, BRIDGE_PANEL_CREDENTIAL: `jpc1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'A'.repeat(43)}`,
        ...control.env, JERICO_PI_SESSION: JSON.stringify(selection),
        JERICO_PI_SHELL_ENV: JSON.stringify(options.shellEnv ?? { HOME: root, PATH: '/usr/bin:/bin', USER_VALUE: 'from-the-user' }),
        ...options.extraEnv,
      },
    })
    return new Harness(root, dirs.project, dirs.enrollment, dirs.launch, log, answers, control, start, child)
  }

  async ready(): Promise<this> {
    await until(`ready (lost: ${this.lost}, output: ${this.output})`, () => this.control.ready || this.lost || this.exit !== undefined)
    if (!this.control.ready) throw new Error(`not ready: lost=${this.lost} exit=${this.exit} output=${this.output}`)
    return this
  }

  answer(name: string, body: unknown, isError = false): void {
    const all = JSON.parse(readFileSync(this.answers, 'utf8'))
    all.calls[name] = { body, isError }
    writeFileSync(this.answers, JSON.stringify(all))
  }

  /** What the stand-ins wrote, the MCP child first. */
  notes(): Array<Record<string, any>> {
    return [this.log, join(this.launchDir, 'home/model.jsonl')].filter(file => existsSync(file))
      .flatMap(file => readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)))
  }
  prompts(): string[] { return this.notes().filter(note => note.prompt !== undefined).map(note => note.prompt) }
  toolAnswers(): string[] { return this.notes().filter(note => note.answer !== undefined).map(note => note.answer) }

  /** Sends a text and waits until its turn is over and nothing waits. */
  async run(text: string, kind: 'brief' | 'message' | 'user' = 'message', dispatchId = crypto.randomUUID()): Promise<string> {
    const before = this.turns.filter(state => state !== 'started').length
    this.control.deliver({ dispatchId, kind, text })
    await until(`turn of ${text.slice(0, 60)} (lost ${this.lost}) ${this.output.slice(-300)}`, () => this.lost
      || (this.turns.filter(state => state !== 'started').length > before && !this.control.busy))
    return dispatchId
  }

  async close(): Promise<void> {
    this.control.end()
    await until('supervisor exit', () => this.exit !== undefined, 5000).catch(() => { this.process.kill('SIGKILL') })
    chmodSync(this.root, 0o700)
    rmSync(this.root, { recursive: true, force: true })
  }
}
