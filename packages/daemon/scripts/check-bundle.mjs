import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Exercise the shipped CJS module graph without invoking any daemon command. */
export function checkDaemonBundle(bundlePath, expectedVersion) {
  const home = mkdtempSync(path.join(tmpdir(), 'jerico-bundle-check-'))
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('BRIDGE_')))
    Object.assign(env, { HOME: home, CODEX_HOME: path.join(home, '.codex'), XDG_CONFIG_HOME: path.join(home, '.config') })
    // A scratch build outside the package still needs its native externals.
    env.NODE_PATH = fileURLToPath(new URL('../node_modules', import.meta.url))
    const result = spawnSync(process.execPath, [bundlePath, '--version'], {
      cwd: home, env, encoding: 'utf8', timeout: 15_000, maxBuffer: 64 * 1024,
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, `bundle module initialization failed (${result.signal ?? result.status}):\n${result.stderr}`)
    assert.equal(result.stdout.trim(), expectedVersion, 'bundle must report its baked-in version')
    console.log(`[build] bundle initialization verified → ${expectedVersion}`)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
