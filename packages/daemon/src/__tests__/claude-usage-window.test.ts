import { test, expect, beforeAll, afterAll } from 'bun:test'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// #705: the context gauge must divide by the model's real window, not a flat 200K.
// Bun caches os.homedir() at startup, so a HOME override is ignored: write under
// the real projects dir in a uniquely named scratch project and remove it after.
const projDir = path.join(os.homedir(), '.claude', 'projects', `zz-fix705-${process.pid}-${Date.now()}`)

beforeAll(() => { mkdirSync(projDir, { recursive: true }) })
afterAll(() => { rmSync(projDir, { recursive: true, force: true }) })

type Msg = { model: string; tokens: number }

function line(id: string, m: Msg): string {
  return JSON.stringify({
    type: 'assistant',
    message: {
      id,
      model: m.model,
      usage: { input_tokens: m.tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 },
    },
  })
}

async function gaugePct(sessionId: string, msgs: Msg[]): Promise<number> {
  const { startClaudeUsageWatcher } = await import('../pty/claude-usage.js')
  writeFileSync(path.join(projDir, `${sessionId}.jsonl`), msgs.map((m, i) => line(`msg_${sessionId}_${i}`, m)).join('\n') + '\n')
  return await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => { stop(); reject(new Error('no usage emitted')) }, 12_000)
    const stop = startClaudeUsageWatcher('agent-' + sessionId, sessionId, (_a, pct, _t, _tok, _c, reset) => {
      if (reset) return
      clearTimeout(timer)
      stop()
      resolve(pct)
    })
  })
}

test('contextWindowFor rules', async () => {
  const { contextWindowFor } = await import('../pty/claude-usage.js')
  expect(contextWindowFor('claude-opus-5-5', 10)).toBe(1_000_000)
  expect(contextWindowFor('claude-fable-5-2', 10)).toBe(1_000_000)
  expect(contextWindowFor('claude-sonnet-5', 10)).toBe(1_000_000)
  expect(contextWindowFor('claude-opus-4-1[1m]', 10)).toBe(1_000_000)
  expect(contextWindowFor('claude-haiku-4-5', 10)).toBe(200_000)
  expect(contextWindowFor('claude-haiku-4-5', 250_000)).toBe(1_000_000)
  expect(contextWindowFor(undefined, 10)).toBe(200_000)
})

test.concurrent('165,990 tokens on claude-opus-5-5 reads 17%', async () => {
  expect(await gaugePct('s-opus', [{ model: 'claude-opus-5-5', tokens: 165_990 }])).toBe(17)
}, 20_000)

test.concurrent('165,990 tokens on claude-haiku-4-5 reads 83%', async () => {
  expect(await gaugePct('s-haiku', [{ model: 'claude-haiku-4-5', tokens: 165_990 }])).toBe(83)
}, 20_000)

test.concurrent('250,000 tokens on an unknown 200K model reads 25%, not 100%', async () => {
  expect(await gaugePct('s-unknown', [{ model: 'mystery-model', tokens: 250_000 }])).toBe(25)
}, 20_000)

test.concurrent('<synthetic> after an opus-5-5 message keeps the 1M window', async () => {
  expect(await gaugePct('s-synth', [
    { model: 'claude-opus-5-5', tokens: 100_000 },
    { model: '<synthetic>', tokens: 165_990 },
  ])).toBe(17)
}, 20_000)
