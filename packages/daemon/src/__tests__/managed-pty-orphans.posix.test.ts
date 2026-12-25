import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A unique cwd identifies only processes spawned by this invocation, even after
// the test runner exits. Never match or signal unrelated helpers by name.
test('managed PTY test leaves no processes in its run directory', () => {
  const directory = mkdtempSync(join(tmpdir(), 'jerico-pty-orphans-'))
  const markedPids = (): number[] => {
    const result = spawnSync('lsof', ['-t', '-a', '-d', 'cwd', directory], { encoding: 'utf8' })
    if (result.error || (result.status !== 0 && result.status !== 1)) {
      throw result.error ?? new Error(`lsof failed: ${result.stderr}`)
    }
    return result.stdout.trim().split(/\s+/).filter(Boolean).map(Number)
  }
  try {
    expect(markedPids()).toEqual([])
    const result = spawnSync('/bin/sh', ['-c', '"$1" test "$2"; exit $?', 'sh', process.execPath, join(import.meta.dir, 'managed-pty-env.test.ts')], {
      cwd: directory,
      env: { ...process.env, HOME: directory, BRIDGE_PROFILE: 'test' },
      stdio: 'ignore',
      timeout: 15_000,
    })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(markedPids()).toEqual([])
  } finally {
    // Clean up even when the regression is present; each PID is identified by
    // the private directory, never by its command name alone.
    for (const pid of markedPids()) {
      try { process.kill(pid, 'SIGKILL') } catch { /* already exited */ }
    }
    rmSync(directory, { recursive: true, force: true })
  }
}, 20_000)
