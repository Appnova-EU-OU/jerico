import { describe, test, expect } from 'bun:test'

describe('pidIsOriginalProcess (win32)', () => {
  test('a live process started before the claimed time is the original', async () => {
    const { pidIsOriginalProcess } = await import('../commands/win-lifecycle')
    expect(pidIsOriginalProcess(process.pid, Date.now() + 60_000)).toBe(true)
  })
  test('a live process created long after the claimed start is a reused PID', async () => {
    const { pidIsOriginalProcess } = await import('../commands/win-lifecycle')
    expect(pidIsOriginalProcess(process.pid, Date.now() - 3 * 24 * 3600_000)).toBe(false)
  })
  test('unknown claims fall back to the old behaviour', async () => {
    const { pidIsOriginalProcess } = await import('../commands/win-lifecycle')
    expect(pidIsOriginalProcess(process.pid, null)).toBe(true)
  })
})

describe('winStopDaemon identity gate', () => {
  test('healthLooksLikeDaemon rejects a foreign listener and accepts a daemon-shaped /health', async () => {
    const { healthLooksLikeDaemon } = await import('../commands/win-lifecycle')
    const { spawn } = await import('node:child_process')
    // healthLooksLikeDaemon blocks on a synchronous curl, so the listener must live in another process.
    const serve = (payload: string) => new Promise<{ port: number; stop: () => void }>((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', `
        const http = require('node:http')
        const s = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(${JSON.stringify(payload)}) })
        s.listen(0, '127.0.0.1', () => console.log(s.address().port))
      `], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, BUN_BE_BUN: '1' } })
      child.on('error', reject)
      child.stdout!.once('data', (d) => resolve({ port: parseInt(String(d), 10), stop: () => child.kill() }))
    })
    const foreign = await serve('{"hello":"world"}')
    const daemon = await serve('{"healthReady":true,"version":"0.0.0","agentIds":[]}')
    try {
      expect(healthLooksLikeDaemon(foreign.port)).toBe(false)
      expect(healthLooksLikeDaemon(daemon.port)).toBe(true)
    } finally {
      foreign.stop(); daemon.stop()
    }
  })

  test('a live process created after the claimed start is a reused PID; one created before it is original', async () => {
    const { pidIsOriginalProcess } = await import('../commands/win-lifecycle')
    expect(pidIsOriginalProcess(process.pid, Date.now() + 1000, 5000, true)).toBe(true)
    expect(pidIsOriginalProcess(process.pid, Date.now() - 600_000, 5000, true)).toBe(false)
  })
})
