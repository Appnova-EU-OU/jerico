import { test, expect } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const copies = ['../profile-admission.ts', '../../../../apps/desktop/src/main/utils/profile-admission.ts', '../../../codegraph/src/profile-admission.ts']
const temp = () => mkdtempSync(path.join(tmpdir(), 'b2-fix1-'))
for (const copy of copies) {
  test(`${copy}: Windows skips scanning and rejects reserved aliases`, () => {
    const home = temp(); writeFileSync(path.join(home, '.bridge'), '')
    const module = path.resolve(import.meta.dir, copy)
    const code = `Object.defineProperty(process, 'platform', {value:'win32'}); const {checkProfileAdmission} = await import(${JSON.stringify(module)}); console.log(checkProfileAdmission('Normal', ${JSON.stringify(home)})); try {console.log(checkProfileAdmission('Dev', ${JSON.stringify(home)}))} catch(e) {console.log(e.message)}`
    const result = spawnSync(process.execPath, ['-e', code], {env: {PATH: process.env.PATH!, HOME: temp()}, encoding:'utf8'})
    expect(result.status).toBe(0); expect(result.stdout).toContain('Normal'); expect(result.stdout).toContain(copy.includes('codegraph') ? 'Dev' : 'profile.invalid')
  })
  if (process.platform !== 'win32') test(`${copy}: exact dev cannot claim a legacy Dev owner`, async () => {
    const home = temp(); mkdirSync(path.join(home, '.bridge/bin'), {recursive:true}); writeFileSync(path.join(home, '.bridge/bin/bridge-mcp-Dev'), 'owner')
    const {checkProfileAdmission} = await import(path.resolve(import.meta.dir, copy))
    expect(() => checkProfileAdmission('dev', home)).toThrow('profile.case_conflict')
    expect(checkProfileAdmission('Dev', home)).toBe('Dev')
    expect(() => checkProfileAdmission('dev', home)).toThrow('profile.case_conflict')
  })
}
if (process.platform !== 'win32') test('codegraph paths and scan follow HOME changed after import', () => {
  const homeA = temp(), homeB = temp()
  mkdirSync(path.join(homeB, '.bridge/bin'), {recursive:true}); writeFileSync(path.join(homeB, '.bridge/bin/bridge-mcp-CaseProbe'), 'owner')
  const module = path.resolve(import.meta.dir, '../../../codegraph/src/profile.ts')
  const code = `const m=await import(${JSON.stringify(module)}); process.env.HOME=${JSON.stringify(homeB)}; process.env.BRIDGE_PROFILE='caseprobe'; m.getCodegraphDir()`
  const result = spawnSync(process.execPath, ['-e', code], {env:{PATH:process.env.PATH!, HOME:homeA}, encoding:'utf8'})
  expect(result.status).toBe(1); expect(result.stderr).toContain('profile.case_conflict')
})
if (process.platform !== 'win32') test('standalone codegraph refuses before opening its transport or writing', () => {
  const home = temp(); mkdirSync(path.join(home, '.bridge/bin'), {recursive:true}); writeFileSync(path.join(home, '.bridge/bin/bridge-mcp-CaseProbe'), 'owner')
  const entry = path.resolve(import.meta.dir, '../../../codegraph/src/index.ts')
  const result = spawnSync(process.execPath, [entry, 'index', '--cwd', home], {env:{PATH:process.env.PATH!, HOME:home, BRIDGE_PROFILE:'caseprobe', CODEGRAPH_ADOPTION_DIR:path.join(home,'adoption')}, encoding:'utf8', timeout:5000})
  expect(result.status).toBe(1); expect(result.stderr).toContain('profile.case_conflict')
  expect(require('node:fs').existsSync(path.join(home, 'adoption'))).toBe(false)
})

if (process.platform !== 'win32') test('desktop scan follows HOME changed after import', () => {
  const homeA = temp(), homeB = temp()
  mkdirSync(path.join(homeB, '.bridge/bin'), {recursive:true}); writeFileSync(path.join(homeB, '.bridge/bin/bridge-mcp-CaseProbe'), 'owner')
  const module = path.resolve(import.meta.dir, '../../../../apps/desktop/src/main/utils/profile.ts')
  const code = `const m=await import(${JSON.stringify(module)}); process.env.HOME=${JSON.stringify(homeB)}; process.env.BRIDGE_PROFILE='caseprobe'; m.getLockPath()`
  const result = spawnSync(process.execPath, ['-e', code], {env:{PATH:process.env.PATH!, HOME:homeA}, encoding:'utf8'})
  expect(result.status).not.toBe(0); expect(result.stderr).toContain('profile.case_conflict')
})

for (const [label, file, call] of [
  ['pre-action', '../index.ts', ''],
  ['launchd entry', '../commands/start.ts', "m.setupLaunchd('unused')"],
  ['uninstall entry', '../commands/uninstall.ts', 'await m.runUninstall({force:true})'],
] as const) {
  test(`explicit ${label} guard runs before other work`, () => {
    const home = temp(), fixture = temp()
    const profile = path.resolve(import.meta.dir, '../profile.ts')
    const token = path.resolve(import.meta.dir, '../token-store.ts')
    const stop = path.resolve(import.meta.dir, '../commands/stop.ts')
    const preload = path.join(fixture, 'preload.ts')
    writeFileSync(preload, `
      import { mock } from 'bun:test'
      // This preload runs in a standalone Bun subprocess, not the test runner.
      // Restore at process exit; bun:test's afterAll hook is unavailable here.
      const afterAll = (restore) => process.once('exit', restore)
      const profile = {...require(${JSON.stringify(profile)})}
      const token = {...require(${JSON.stringify(token)})}
      const stop = {...require(${JSON.stringify(stop)})}
      const child = {...require('node:child_process')}
      afterAll(() => {
        mock.module(${JSON.stringify(profile)}, () => ({...profile, default: profile}))
        mock.module(${JSON.stringify(stop)}, () => ({...stop, default: stop}))
        mock.module(${JSON.stringify(token)}, () => ({...token, default: token}))
        mock.module('node:child_process', () => ({...child, default: child}))
      })
      mock.module(${JSON.stringify(profile)}, () => ({...profile, admitProfile: () => {console.error('ENTRY_GUARD_REACHED'); process.exit(73)}, getPlistName: () => {throw Error('unguarded launchd')}, getAllArtifactPaths: () => {throw Error('unguarded uninstall')}}))
      mock.module(${JSON.stringify(stop)}, () => ({...stop, runStop: () => process.exit(74)}))
      mock.module(${JSON.stringify(token)}, () => ({...token, deleteToken: () => ({file:{status:'missing'},keychain:'deleted'}), deleteAllTokens: () => ({status:'success',failedCount:0})}))
      mock.module('node:child_process', () => ({...child, execSync: () => Buffer.from(''), execFileSync: () => Buffer.from(''), spawn: () => {throw Error('blocked')}, spawnSync: () => {throw Error('blocked')}}))
      process.kill = () => {throw Error('blocked')}
    `)
    const entry = path.resolve(import.meta.dir, file)
    const args = label === 'pre-action'
      ? ['--preload', preload, entry, '--profile', 'CaseProbe', 'stop']
      : ['--preload', preload, '-e', `const m=await import(${JSON.stringify(entry)}); ${call}`]
    const result = spawnSync(process.execPath, args, {env:{PATH:process.env.PATH!, HOME:home, BRIDGE_PROFILE:'CaseProbe', BUN_RUNTIME_TRANSPILER_CACHE_PATH:'0', JERICO_FORBID_REAL_KEYCHAIN:'1'}, encoding:'utf8', timeout:5000})
    expect(result.status).toBe(73)
    expect(result.stderr).toContain('ENTRY_GUARD_REACHED')
    expect(require('node:fs').readdirSync(home)).toEqual([])
  })
}

for (const copy of copies) {
  if (process.platform !== 'win32') test(`${copy}: admission scans the caller-supplied home`, async () => {
    const supplied = temp(); mkdirSync(path.join(supplied, '.bridge/bin'), {recursive:true})
    writeFileSync(path.join(supplied, '.bridge/bin/bridge-mcp-CaseProbe'), 'owner')
    const {checkProfileAdmission} = await import(path.resolve(import.meta.dir, copy))
    expect(() => checkProfileAdmission('caseprobe', supplied)).toThrow('profile.case_conflict')
  })
  test(`${copy}: Windows allows mixed on-disk spellings`, () => {
    const home = temp(); mkdirSync(path.join(home, '.jerico/profiles/CaseProbe'), {recursive:true})
    mkdirSync(path.join(home, '.bridge'), {recursive:true}); writeFileSync(path.join(home, '.bridge/caseprobe.daemon.lock'), '')
    const module = path.resolve(import.meta.dir, copy)
    const code = `Object.defineProperty(process, 'platform', {value:'win32'}); const {checkProfileAdmission} = await import(${JSON.stringify(module)}); console.log(checkProfileAdmission('caseprobe', ${JSON.stringify(home)}))`
    const result = spawnSync(process.execPath, ['-e', code], {env:{PATH:process.env.PATH!, HOME:temp()}, encoding:'utf8'})
    expect(result.status).toBe(0); expect(result.stdout).toContain('caseprobe')
  })
}

if (process.platform !== 'win32') test('standalone codegraph stdio refuses before exposing transport or writing adoption data', () => {
  const home = temp(); mkdirSync(path.join(home, '.bridge/bin'), {recursive:true})
  writeFileSync(path.join(home, '.bridge/bin/bridge-mcp-CaseProbe'), 'owner')
  const adoption = path.join(home, 'adoption')
  const entry = path.resolve(import.meta.dir, '../../../codegraph/src/index.ts')
  const result = spawnSync(process.execPath, [entry], {env:{PATH:process.env.PATH!, HOME:home, BRIDGE_PROFILE:'caseprobe', CODEGRAPH_ADOPTION_DIR:adoption}, encoding:'utf8', timeout:5000, input:''})
  expect(result.status).toBe(1); expect(result.stderr).toContain('profile.case_conflict')
  expect(require('node:fs').existsSync(adoption)).toBe(false)
})

if (process.platform !== 'win32') test('launchd writer follows the HOME scanned after import', () => {
  const homeA = temp(), homeB = temp()
  mkdirSync(path.join(homeA, 'Library/LaunchAgents'), {recursive:true})
  const dollarHome = path.join(homeB, 'literal$home'); mkdirSync(dollarHome)
  const entry = path.resolve(import.meta.dir, '../commands/start.ts')
  const code = `const m=await import(${JSON.stringify(entry)}); process.env.HOME=${JSON.stringify(dollarHome)}; process.env.BRIDGE_PROFILE='CaseProbe'; if (!m.setupLaunchd('/fixture/entry')) process.exit(2)`
  const result = spawnSync(process.execPath, ['-e', code], {env:{PATH:process.env.PATH!, HOME:homeA}, encoding:'utf8', timeout:5000})
  expect(result.status).toBe(0)
  const plist = 'Library/LaunchAgents/com.jerico.bridge-agent.CaseProbe.plist'
  expect(require('node:fs').existsSync(path.join(dollarHome, plist))).toBe(true)
  expect(require('node:fs').readFileSync(path.join(dollarHome, plist), 'utf8')).toContain(`<key>HOME</key>\n    <string>${dollarHome}</string>`)
  expect(require('node:fs').existsSync(path.join(homeA, plist))).toBe(false)
})

if (process.platform !== 'win32') test('codegraph paths follow the admitted HOME after import', () => {
  const homeA = temp(), homeB = temp()
  const module = path.resolve(import.meta.dir, '../../../codegraph/src/profile.ts')
  const code = `const m=await import(${JSON.stringify(module)}); process.env.HOME=${JSON.stringify(homeB)}; process.env.BRIDGE_PROFILE='CaseProbe'; console.log(m.getCodegraphDir()); console.log(m.getCodegraphLockPath())`
  const result = spawnSync(process.execPath, ['-e', code], {env:{PATH:process.env.PATH!, HOME:homeA}, encoding:'utf8'})
  expect(result.status).toBe(0)
  expect(result.stdout).toContain(path.join(homeB, '.jerico/profiles/CaseProbe/codegraph'))
  expect(result.stdout).toContain(path.join(homeB, '.bridge/CaseProbe.codegraph.lock'))
})


test('codegraph Windows roots and reserved names retain platform-home behavior', () => {
  const home = temp(), platformHome = temp(), fixture = temp()
  const module = path.resolve(import.meta.dir, '../../../codegraph/src/profile.ts')
  const preload = path.join(fixture, 'preload.ts')
  // Standalone preload: restore at exit because bun:test hooks require the test runner.
  writeFileSync(preload, `import {mock} from 'bun:test'; const afterAll = (restore) => process.once('exit', restore); const os = {...require('node:os')}; await import('node:os'); afterAll(() => mock.module('node:os', () => ({...os, default: os}))); mock.module('node:os', () => ({...os, default: {...os, homedir: () => ${JSON.stringify(platformHome)}}, homedir: () => ${JSON.stringify(platformHome)}})); Object.defineProperty(process, 'platform', {value:'win32'})`)
  const code = `const m=await import(${JSON.stringify(module)}); console.log(m.getCodegraphDir()); console.log(m.getCodegraphLockPath())`
  const result = spawnSync(process.execPath, ['--preload', preload, '-e', code], {env:{PATH:process.env.PATH!, HOME:home, BRIDGE_PROFILE:'Dev'}, encoding:'utf8'})
  expect(result.status).toBe(0)
  expect(result.stdout).toContain(path.join(platformHome, '.jerico/profiles/Dev/codegraph'))
  expect(result.stdout).toContain(path.join(platformHome, '.bridge/Dev.codegraph.lock'))
})


if (process.platform !== 'win32') test('install-service reports the path written after HOME changes', () => {
  const homeA = temp(), homeB = path.join(temp(), 'literal$home'), fixture = temp()
  mkdirSync(homeB)
  const start = path.resolve(import.meta.dir, '../commands/start.ts')
  const entry = path.resolve(import.meta.dir, '../commands/install-service.ts')
  const preload = path.join(fixture, 'preload.ts')
  // Standalone preload: restore at exit because bun:test hooks require the test runner.
  writeFileSync(preload, `import {mock} from 'bun:test'; const afterAll = (restore) => process.once('exit', restore); const start = {...require(${JSON.stringify(start)})}; afterAll(() => mock.module(${JSON.stringify(start)}, () => ({...start, default: start}))); mock.module(${JSON.stringify(start)}, () => ({...start, startOrKickstartDaemon: () => ({ok:false, reason:'bootstrap_permission_denied'})}))`)
  const code = `const m=await import(${JSON.stringify(entry)}); process.env.HOME=${JSON.stringify(homeB)}; process.env.BRIDGE_PROFILE='CaseProbe'; const result=m.runInstallService(); console.log('RESULT', JSON.stringify(result))`
  const result = spawnSync(process.execPath, ['--preload', preload, '-e', code], {env:{PATH:process.env.PATH!, HOME:homeA}, encoding:'utf8', timeout:5000})
  const plist = path.join(homeB, 'Library/LaunchAgents/com.jerico.bridge-agent.CaseProbe.plist')
  expect(result.status).toBe(0)
  expect(require('node:fs').existsSync(plist)).toBe(true)
  expect(result.stdout).toContain(plist)
  expect(result.stdout).toContain(`gui/$(id -u) '${plist}'`)
  expect(result.stdout).toContain('permission_denied')
})
