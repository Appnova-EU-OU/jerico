// The adapter with the real Pi SDK and a provider on loopback. Pi is not a
// dependency of this repository, so the test needs the path of an installed
// package in JERICO_PI_TEST_PACKAGE and does nothing without it. It starts Node
// with the SDK. It never starts Pi and never reads a real login.
import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isCheckedPiRelease } from '../pty/pi-governed-launch.js'
import { Harness, until } from './pi-governed-harness.js'

const pkg = process.env.JERICO_PI_TEST_PACKAGE
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

interface ProviderRequest { messages: Array<{ role: string; content: unknown; tool_calls?: unknown }>; tools?: Array<{ function: { name: string } }> }
type Reply = { text: string; tokens?: number } | { tool: string; args: object } | { status: number }

function provider(reply: (request: ProviderRequest, index: number) => Reply) {
  const requests: ProviderRequest[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const body = await request.json() as ProviderRequest
      requests.push(body)
      const answer = reply(body, requests.length - 1)
      if ('status' in answer) return new Response('{"error":{"message":"overloaded"}}', { status: answer.status, headers: { 'content-type': 'application/json' } })
      const delta = 'text' in answer ? { role: 'assistant', content: answer.text }
        : { role: 'assistant', tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: answer.tool, arguments: JSON.stringify(answer.args) } }] }
      const chunk = (value: object) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'model', ...value })}\n\n`
      const prompt = ('tokens' in answer && answer.tokens) || 100
      return new Response(chunk({ choices: [{ index: 0, delta, finish_reason: null }] })
        + chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'text' in answer ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: prompt, completion_tokens: 10, total_tokens: prompt + 10 } })
        + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  return { requests, stop: () => server.stop(true), url: `http://127.0.0.1:${server.port}/v1` }
}

const open = (profile: 'reviewer' | 'developer', url: string) => Harness.open({
  profile, sdkEntry: join(pkg!, 'dist/bundle/index.js'),
  prepare: ({ enrollment, project }) => {
    writeFileSync(join(enrollment, 'auth.json'), '{}', { mode: 0o600 })
    writeFileSync(join(enrollment, 'models.json'), JSON.stringify({ providers: { fixture: {
      baseUrl: url, api: 'openai-completions', apiKey: 'loopback', models: [{ id: 'model', contextWindow: 40_000, maxTokens: 1000 }],
    } } }))
    writeFileSync(join(project, 'a.txt'), 'content of a\n')
  },
})
const system = (request: ProviderRequest): string => request.messages.filter(message => message.role === 'system' || message.role === 'developer')
  .map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n---\n')

test('the stored hash is the hash of the installed release', () => {
  if (!pkg) return
  expect(isCheckedPiRelease({ entry: join(pkg, 'dist/bundle/cli.js'), version: '1.7.0' })).toBe(true)
})

test('a reviewer reads through the file child, and a retry is not a second turn', async () => {
  if (!pkg) return
  let failed = false
  const fake = provider(request => {
    const last = request.messages.at(-1)!
    if (!failed) { failed = true; return { status: 503 } }
    return last.role === 'tool' ? { text: 'done reading' } : { tool: 'project_read', args: { path: 'a.txt' } }
  })
  const h = await open('reviewer', fake.url)
  try {
    await h.ready()
    await h.run('First line\nSecond line')
    expect(h.turns).toEqual(['started', 'ended'])
    expect(JSON.stringify(fake.requests.at(-1)!.messages)).toContain('content of a')
    const users = fake.requests.at(-1)!.messages.filter(message => message.role === 'user')
    expect(users).toHaveLength(1)
    expect(JSON.stringify(users[0]!.content)).toContain('First line\\nSecond line')
    expect(fake.requests[0]!.tools!.map(tool => tool.function.name).sort()).toEqual([
      'bridge_ack_task_steer', 'bridge_complete_free_task', 'bridge_get_my_task', 'bridge_get_task_steers', 'bridge_record_event',
      'project_git', 'project_list', 'project_read', 'project_search'])
    expect(h.output).toContain('done reading')

    // New rules in the middle of a conversation, without a compaction.
    h.control.setRules({ ...h.start.rules, digest: 'b'.repeat(64), text: 'NEW RULES TEXT' })
    await until('rules', () => h.rules.length === 2)
    await h.run('again')
    expect(system(fake.requests.at(-1)!)).toContain('NEW RULES TEXT')
    expect(system(fake.requests.at(-1)!)).not.toContain(h.start.rules.text)
  } finally { await h.close(); fake.stop() }
}, 60_000)

test('the rules stay in the system prompt through a compaction and can be replaced afterwards', async () => {
  if (!pkg) return
  const long = 'words '.repeat(8000)
  const fake = provider((_request, index) => index < 3 ? { text: `answer ${index} ${long}`, tokens: 39_000 } : { text: `answer ${index}`, tokens: 500 })
  const h = await open('reviewer', fake.url)
  try {
    await h.ready()
    const { text } = h.start.rules
    await h.run(`one ${long}`)
    await h.run(`two ${long}`)
    await h.run('three')
    expect(h.output).toContain('Compacting the conversation')
    const after = fake.requests.at(-1)!
    // The first text was replaced by a summary, so the compaction took place.
    expect(JSON.stringify(after.messages)).not.toContain('one words')
    expect(system(after)).toContain(h.start.systemPrompt)
    expect(system(after).split(text)).toHaveLength(2)

    h.control.setRules({ ...h.start.rules, digest: 'b'.repeat(64), text: 'NEW RULES TEXT' })
    await until('rules', () => h.rules.length === 2)
    expect(h.rules[1]).toEqual({ source: 'resume', digest: 'b'.repeat(64), textDigest: sha256('NEW RULES TEXT') })
    await h.run('four')
    const replaced = system(fake.requests.at(-1)!)
    expect(replaced).toContain('NEW RULES TEXT')
    expect(replaced).not.toContain(text)
  } finally { await h.close(); fake.stop() }
}, 90_000)

test('a developer uses the tools of Pi, and its shell has the user environment only', async () => {
  if (!pkg) return
  const steps: Reply[] = [
    { tool: 'write', args: { path: 'b.txt', content: 'written' } },
    { tool: 'bash', args: { command: 'env | cut -d= -f1 | sort | tr "\\n" " " > env.txt; echo "$HOME" > home.txt' } },
    { text: 'finished' },
  ]
  const fake = provider((_request, index) => steps[index] ?? { text: 'more' })
  const h = await open('developer', fake.url)
  try {
    await h.ready()
    await h.run('work')
    expect(readFileSync(join(h.project, 'b.txt'), 'utf8')).toBe('written')
    expect(readFileSync(join(h.project, 'home.txt'), 'utf8').trim()).toBe(h.root)
    const names = readFileSync(join(h.project, 'env.txt'), 'utf8')
    expect(names).toContain('USER_VALUE')
    expect(names).not.toMatch(/BRIDGE_|JERICO_|PI_/)
    expect(fake.requests[0]!.tools!.map(tool => tool.function.name).sort()).toEqual([
      'bash', 'bridge_ack_task_steer', 'bridge_complete_free_task', 'bridge_get_my_task', 'bridge_get_task_steers', 'bridge_record_event', 'edit', 'read', 'write'])
    expect(existsSync(join(h.enrollment, 'auth.json'))).toBe(true)
  } finally { await h.close(); fake.stop() }
}, 60_000)
