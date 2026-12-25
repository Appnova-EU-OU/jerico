// installer.nsh compiled by the real makensis and run as real installers, dialogs included. The macro
// is only ever pointed at temp directories, with a stub helper or PING.EXE copies standing in for the
// daemon. Requires electron-builder's cached NSIS; JERICO_MAKENSIS overrides the location.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const buildDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'build')
const MAKENSIS = process.env['JERICO_MAKENSIS']
  ?? path.join(process.env['LOCALAPPDATA'] ?? '', 'electron-builder', 'Cache', 'nsis', 'nsis-3.0.4.1', 'Bin', 'makensis.exe')
const STUB_HELPER = `param([string]$ExePath)
Write-Output 'helper reason line'
exit [int]$env:JERICO_STUB_EXIT
`

// Reports a MessageBox of the given process, then closes it: nothing else can answer one, and the
// installer has no /SD on purpose. Ends when the process does.
const DIALOG_CLOSER = `param([int]$TargetPid)
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class Dlg {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetDlgItemText(IntPtr h, int id, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static string CloseBox(uint target) {
    string found = null;
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid != target) return true;
      var cls = new StringBuilder(64); GetClassName(h, cls, 64);
      if (cls.ToString() != "#32770") return true;
      var text = new StringBuilder(2048);
      if (GetDlgItemText(h, 65535, text, 2048) == 0) return true;
      found = text.ToString();
      PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);
      return false;
    }, IntPtr.Zero);
    return found;
  }
}
'@
while (Get-Process -Id $TargetPid -ErrorAction SilentlyContinue) {
  $text = [Dlg]::CloseBox([uint32]$TargetPid)
  if ($text) { [Console]::Out.WriteLine($text); [Console]::Out.Flush() }
  Start-Sleep -Milliseconds 100
}
`

let scratch = ''
let closerScript = ''
const seed = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'PING.EXE')

function compile(name: string, helperDir: string, powershell?: string): string {
  const dir = path.join(scratch, name)
  mkdirSync(dir, { recursive: true })
  const script = path.join(dir, 'harness.nsi')
  writeFileSync(script, `Unicode true
RequestExecutionLevel user
Name "jerico harness"
OutFile "${path.join(dir, 'harness.exe')}"
SilentInstall silent
SilentUnInstall silent
InstallDir "$TEMP\\unused"
!define BUILD_RESOURCES_DIR "${helperDir}"
${powershell ? `!define JERICO_POWERSHELL_EXE "${powershell}"` : ''}
!include "${path.join(buildDir, 'installer.nsh')}"
Function .onInit
  !insertmacro customInit
FunctionEnd
Function un.onInit
  !insertmacro customUnInit
FunctionEnd
Section
  CreateDirectory "$INSTDIR"
  FileOpen $0 "$INSTDIR\\section-ran" w
  FileClose $0
  WriteUninstaller "$INSTDIR\\uninstall.exe"
SectionEnd
Section "Uninstall"
  FileOpen $0 "$INSTDIR\\uninstall-ran" w
  FileClose $0
SectionEnd
`)
  const result = spawnSync(MAKENSIS, ['/V2', '/INPUTCHARSET', 'UTF8', script], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, `makensis failed:\n${result.stdout}\n${result.stderr}`)
  return path.join(dir, 'harness.exe')
}

let installDirs = 0
function newInstall(withExe = true) {
  const dir = path.join(scratch, `install ${++installDirs}`)
  mkdirSync(path.join(dir, 'resources'), { recursive: true })
  const exe = path.join(dir, 'resources', 'bridge-agent.exe')
  if (withExe) copyFileSync(seed, exe)
  return { dir, exe }
}

async function runInstaller(file: string, args: string[], stubExit: number) {
  const child = spawn(file, args, {
    stdio: 'ignore',
    windowsHide: true,
    // NSIS takes /D= and _?= unquoted to the end of the line, spaces included.
    windowsVerbatimArguments: true,
    env: { ...process.env, JERICO_STUB_EXIT: String(stubExit) },
  })
  const closer = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', closerScript, '-TargetPid', String(child.pid)], {
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  })
  let dialog = ''
  closer.stdout!.setEncoding('utf8').on('data', (chunk: string) => { dialog += chunk })
  const startedAt = Date.now()
  const killer = setTimeout(() => child.kill(), 60_000)
  const code = await new Promise<number | null>((resolve) => child.once('exit', (exit) => resolve(exit)))
  const endedAt = Date.now()
  clearTimeout(killer)
  await new Promise((resolve) => closer.once('exit', resolve))
  return { code, dialog, startedAt, endedAt, elapsedMs: endedAt - startedAt }
}

const install = (file: string, dir: string, stubExit = 0) => runInstaller(file, ['/S', `/D=${dir}`], stubExit)
const sectionRan = (dir: string) => existsSync(path.join(dir, 'section-ran'))

async function holdImage(exe: string) {
  const child = spawn(exe, ['-n', '120', '127.0.0.1'], { stdio: 'ignore', windowsHide: true })
  const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  await new Promise((resolve) => setTimeout(resolve, 500))
  return { child, release: async () => { child.kill(); await gone } }
}

let stub = ''
let noPowershell = ''
let realHelper = ''

before(() => {
  assert.ok(existsSync(MAKENSIS), `makensis not found at ${MAKENSIS}`)
  scratch = mkdtempSync(path.join(tmpdir(), 'jerico-nsis-'))
  closerScript = path.join(scratch, 'close-dialog.ps1')
  writeFileSync(closerScript, DIALOG_CLOSER)
  const stubDir = path.join(scratch, 'stub-helper')
  mkdirSync(stubDir)
  writeFileSync(path.join(stubDir, 'stop-install-daemons.ps1'), STUB_HELPER)
  stub = compile('stub', stubDir)
  noPowershell = compile('no-powershell', stubDir, path.join(scratch, 'missing', 'powershell.exe'))
  realHelper = compile('real-helper', buildDir)
})
after(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }) })

test('helper exit 0: installs, no dialog', async () => {
  const { dir } = newInstall()
  const run = await install(stub, dir, 0)
  assert.equal(run.code, 0)
  assert.equal(run.dialog, '')
  assert.ok(sectionRan(dir))
})

for (const exit of [2, 3]) {
  test(`helper exit ${exit} is a refusal even with the image free: dialog with its reason, then abort`, async () => {
    const { dir } = newInstall()
    const run = await install(stub, dir, exit)
    assert.equal(run.code, 2)
    assert.match(run.dialog, /Jerico was not updated/)
    assert.match(run.dialog, /helper reason line/)
    assert.doesNotMatch(run.dialog, /nothing was changed/)
    assert.equal(sectionRan(dir), false)
  })
}

test('helper could not run (nsExec "error"), image free: the lock probe lets it continue', async () => {
  const { dir, exe } = newInstall()
  const before = readFileSync(exe)
  const mtime = statSync(exe).mtimeMs
  const run = await install(noPowershell, dir)
  assert.equal(run.code, 0)
  assert.equal(run.dialog, '')
  assert.ok(sectionRan(dir))
  assert.ok(before.equals(readFileSync(exe)), 'the probe must not change the image')
  assert.equal(statSync(exe).mtimeMs, mtime)
})

test('helper could not run (nsExec "error"), image running: aborts and says what to close', async () => {
  const { dir, exe } = newInstall()
  const held = await holdImage(exe)
  try {
    const run = await install(noPowershell, dir)
    assert.equal(run.code, 2)
    assert.match(run.dialog, /Jerico was not updated/)
    assert.match(run.dialog, /another program/)
    assert.match(run.dialog, /Task Manager/)
    assert.equal(sectionRan(dir), false)
    assert.equal(held.child.exitCode, null, 'the probe must not touch the process')
    assert.ok(run.elapsedMs >= 4500, `gave up after ${run.elapsedMs} ms, before the retries ran`)
    assert.ok(run.elapsedMs < 20_000, `took ${run.elapsedMs} ms: the retries are not bounded near 5 s`)
  } finally {
    await held.release()
  }
})

// 1: an execution policy blocked the script. 4: the helper found itself in Constrained Language.
for (const exit of [1, 4]) {
  test(`helper exit ${exit} gives no verdict, image free: continues`, async () => {
    const { dir } = newInstall()
    const run = await install(stub, dir, exit)
    assert.equal(run.code, 0)
    assert.equal(run.dialog, '')
    assert.ok(sectionRan(dir))
  })

  test(`helper exit ${exit} gives no verdict, image running: aborts`, async () => {
    const { dir, exe } = newInstall()
    const held = await holdImage(exe)
    try {
      const run = await install(stub, dir, exit)
      assert.equal(run.code, 2)
      assert.match(run.dialog, /Task Manager/)
      assert.equal(sectionRan(dir), false)
    } finally {
      await held.release()
    }
  })
}

test('a holder that lets go within the retry window does not abort the install', async () => {
  const { dir, exe } = newInstall()
  const held = await holdImage(exe)
  let releasedAt = 0
  const releasing = new Promise<void>((resolve) => {
    setTimeout(() => { void held.release().then(() => { releasedAt = Date.now(); resolve() }) }, 2000)
  })
  try {
    const run = await install(noPowershell, dir)
    assert.equal(run.code, 0, run.dialog)
    assert.equal(run.dialog, '')
    assert.ok(sectionRan(dir))
    await releasing
    assert.ok(run.endedAt >= releasedAt, 'the installer has to have outlasted the holder, or this proved nothing')
  } finally {
    await releasing
  }
})

test('first install: no exe, so neither the helper nor the probe runs', async () => {
  const { dir, exe } = newInstall(false)
  const run = await install(stub, dir, 3)
  assert.equal(run.code, 0)
  assert.equal(run.dialog, '')
  assert.ok(sectionRan(dir))
  assert.equal(existsSync(exe), false, 'the probe must not create the image')
})

test('the real helper, embedded and run by the macro, passes when nothing runs from the image', async () => {
  const { dir } = newInstall()
  const run = await install(realHelper, dir)
  assert.equal(run.code, 0)
  assert.ok(sectionRan(dir))
})

test('uninstaller: refusal says not removed, and the probe also guards a no-verdict uninstall', async () => {
  const installed = newInstall()
  assert.equal((await install(stub, installed.dir, 0)).code, 0)
  const uninstaller = path.join(installed.dir, 'uninstall.exe')
  const refused = await runInstaller(uninstaller, ['/S', `_?=${installed.dir}`], 3)
  assert.equal(refused.code, 2)
  assert.match(refused.dialog, /Jerico was not removed/)
  assert.equal(existsSync(path.join(installed.dir, 'uninstall-ran')), false)

  const noVerdict = await runInstaller(uninstaller, ['/S', `_?=${installed.dir}`], 1)
  assert.equal(noVerdict.code, 0)
  assert.equal(noVerdict.dialog, '')
  assert.ok(existsSync(path.join(installed.dir, 'uninstall-ran')))
})
