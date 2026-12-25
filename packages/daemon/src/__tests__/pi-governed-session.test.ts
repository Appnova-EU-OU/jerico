// The adapter alone, with the frames that a faulty daemon could send. Through
// the daemon these repeats never arrive, so only this test sees the second list.
import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { PI_LIMITS, piToolsForProfile, type PiControlBody } from '@jerico/shared'
import { PiGovernedSession, type PiSdk, type PiSdkEvent } from '../pty/pi-governed-session.js'

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

async function open(options: { prompt?: (build: string) => string } = {}) {
  const sent: PiControlBody<'modelToSupervisor'>[] = []
  const prompts: string[] = []
  const gate: { release?: () => void; hold: boolean } = { hold: false }
  const sdk: PiSdk = {
    ModelRuntime: { create: async () => ({ getAvailable: async () => [{ provider: 'p', id: 'm' }], getError: () => undefined, settleCredentialWrites: async () => {} }) },
    SettingsManager: { inMemory: settings => settings }, SessionManager: { inMemory: cwd => cwd }, createExtensionRuntime: () => ({}),
    createBashToolDefinition: () => { throw new Error('a reader has no shell') },
    createAgentSession: async raw => {
      const { tools, resourceLoader, model } = raw as { tools: string[]; model: { provider: string; id: string }; resourceLoader: { getSystemPrompt(): string } }
      let listener: (event: PiSdkEvent) => void = () => {}
      return { session: {
        model, thinkingLevel: 'medium', get systemPrompt() { return (options.prompt ?? (text => text))(resourceLoader.getSystemPrompt()) },
        getAvailableThinkingLevels: () => [], getActiveToolNames: () => tools, setActiveToolsByName: () => {}, bindExtensions: async () => {},
        subscribe: next => { listener = next; return () => {} },
        prompt: async text => {
          prompts.push(text)
          if (gate.hold) await new Promise<void>(resolve => { gate.release = resolve })
          listener({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } })
        },
        abort: async () => {}, dispose: () => {},
      } }
    },
  }
  const session = new PiGovernedSession({
    sdk, selection: { sdkEntry: '', enrollment: '/e', scratch: '/s', cwd: '/p', denied: [] },
    bridge: { listTools: async () => ({ tools: piToolsForProfile('reviewer').map(name => ({ name, inputSchema: {} })) }), callTool: async () => ({ content: [] }) },
    send: body => { sent.push(body) }, write: () => {},
  })
  await session.start({ v: 1, seq: 1, t: 'start', profile: 'reviewer', provider: 'p', modelId: 'm', systemPrompt: 'Role RULES', rulesDigest: 'd', rulesText: 'RULES' })
  const submit = (n: number, text = `text ${n}`, hash = sha256(text)) => session.submit({ v: 1, seq: 2, t: 'submit', dispatchId: id(n), kind: 'message', text, sha256: hash })
  return { session, sent, prompts, gate, submit, answers: () => sent.filter(body => body.t === 'accepted' || body.t === 'refused').map(body => body.t === 'refused' ? body.reason : body.t) }
}

test('the same id starts one turn, while it runs, after it ended, and with another text', async () => {
  const { prompts, gate, submit, answers } = await open()
  gate.hold = true
  submit(1)
  submit(1)
  await Bun.sleep(5)
  gate.hold = false
  gate.release!()
  await Bun.sleep(5)
  submit(1)
  submit(1, 'another text')
  await Bun.sleep(5)
  expect(prompts).toEqual(['text 1'])
  expect(answers()).toEqual(['accepted', 'accepted', 'accepted', 'accepted'])
})

test('a text that does not match its hash, or is empty, starts no turn', async () => {
  const { prompts, submit, answers } = await open()
  submit(1, 'changed on the way', sha256('original'))
  submit(2, '  ')
  submit(3, 'x'.repeat(PI_LIMITS.submitTextBytes + 1))
  await Bun.sleep(5)
  expect(prompts).toEqual([])
  expect(answers()).toEqual(['pi_dispatch_invalid', 'pi_dispatch_invalid', 'pi_text_too_large'])
})

test('the list of the adapter is full at its limit and forgets nothing', async () => {
  const { prompts, submit, answers } = await open()
  for (let n = 0; n < PI_LIMITS.dispatchIds; n++) { submit(n); if (n % 4 === 3) await Bun.sleep(0) }
  await Bun.sleep(20)
  expect(prompts).toHaveLength(PI_LIMITS.dispatchIds)
  submit(9999)
  submit(0)
  await Bun.sleep(5)
  expect(prompts).toHaveLength(PI_LIMITS.dispatchIds)
  expect(answers().slice(-2)).toEqual(['pi_ledger_full', 'accepted'])
})

test('a prompt that the SDK changed is never reported as delivered', async () => {
  for (const prompt of [(text: string) => text.replace('RULES', ''), (text: string) => `Pi default. ${text}`]) {
    expect(open({ prompt })).rejects.toThrow('prompt_changed')
  }
})
