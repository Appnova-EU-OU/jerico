import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PI_DELIVERY_REASONS, PI_LIMITS, PiControlDecoder, PiControlEncoder, type PiControlBody } from '@jerico/shared'
import { controlBytes, INVALID_CONTROL_STREAMS, joinBytes } from '../../../shared/src/__tests__/pi-governed-contract.js'
import { createControlDirectory, PiGovernedControl, startFrameFits, type PiGovernedStart } from '../pty/pi-governed-control.js'
import { piGovernedTools } from '../pty/pi-governed-paths.js'

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const rules = { packId: 'builtin', packVersion: 1, digest: 'a'.repeat(64), text: 'RULES', chars: 5 }
const start: PiGovernedStart = { profile: 'reviewer', provider: 'p', modelId: 'm', effort: 'high', systemPrompt: 'Role\nRULES', rules }
const readyFrame = {
  t: 'ready' as const, provider: 'p', modelId: 'm', effort: 'high', promptSha256: sha256(start.systemPrompt),
  rulesTextDigest: sha256('RULES'), tools: piGovernedTools('reviewer'),
}
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const open = new Set<{ close(): void }>()
afterEach(() => { for (const item of open) item.close(); open.clear() })
const until = async (check: () => unknown) => {
  for (let i = 0; !check(); i++) { if (i > 400) throw new Error('timeout'); await Bun.sleep(5) }
}

/** Plays the supervisor. */
class Peer {
  readonly encoder = new PiControlEncoder('supervisorToDaemon')
  readonly decoder = new PiControlDecoder('daemonToSupervisor')
  readonly frames: Array<Record<string, any>> = []
  closed = false
  constructor(readonly socket: Socket) {
    socket.on('data', chunk => { this.frames.push(...this.decoder.push(chunk).frames) })
    socket.on('close', () => { this.closed = true })
    socket.on('error', () => {})
    open.add({ close: () => socket.destroy() })
  }
  static to(control: PiGovernedControl): Peer { return new Peer(connect(control.env.JERICO_PI_CONTROL)) }
  send(...bodies: PiControlBody<'supervisorToDaemon'>[]): void { this.socket.write(joinBytes(...bodies.map(body => this.encoder.encode(body)))) }
  of(t: string) { return this.frames.filter(frame => frame.t === t) }
}

async function listen(options: { helloMs?: number; readyMs?: number; start?: PiGovernedStart } = {}) {
  const control = await PiGovernedControl.listen(options.start ?? start, options)
  open.add({ close: () => control.end() })
  const log: string[] = []
  control.attach({
    ready: () => log.push('ready'),
    verdict: (dispatchId, { verdict, reason }) => log.push(`${dispatchId.slice(-2)}:${verdict}${reason ? `:${reason}` : ''}`),
    turn: state => log.push(`turn:${state}`),
    rulesInPrompt: (source, digest, textDigest) => log.push(`rules:${source}:${digest.slice(0, 2)}:${textDigest.slice(0, 4)}`),
    lost: reason => log.push(`lost:${reason}`),
  })
  return { control, log }
}
async function ready(options?: Parameters<typeof listen>[0]) {
  const opened = await listen(options)
  const peer = Peer.to(opened.control)
  peer.send({ t: 'hello', secret: opened.control.env.JERICO_PI_CONTROL_SECRET, pid: 1 })
  await until(() => peer.of('start').length)
  peer.send(readyFrame)
  await until(() => opened.control.ready)
  return { ...opened, peer }
}

test('the directory is private, short enough, and gone after the one connection', async () => {
  const { control, log } = await listen()
  const path = control.env.JERICO_PI_CONTROL
  expect(Buffer.byteLength(path)).toBeLessThanOrEqual(100)
  expect(statSync(dirname(path)).mode & 0o777).toBe(0o700)
  expect(control.env.JERICO_PI_CONTROL_SECRET).toMatch(/^[0-9a-f]{64}$/)
  const peer = Peer.to(control)
  peer.send({ t: 'hello', secret: control.env.JERICO_PI_CONTROL_SECRET, pid: 1 })
  await until(() => peer.of('start').length)
  expect(peer.of('start')[0]).toMatchObject({ profile: 'reviewer', provider: 'p', modelId: 'm', effort: 'high', systemPrompt: 'Role\nRULES', rulesText: 'RULES' })
  expect(existsSync(dirname(path))).toBe(false)
  const second = Peer.to(control)
  await until(() => second.closed)
  expect(log).toEqual([])
})

test('a path that is too long falls back, and then governed Pi is unavailable', () => {
  const root = mkdtempSync(join(tmpdir(), 'jerico-pi-long-'))
  open.add({ close: () => rmSync(root, { recursive: true, force: true }) })
  const long = join(root, 'x'.repeat(100))
  mkdirSync(long)
  const dir = createControlDirectory(long)
  expect(dir).toMatch(/^(\/private)?\/tmp\/jpi-/)
  rmSync(dir!, { recursive: true })
  expect(createControlDirectory(long, long)).toBeUndefined()
  expect(readdirSync(long)).toEqual([])
})

test('a wrong secret closes that connection only, and the real supervisor can still connect', async () => {
  const { control, log } = await listen()
  for (const secret of ['', 'f'.repeat(64), `${control.env.JERICO_PI_CONTROL_SECRET}0`, control.env.JERICO_PI_CONTROL_SECRET.slice(1)]) {
    const wrong = Peer.to(control)
    wrong.send({ t: 'hello', secret, pid: 1 })
    await until(() => wrong.closed)
    expect(wrong.frames).toEqual([])
  }
  const noHello = Peer.to(control)
  noHello.send(readyFrame)
  await until(() => noHello.closed)
  const peer = Peer.to(control)
  peer.send({ t: 'hello', secret: control.env.JERICO_PI_CONTROL_SECRET, pid: 1 })
  await until(() => peer.of('start').length)
  expect(log).toEqual([])
})

test('a late hello and a late ready end the panel', async () => {
  const late = await listen({ helloMs: 40 })
  await until(() => late.log.length)
  expect(late.log).toEqual(['lost:hello_missing'])
  expect(existsSync(dirname(late.control.env.JERICO_PI_CONTROL))).toBe(false)
  const { control, log } = await listen({ readyMs: 40 })
  Peer.to(control).send({ t: 'hello', secret: control.env.JERICO_PI_CONTROL_SECRET, pid: 1 })
  await until(() => log.length)
  expect(log).toEqual(['lost:ready_missing'])
})

test('ready counts only with the expected model, effort, prompt, rules and tools', async () => {
  const changes = [
    { provider: 'other' }, { modelId: 'other' }, { effort: null }, { effort: 'low' }, { promptSha256: sha256('other') }, { rulesTextDigest: sha256('other') },
    { tools: readyFrame.tools.slice(1) }, { tools: [...readyFrame.tools, 'bash'] }, { tools: [...readyFrame.tools.slice(1), 'bash'] },
  ]
  for (const change of changes) {
    const { control, log } = await listen()
    const peer = Peer.to(control)
    peer.send({ t: 'hello', secret: control.env.JERICO_PI_CONTROL_SECRET, pid: 1 }, { ...readyFrame, ...change })
    await until(() => log.length)
    expect(log).toEqual(['lost:ready_differs'])
    expect(control.ready).toBe(false)
  }
  const good = await ready()
  expect(good.log).toEqual(['ready', `rules:startup:aa:${sha256('RULES').slice(0, 4)}`])
})

test('every fatal byte stream after hello ends the channel', async () => {
  for (const { name, bytes, error } of INVALID_CONTROL_STREAMS) {
    // The fixture numbers start at 1, and `hello` used 1. Only the streams without a valid first frame keep their meaning here.
    if (!['length_invalid', 'json_invalid', 'version_invalid'].includes(error) || name.includes('after a valid frame')) continue
    const { log, peer } = await ready()
    peer.socket.write(bytes)
    await until(() => log.some(line => line.startsWith('lost')))
    expect([name, log.at(-1)]).toEqual([name, `lost:${error}`])
  }
  const gap = await ready()
  gap.peer.socket.write(controlBytes(JSON.stringify({ v: 1, seq: 9, t: 'accepted', dispatchId: id(1) })))
  await until(() => gap.log.at(-1) === 'lost:seq_invalid')
  const cut = await ready()
  cut.peer.socket.end(controlBytes('{"v":1}').slice(0, 6))
  await until(() => cut.log.at(-1) === 'lost:truncated')
})

test('the id is in the list when deliver returns, and a repeat never sends a second submit', async () => {
  const { control, log, peer } = await ready()
  log.length = 0
  const brief = { dispatchId: id(1), kind: 'brief' as const, text: 'First\nSecond é' }
  expect(control.deliver(brief)).toBeUndefined()
  expect(control.report().deliveries).toEqual([{ dispatchId: id(1), state: 'pending' }])
  expect(control.deliver(brief)).toBeUndefined()
  await until(() => peer.of('submit').length)
  peer.send({ t: 'accepted', dispatchId: id(1) }, { t: 'turn', state: 'started', dispatchId: id(1) })
  await until(() => log.length === 2)
  expect(control.deliver(brief)).toEqual({ verdict: 'delivered' })
  // Another text under the same id: the answer for the first one, and no refusal that would fail the running task.
  expect(control.deliver({ ...brief, text: 'other' })).toEqual({ verdict: 'delivered' })
  control.deliver({ dispatchId: id(2), kind: 'message', text: 'marker' })
  await until(() => peer.of('submit').length === 2)
  expect(peer.of('submit')[0]).toMatchObject({ dispatchId: id(1), kind: 'brief', text: brief.text, sha256: sha256(brief.text) })
  expect(peer.of('submit')[1]).toMatchObject({ dispatchId: id(2) })
  peer.send({ t: 'refused', dispatchId: id(2), reason: 'pi_queue_full' })
  await until(() => log.length === 3)
  expect(log).toEqual(['01:delivered', 'turn:started', '02:unsupported:pi_queue_full'])
  expect(control.deliver({ dispatchId: id(2), kind: 'message', text: 'marker' })).toEqual({ verdict: 'unsupported', reason: 'pi_queue_full' })
})

test('unusable texts are refused with their reason', async () => {
  const early = await listen()
  early.control.deliver({ dispatchId: id(1), kind: 'brief', text: 'x' })
  expect(early.log).toEqual(['01:unsupported:pi_not_ready'])

  const { control, log } = await ready()
  log.length = 0
  expect(control.deliver({ dispatchId: 'no-uuid', kind: 'brief', text: 'x' })).toEqual({ verdict: 'unsupported', reason: 'pi_dispatch_invalid' })
  control.deliver({ dispatchId: id(2), kind: 'brief', text: ' \n' })
  control.deliver({ dispatchId: id(3), kind: 'brief', text: 'é'.repeat(PI_LIMITS.submitTextBytes / 2) + 'x' })
  // Within the text limit, but six bytes per character in JSON.
  control.deliver({ dispatchId: id(4), kind: 'brief', text: '\u001b'.repeat(200_000) })
  expect(log).toEqual(['02:unsupported:pi_dispatch_invalid', '03:unsupported:pi_text_too_large', '04:unsupported:pi_text_too_large'])
  control.deliver({ dispatchId: id(5), kind: 'brief', text: 'é'.repeat(PI_LIMITS.submitTextBytes / 2) })
  expect(control.report().deliveries[0]).toEqual({ dispatchId: id(5), state: 'pending' })
  expect(PI_DELIVERY_REASONS).toContain('pi_text_too_large')
})

test('ids are never evicted: at the limit a new text is refused and an old one is still known', async () => {
  const { control, peer } = await ready()
  for (let n = 0; n < PI_LIMITS.dispatchIds; n++) control.deliver({ dispatchId: id(n), kind: 'message', text: 'x' })
  expect(control.deliver({ dispatchId: id(9999), kind: 'message', text: 'x' })).toEqual({ verdict: 'unsupported', reason: 'pi_ledger_full' })
  expect(control.notice('x')).toBe(false)
  await until(() => peer.of('submit').length === PI_LIMITS.dispatchIds)
  peer.send({ t: 'accepted', dispatchId: id(0) })
  await until(() => control.deliver({ dispatchId: id(0), kind: 'message', text: 'x' }) !== undefined)
  expect(control.deliver({ dispatchId: id(0), kind: 'message', text: 'x' })).toEqual({ verdict: 'delivered' })
})

test('the roster lists every open delivery, then the newest settled ones', async () => {
  const { control, peer } = await ready()
  for (let n = 0; n < 300; n++) control.deliver({ dispatchId: id(n), kind: 'message', text: 'x' })
  for (let n = 1; n < 300; n++) peer.send({ t: 'refused', dispatchId: id(n), reason: 'pi_queue_full' })
  await until(() => control.report().deliveries.filter(item => item.state === 'pending').length === 1)
  const report = control.report()
  expect(report).toMatchObject({ v: 1, profile: 'reviewer', truncated: true })
  expect(report.deliveries).toHaveLength(PI_LIMITS.rosterDeliveries)
  expect(report.deliveries[0]).toEqual({ dispatchId: id(0), state: 'pending' })
  expect(report.deliveries[1]).toEqual({ dispatchId: id(299), state: 'refused', reason: 'pi_queue_full' })
  expect(report.deliveries.at(-1)!.dispatchId).toBe(id(45))
})

test('a notice has no verdict and no place in the roster, and it keeps the panel busy', async () => {
  const { control, log, peer } = await ready()
  log.length = 0
  expect(control.busy).toBe(false)
  expect(control.notice('A worker is done')).toBe(true)
  expect(control.busy).toBe(true)
  await until(() => peer.of('submit').length)
  const { dispatchId, kind } = peer.of('submit')[0]!
  expect(kind).toBe('notice')
  peer.send({ t: 'accepted', dispatchId }, { t: 'turn', state: 'started', dispatchId })
  await until(() => log.length === 1)
  expect(control.busy).toBe(true)
  peer.send({ t: 'turn', state: 'ended', dispatchId })
  await until(() => log.length === 2)
  expect(log).toEqual(['turn:started', 'turn:ended'])
  expect(control.busy).toBe(false)
  expect(control.report().deliveries).toEqual([])
})

test('a typed line is busy without a verdict. A brief may have one more turn, other texts may not', async () => {
  const { control, log, peer } = await ready()
  log.length = 0
  peer.send({ t: 'accepted', dispatchId: id(7) })
  await until(() => control.busy)
  peer.send({ t: 'turn', state: 'started', dispatchId: id(7) }, { t: 'turn', state: 'ended', dispatchId: id(7) })
  await until(() => !control.busy && log.length === 2)
  control.deliver({ dispatchId: id(1), kind: 'brief', text: 'x' })
  peer.send({ t: 'accepted', dispatchId: id(1) })
  for (const state of ['started', 'ended', 'started', 'failed'] as const) peer.send({ t: 'turn', state, dispatchId: id(1) })
  await until(() => log.length === 7)
  expect(log).toEqual(['turn:started', 'turn:ended', '01:delivered', 'turn:started', 'turn:ended', 'turn:started', 'turn:failed'])
  peer.send({ t: 'turn', state: 'started', dispatchId: id(1) })
  await until(() => log.at(-1) === 'lost:turn_unexpected')

  const other = await ready()
  other.control.deliver({ dispatchId: id(2), kind: 'message', text: 'x' })
  other.peer.send({ t: 'accepted', dispatchId: id(2) }, { t: 'turn', state: 'started', dispatchId: id(2) }, { t: 'turn', state: 'ended', dispatchId: id(2) },
    { t: 'turn', state: 'started', dispatchId: id(2) })
  await until(() => other.log.at(-1) === 'lost:turn_unexpected')
})

test('rules go out for every set, wait for ready, and an oversized text leaves the old rules', async () => {
  const { control, log } = await listen()
  control.setRules({ ...rules, digest: 'b'.repeat(64) })
  const peer = Peer.to(control)
  peer.send({ t: 'hello', secret: control.env.JERICO_PI_CONTROL_SECRET, pid: 1 })
  await until(() => peer.of('start').length)
  expect(peer.of('rules')).toEqual([])
  peer.send(readyFrame)
  await until(() => peer.of('rules').length === 1)
  control.setRules({ ...rules, text: '\u001b'.repeat(300_000) })
  control.setRules(rules)
  await until(() => peer.of('rules').length === 2)
  expect(peer.of('rules').map(frame => frame.digest[0])).toEqual(['b', 'a'])
  peer.send({ t: 'rules_applied', digest: 'b'.repeat(64), textDigest: 'cccc' })
  await until(() => log.length === 3)
  expect(log.at(-1)).toBe('rules:resume:bb:cccc')
})

test('at the end an open delivery is unconfirmed, a settled one keeps its state, and stop is sent', async () => {
  const { control, log, peer } = await ready()
  log.length = 0
  control.deliver({ dispatchId: id(1), kind: 'brief', text: 'x' })
  control.deliver({ dispatchId: id(2), kind: 'brief', text: 'x' })
  control.notice('n')
  peer.send({ t: 'accepted', dispatchId: id(1) })
  await until(() => log.length === 1)
  control.end()
  control.end()
  expect(log).toEqual(['01:delivered', '02:unconfirmed:pi_ended'])
  await until(() => peer.of('stop').length === 1 && peer.closed)
  expect(control.deliver({ dispatchId: id(1), kind: 'brief', text: 'x' })).toEqual({ verdict: 'delivered' })
})

test('a closed connection and a fatal frame are the end', async () => {
  const closed = await ready()
  closed.peer.socket.destroy()
  await until(() => closed.log.at(-1) === 'lost:channel_closed')
  const fatal = await ready()
  fatal.peer.send({ t: 'fatal', code: 'model_ended' })
  await until(() => fatal.log.at(-1) === 'lost:fatal:model_ended')
})

test('a start that does not fit into a frame is known before the launch', () => {
  expect(startFrameFits(start)).toBe(true)
  const text = '\u0001'.repeat(60_000)
  expect(startFrameFits({ ...start, systemPrompt: text + text, rules: { ...rules, text } })).toBe(false)
})
