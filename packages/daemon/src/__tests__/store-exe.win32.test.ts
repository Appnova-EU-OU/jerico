import { test, expect } from 'bun:test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { refreshStoreExeCopy, storeExeDeps } from '../store-exe'

// Bun cannot load better-sqlite3; native locking is exercised by the Node fixture.
const windowsDeps = { ...storeExeDeps, allowMoveAside: true, lock: <T>(_target: string, action: () => T): T => action() }
const fixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'store-exe-win-'))
  const target = path.join(dir, 'bin', 'bridge-agent.exe'), source = path.join(dir, 'source.exe')
  mkdirSync(path.dirname(target)); writeFileSync(source, 'new')
  return { target, source }
}
const finish = async (child: ReturnType<typeof spawn>) => {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  const exit = new Promise(resolve => child.once('exit', resolve))
  child.stdin!.end('\n')
  const timer = setTimeout(() => child.kill(), 5000)
  try { await exit } finally { clearTimeout(timer) }
}

// Move-aside is on for win32: a running image is renamed aside, the new copy promoted, and the
// old image (which Windows will not delete while it runs) is swept once the process has exited.
test('replaces a running image by moving it aside and sweeps the old copy after exit', async () => {
  const { target, source } = fixture()
  expect(storeExeDeps.allowMoveAside).toBe(true)
  const productionDeps = { ...windowsDeps, allowMoveAside: storeExeDeps.allowMoveAside }
  copyFileSync(path.join(process.env.SystemRoot!, 'System32', 'PING.EXE'), target)
  const child = spawn(target, ['-n', '30', '127.0.0.1'], { stdio: 'ignore', windowsHide: true })
  await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
  try {
    expect(refreshStoreExeCopy(source, target, productionDeps)).toBe('copied')
    expect(readFileSync(target, 'utf8')).toBe('new')
    expect(readdirSync(path.dirname(target)).some(n => n.endsWith('.old'))).toBe(true)
    expect(readdirSync(path.dirname(target)).some(n => n.endsWith('.rollback'))).toBe(false)
  } finally {
    const exited = new Promise(resolve => child.once('exit', resolve)); child.kill(); await exited
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    expect(refreshStoreExeCopy(source, target, productionDeps)).toBe('current')
    if (readdirSync(path.dirname(target)).length === 1) break
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  expect(readdirSync(path.dirname(target))).toEqual(['bridge-agent.exe'])
  expect(refreshStoreExeCopy(source, target, productionDeps)).toBe('current')
  expect(readdirSync(path.dirname(target))).toEqual(['bridge-agent.exe'])
})

test('exclusive non-running target is never moved aside', async () => {
  const { target, source } = fixture(); writeFileSync(target, 'old')
  const script = "$f=[System.IO.File]::Open($env:JERICO_FIXTURE_TARGET,[System.IO.FileMode]::Open,[System.IO.FileAccess]::ReadWrite,[System.IO.FileShare]::None); Write-Output READY; [Console]::ReadLine() | Out-Null; $f.Dispose()"
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, JERICO_FIXTURE_TARGET: target } })
  let stderr = ''
  child.stderr!.on('data', chunk => { stderr += String(chunk) })
  try {
    await new Promise<void>((resolve, reject) => {
      let output = ''
      const timer = setTimeout(() => reject(new Error(`fixture readiness timeout: ${stderr}`)), 10000)
      child.stdout!.on('data', chunk => { output += String(chunk); if (output.includes('READY')) { clearTimeout(timer); resolve() } })
      child.once('error', err => { clearTimeout(timer); reject(new Error(`fixture error: ${err}; ${stderr}`)) })
      child.once('exit', () => { clearTimeout(timer); reject(new Error(`fixture exited before READY: ${stderr}`)) })
    })
    let code = 'none'
    try { refreshStoreExeCopy(source, target, windowsDeps) } catch (err) { code = String((err as NodeJS.ErrnoException).code) }
    console.error('PENDING-WINDOWS observed exclusive-target errno:', code)
    expect(code).not.toBe('none')
  } finally { await finish(child) }
  expect(readFileSync(target, 'utf8')).toBe('old')
})
