// The real supervisor, model process and file child, started with Node. The MCP
// child, the SDK and the provider are stand-ins (pi-governed-harness.ts).
import { afterEach, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PI_LIMITS, PiControlEncoder, piToolsForProfile } from '@jerico/shared'
import { piGovernedTools } from '../pty/pi-governed-paths.js'
import { SEAL_REMINDER } from '../pty/pi-governed-session.js'
import { Harness, until, type HarnessOptions } from './pi-governed-harness.js'

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const open = new Set<Harness>()
const start = async (options: HarnessOptions) => {
  const h = await Harness.open(options)
  open.add(h)
  return await h.ready()
}
afterEach(async () => { for (const h of open) await h.close(); open.clear() })

/** Every process below the supervisor, with its command line and environment as the system shows them. */
function processes(h: Harness): Array<{ pid: number; command: string }> {
  const all = execFileSync('/bin/ps', ['-Awwo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n')
    .map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(match => match !== null)
    .map(match => ({ pid: Number(match[1]), ppid: Number(match[2]), command: match[3]! }))
  return all.filter(item => item.ppid === h.process.pid)
}

const CREDENTIAL = 'BRIDGE_PANEL_CREDENTIAL'

test('each process holds what the contract allows, and nothing else', async () => {
  for (const profile of ['reviewer', 'developer'] as const) {
    const h = await start({ profile })
    await h.run('hello')
    const notes = h.notes()
    const bridge = notes.find(note => note.process === 'bridge' && note.env)!
    const model = notes.find(note => note.process === 'model' && note.env)!
    const keys = (env: object) => Object.keys(env).filter(key => key !== '__CF_USER_TEXT_ENCODING').sort()
    expect(bridge.argv).toEqual(['--pi-governed-stdio'])
    expect(keys(bridge.env)).toEqual(['BRIDGE_PANEL_CREDENTIAL', 'BRIDGE_PANEL_ID', 'BRIDGE_PROJECT_ID', 'BRIDGE_SERVER_URL', 'BRIDGE_SPAWN_ATTEMPT_ID',
      'BRIDGE_WORKSPACE_ID', 'HOME', 'HTTP_MODE', 'PATH', 'TMPDIR'])
    expect(JSON.stringify(bridge)).not.toContain(h.project)
    expect(JSON.stringify(bridge)).not.toContain(h.enrollment)
    expect(keys(model.env)).toEqual(['HOME', 'PATH', 'PI_CODING_AGENT_DIR', 'PI_OFFLINE', 'SHELL', 'TERM', 'TMPDIR'])
    expect(JSON.stringify(model)).not.toContain(h.control.env.JERICO_PI_CONTROL_SECRET)

    const children = processes(h)
    const find = (name: string) => children.filter(item => item.command.includes(name))
    expect(children).toHaveLength(profile === 'reviewer' ? 3 : 2)
    expect(find('bridge-mcp.cjs')).toHaveLength(1)
    const files = find('pi-governed-files.cjs')
    const adapter = find('pi-governed-session.cjs')[0]!
    if (profile === 'reviewer') {
      // Only the file child may read the project, and it may read nothing else.
      const reads = [...files[0]!.command.matchAll(/--allow-fs-read=(\S+)/g)].map(match => match[1])
      expect(reads).toEqual([join(h.root, 'install/pi-governed-files.cjs'), h.project])
      expect(files[0]!.command).toContain('--permission')
      expect(files[0]!.command).not.toMatch(/allow-net|allow-child|allow-fs-write/)
      expect(adapter.command).toContain('--permission')
      expect(adapter.command).not.toContain('--allow-child-process')
      expect(adapter.command).not.toContain(`--allow-fs-read=${h.project}`)
      expect(model.cwd).toBe(join(h.launchDir, 'home'))
    } else {
      expect(files).toEqual([])
      expect(adapter.command).not.toContain('--permission')
    }
    // The secrets are never on a command line.
    for (const { command } of children) expect(command).not.toMatch(/jpc1\.|LOGIN-SECRET/)
    console.log(`observed ${profile}: ${JSON.stringify({ bridge: keys(bridge.env), model: keys(model.env), files: files.length })}`)
  }
}, 60_000)

test('the file child gets a clean environment and refuses to run without its limits', async () => {
  const h = await start({ profile: 'reviewer', extraEnv: {} })
  const child = join(h.root, 'install/pi-governed-files.cjs')
  const { spawnSync } = await import('node:child_process')
  const { node } = await import('./pi-governed-harness.js')
  const files = JSON.stringify({ root: h.project, denied: [] })
  const run = (flags: string[], env: Record<string, string>) => spawnSync(node, [...flags, child], { input: '', env: { PATH: '/usr/bin', JERICO_PI_FILES: files, ...env } }).status
  const limits = ['--permission', `--allow-fs-read=${child}`, `--allow-fs-read=${h.project}`]
  expect(run(limits, {})).toBe(0)
  expect(run([], {})).toBe(1)
  expect(run([...limits, '--allow-child-process'], {})).toBe(1)
  expect(run([...limits, '--allow-fs-write=*'], {})).toBe(1)
  for (const key of [CREDENTIAL, 'JERICO_PI_CONTROL_SECRET', 'JERICO_PI_SESSION']) expect(run(limits, { [key]: 'x' })).toBe(1)
}, 30_000)

test('the model process exits when it finds an identity', async () => {
  const { spawnSync } = await import('node:child_process')
  const { node } = await import('./pi-governed-harness.js')
  const h = await start({ profile: 'developer' })
  for (const key of [CREDENTIAL, 'BRIDGE_TOKEN', 'JERICO_PI_CONTROL', 'JERICO_PI_CONTROL_SECRET']) {
    const result = spawnSync(node, [join(h.root, 'install/pi-governed-session.cjs')], { env: { PATH: '/usr/bin', JERICO_PI_SESSION: '{}', [key]: 'x' }, encoding: 'utf8', timeout: 3000, killSignal: 'SIGKILL' })
    expect([key, result.status]).toEqual([key, 1])
  }
}, 30_000)

test('read-only profiles reach the project through the file child, and never the login or a way out', async () => {
  const h = await start({
    profile: 'reviewer',
    prepare: ({ project, enrollment }) => {
      writeFileSync(join(project, 'a.txt'), 'hello file\n')
      symlinkSync(join(enrollment, 'auth.json'), join(project, 'link'))
      mkdirSync(join(project, 'denied'))
      writeFileSync(join(project, 'denied/x'), 'LOGIN-SECRET')
      execFileSync('git', ['init', '-q'], { cwd: project, env: { PATH: process.env.PATH!, HOME: project } })
    },
  })
  const paths = ['a.txt', 'link', `${'../'.repeat(1)}agent/auth.json`, join(h.enrollment, 'auth.json'), 'denied/x']
  await h.run([...paths.map(path => `call project_read ${JSON.stringify({ path })}`),
    'call project_search {"query":"LOGIN-SECRET"}', 'call project_git {"op":"status"}', 'call project_git {"op":"diff","from":"--output=x"}'].join('\n'))
  const answers = h.toolAnswers()
  expect(answers[0]).toBe('hello file\n')
  for (const answer of answers.slice(1, 5)) expect(answer).toStartWith('ERROR ')
  expect(answers[5]).toBe('no match')
  expect(answers[6]).toContain('?? a.txt')
  expect(answers[7]).toBe('ERROR invalid revision')
  expect(answers.join('\n')).not.toContain('LOGIN-SECRET')
}, 30_000)

test('the shell of a developer has the environment of the user and no identity', async () => {
  const h = await start({ profile: 'developer' })
  await h.run('call bash {"command":"env | cut -d= -f1 | sort | tr \'\\\\n\' \' \'; echo; pwd; echo $HOME"}')
  const [names, cwd, home] = h.toolAnswers()[0]!.split('\n')
  expect(names).toContain('USER_VALUE')
  expect(names).not.toMatch(/BRIDGE_|JERICO_/)
  expect(cwd).toBe(h.project)
  expect(home).toBe(h.root)
  expect(h.output).toContain('This worker has a shell and write access')
}, 30_000)

test('ready names the tools, model and digests of the prompt in use', async () => {
  for (const profile of ['orchestrator', 'planner', 'executor'] as const) {
    const h = await start({ profile })
    expect(h.rules).toEqual([{ source: 'startup', digest: 'a'.repeat(64), textDigest: sha256(h.start.rules.text) }])
    expect(piGovernedTools(profile).slice(0, piToolsForProfile(profile).length)).toEqual([...piToolsForProfile(profile)])
  }
}, 60_000)

test('a different tool list of the MCP child stops the start', async () => {
  const h = await Harness.open({ profile: 'reviewer', prepare: ({ root }) => {
    const file = join(root, 'answers.json')
    const all = JSON.parse(readFileSync(file, 'utf8'))
    all.tools.reviewer.push('bridge_spawn_worker')
    writeFileSync(file, JSON.stringify(all))
  } })
  open.add(h)
  await until('lost', () => h.lost)
  expect(h.lost).toBe('fatal:model_ended')
  expect(h.output).toContain('bridge_tools_differ')
}, 30_000)

test('multi-line text is one turn, texts run in order, and the same id is one turn', async () => {
  const h = await start({ profile: 'reviewer' })
  const first = crypto.randomUUID()
  h.control.deliver({ dispatchId: first, kind: 'message', text: 'one\ntwo\n\nthree' })
  h.control.deliver({ dispatchId: first, kind: 'message', text: 'one\ntwo\n\nthree' })
  h.control.deliver({ dispatchId: crypto.randomUUID(), kind: 'user', text: 'second' })
  await until('both turns', () => h.turns.length === 4)
  expect(h.prompts()).toEqual(['one\ntwo\n\nthree', 'second'])
  expect(h.turns).toEqual(['started', 'ended', 'started', 'ended'])
  expect(h.verdicts.map(item => item.verdict)).toEqual(['delivered', 'delivered'])
  expect(h.output).not.toContain('\u001b')
}, 30_000)

test('control characters and 256 KiB arrive as they were sent', async () => {
  const h = await start({ profile: 'reviewer' })
  const text = `tab\t "quote" \\ \u0007 🙂 é\n${'x'.repeat(250_000)}`
  await h.run(text)
  expect(h.prompts()).toEqual([text])
}, 30_000)

test('eight texts may wait behind the running one, and the next is refused', async () => {
  const h = await start({ profile: 'reviewer' })
  h.control.deliver({ dispatchId: crypto.randomUUID(), kind: 'message', text: 'hang' })
  await until('running', () => h.turns.length === 1)
  for (let n = 0; n <= PI_LIMITS.waitingTexts; n++) h.control.deliver({ dispatchId: crypto.randomUUID(), kind: 'message', text: `t${n}` })
  await until('answers', () => h.verdicts.length === 10)
  expect(h.verdicts.at(-1)).toMatchObject({ verdict: 'unsupported', reason: 'pi_queue_full' })
  expect(h.verdicts.filter(item => item.verdict === 'delivered')).toHaveLength(9)
}, 30_000)

test('the seal reminder comes once, only for an unsealed brief, and under the id of the brief', async () => {
  const h = await start({ profile: 'developer' })
  h.answer('bridge_complete_free_task', { ok: true, completionId: 'c' })
  await h.run('call bridge_complete_free_task {"outcome":"complete"}', 'brief')
  expect(h.prompts()).toHaveLength(1)
  await h.run('a message without a seal', 'message')
  expect(h.prompts()).toHaveLength(2)

  await h.run('a brief without a seal', 'brief')
  expect(h.prompts().slice(2)).toEqual(['a brief without a seal', SEAL_REMINDER])
  expect(h.turns.slice(-4)).toEqual(['started', 'ended', 'started', 'ended'])

  // A refused seal is no seal, and a brief that failed is reminded too.
  h.answer('bridge_complete_free_task', { ok: false, error: 'receipt_invalid' }, true)
  await h.run('call bridge_complete_free_task {}\nfail', 'brief')
  expect(h.prompts().slice(4)).toEqual(['call bridge_complete_free_task {}\nfail', SEAL_REMINDER])
  expect(h.turns.slice(-4)).toEqual(['started', 'failed', 'started', 'ended'])
  expect(h.verdicts).toHaveLength(4)
}, 30_000)

test('the body of a refusal from the server reaches the model', async () => {
  const h = await start({ profile: 'reviewer' })
  const body = { ok: false, error: 'panel_identity_pending', retryable: true, rules: 'Read the rules again.' }
  h.answer('bridge_record_event', body, true)
  await h.run('call bridge_record_event {"eventType":"worker_report"}')
  expect(h.toolAnswers()).toEqual([`ERROR ${JSON.stringify(body)}`])
  expect(h.notes().find(note => note.call)!.call).toMatchObject({ name: 'bridge_record_event', arguments: { eventType: 'worker_report' } })
}, 30_000)

test('compaction and the bounded retry are on, and the cache warmer is off', async () => {
  const h = await start({ profile: 'reviewer' })
  await h.run('hello')
  expect(h.notes().find(note => note.settings)!.settings).toEqual({ compaction: { enabled: true }, retry: { enabled: true }, cacheWarming: 'off' })
}, 30_000)

test('rules are replaced between turns, and confirmed at once when the text is the same', async () => {
  const h = await start({ profile: 'reviewer', systemPrompt: 'Role text\n\n[JERICO RULES]\n1. A fixture rule.\n\nAfter' })
  h.control.deliver({ dispatchId: crypto.randomUUID(), kind: 'message', text: 'hang' })
  await until('running', () => h.turns.length === 1)
  h.control.setRules({ ...h.start.rules, digest: 'c'.repeat(64) })
  await until('same text', () => h.rules.length === 2)
  expect(h.rules[1]).toEqual({ source: 'resume', digest: 'c'.repeat(64), textDigest: sha256(h.start.rules.text) })
  h.control.setRules({ ...h.start.rules, digest: 'd'.repeat(64), text: 'NEW RULES $& $1' })
  await Bun.sleep(200)
  expect(h.rules).toHaveLength(2)
  h.process.kill('SIGINT')
  await until('new text', () => h.rules.length === 3)
  expect(h.rules[2]).toEqual({ source: 'resume', digest: 'd'.repeat(64), textDigest: sha256('NEW RULES $& $1') })
  await h.run('next')
  expect(h.notes().filter(note => note.system).at(-1)!.system).toStartWith('Role text\n\nNEW RULES $& $1\n\nAfter\n\n<cwd>')
  h.control.setRules({ ...h.start.rules, digest: 'e'.repeat(64), text: 'x'.repeat(PI_LIMITS.systemPromptBytes) })
  await until('note', () => h.output.includes('The old rules stay'))
  expect(h.rules).toHaveLength(3)
}, 30_000)

test('a typed line is a turn without a verdict, and Ctrl-C stops the turn but not the panel', async () => {
  const h = await start({ profile: 'reviewer' })
  h.process.stdin!.write('typed line\n\n')
  await until('typed turn', () => h.turns.length === 2)
  expect(h.prompts()).toEqual(['typed line'])
  expect(h.verdicts).toEqual([])
  expect(h.control.report().deliveries).toEqual([])
  h.control.deliver({ dispatchId: crypto.randomUUID(), kind: 'message', text: 'hang' })
  await until('running', () => h.turns.length === 3)
  h.process.kill('SIGINT')
  await until('stopped', () => h.turns.length === 4)
  expect(h.turns.at(-1)).toBe('failed')
  await h.run('still there')
  expect(h.turns.at(-1)).toBe('ended')
}, 30_000)

test('after Ctrl-D the terminal still takes lines, and Ctrl-C still stops only the turn', async () => {
  for (const profile of ['reviewer', 'developer'] as const) {
    const h = await start({ profile, terminal: 'controlling' })
    const keys = (data: string) => { h.process.stdin!.write(data) }
    keys('first line\r')
    await until('first turn', () => h.turns.length === 2)
    keys('\x04')
    await Bun.sleep(200)
    keys('\x04')
    await Bun.sleep(200)
    keys('hang\r')
    await until(`turn after Ctrl-D (${h.output.slice(-300)})`, () => h.turns.length === 3)
    keys('\x03')
    await until(`stopped (lost ${h.lost}, exit ${h.exit})`, () => h.turns.length === 4 || h.lost !== undefined)
    expect([h.turns.at(-1), h.lost, h.exit]).toEqual(['failed', undefined, undefined])
    keys('still there\r')
    await until('next turn', () => h.turns.length === 6)
    expect(h.prompts()).toEqual(['first line', 'hang', 'still there'])
  }
}, 60_000)

test('a terminal that is gone ends the panel, or is left alone without a loop', async () => {
  const hung = await start({ profile: 'reviewer', terminal: 'controlling' })
  hung.process.stdin!.end()
  await until('exit', () => hung.exit !== undefined, 5000)
  expect(existsSync(hung.launchDir)).toBe(false)

  // No SIGHUP: only the end of the input tells the supervisor.
  const quiet = await start({ profile: 'reviewer', terminal: 'detached' })
  const [supervisor] = processes(quiet)
  quiet.process.stdin!.end()
  await Bun.sleep(500)
  const cpuSeconds = () => {
    const time = execFileSync('/bin/sh', ['-c', `/bin/ps -o time= -p ${supervisor!.pid} || true`], { encoding: 'utf8' }).trim()
    return time ? time.split(':').reduce((total, part) => total * 60 + Number(part), 0) : 0
  }
  const before = cpuSeconds()
  await Bun.sleep(2000)
  expect(cpuSeconds() - before).toBeLessThanOrEqual(1)
  quiet.control.end()
  await until('supervisor gone', () => {
    try { process.kill(supervisor!.pid, 0); return false } catch { return true }
  }, 5000)
}, 60_000)

test('the shutdown ends although another process holds a pipe of a child open', async () => {
  const h = await start({ profile: 'reviewer', holdBridgePipe: true })
  const held = h.notes().find(note => note.held)!.held as number
  try {
    const from = Date.now()
    h.control.end()
    await until('exit', () => h.exit !== undefined, 8000)
    expect(Date.now() - from).toBeLessThan(8000)
    expect(h.exit).toBe(0)
    expect(existsSync(h.launchDir)).toBe(false)
  } finally { process.kill(held, 'SIGKILL') }
}, 30_000)

test('a brief that is too large when it is encoded again is refused, and the panel stays', async () => {
  const h = await start({ profile: 'reviewer' })
  // The supervisor counts its typed lines too, so its numbers get longer than the daemon's.
  for (let line = 1; line <= 10; line++) {
    h.process.stdin!.write(`line ${line}\n`)
    await until(`typed ${line}`, () => h.turns.length === line * 2)
  }
  const dispatchId = crypto.randomUUID()
  const encodedBytes = (text: string) => {
    const encoder = new PiControlEncoder('supervisorToModel')
    // The daemon sends `start` first, so this brief has its second number.
    encoder.encode({ t: 'stop' })
    return encoder.encode({ t: 'submit', dispatchId, kind: 'brief', text, sha256: sha256(text) }).length - 4
  }
  // A control character takes 6 bytes in JSON.
  const room = PI_LIMITS.frameBytes - encodedBytes('')
  const text = '\u0001'.repeat(Math.floor(room / 6)) + 'a'.repeat(room % 6)
  expect(encodedBytes(text)).toBe(PI_LIMITS.frameBytes)
  expect(h.control.deliver({ dispatchId, kind: 'brief', text })).toBeUndefined()
  await until('verdict', () => h.verdicts.length > 0 || h.lost !== undefined)
  expect([h.lost, h.verdicts]).toEqual([undefined, [{ dispatchId, verdict: 'unsupported', reason: 'pi_text_too_large' }]])
  await h.run('after')
  expect(h.turns.at(-1)).toBe('ended')
}, 60_000)

test('the end of the channel ends every process and removes the private directory', async () => {
  const h = await start({ profile: 'reviewer' })
  const children = processes(h).map(item => item.pid)
  expect(children).toHaveLength(3)
  h.control.deliver({ dispatchId: crypto.randomUUID(), kind: 'message', text: 'hang' })
  await until('running', () => h.turns.length === 1)
  h.control.end()
  await until('exit', () => h.exit !== undefined)
  expect(h.exit).toBe(0)
  const alive = execFileSync('/bin/ps', ['-Ao', 'pid='], { encoding: 'utf8' }).split('\n').map(Number)
  expect(children.filter(pid => alive.includes(pid))).toEqual([])
  expect(existsSync(h.launchDir)).toBe(false)
}, 30_000)

test('the end of one child ends the panel with a reason', async () => {
  for (const [name, reason] of [['bridge-mcp.cjs', 'bridge_ended'], ['pi-governed-files.cjs', 'files_ended'], ['pi-governed-session.cjs', 'model_ended']] as const) {
    const h = await start({ profile: 'reviewer' })
    process.kill(processes(h).find(item => item.command.includes(name))!.pid, 'SIGKILL')
    await until('lost', () => h.lost)
    expect(h.lost).toBe(`fatal:${reason}`)
    await until('exit', () => h.exit !== undefined)
    expect(existsSync(h.launchDir)).toBe(false)
  }
}, 60_000)
