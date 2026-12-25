import { afterEach, expect, test } from 'bun:test'
import { winPowerShell, winSystemTool } from '../commands/win-lifecycle.js'

const saved = { SystemRoot: process.env['SystemRoot'], SYSTEMROOT: process.env['SYSTEMROOT'], windir: process.env['windir'] }
afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v } })

test('system tools resolve to absolute SystemRoot System32 paths, never a bare PATH name', () => {
  delete process.env['SYSTEMROOT']; delete process.env['windir']
  process.env['SystemRoot'] = 'D:\\Win'
  expect(winSystemTool('taskkill.exe')).toBe('D:\\Win\\System32\\taskkill.exe')
  expect(winSystemTool('curl.exe')).toBe('D:\\Win\\System32\\curl.exe')
  expect(winSystemTool('NETSTAT.EXE')).toBe('D:\\Win\\System32\\NETSTAT.EXE')
  expect(winPowerShell()).toBe('D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
})

test('a relative or missing SystemRoot falls back to the default Windows directory', () => {
  delete process.env['SYSTEMROOT']; delete process.env['windir']
  process.env['SystemRoot'] = '.\\evil'
  expect(winSystemTool('taskkill.exe')).toBe('C:\\Windows\\System32\\taskkill.exe')
  delete process.env['SystemRoot']
  expect(winSystemTool('curl.exe')).toBe('C:\\Windows\\System32\\curl.exe')
})

// PR #773 round 2 A10: an empty SystemRoot must fall through to windir, not straight to the default.
test('an empty SystemRoot falls through to windir', () => {
  delete process.env['SYSTEMROOT']
  process.env['SystemRoot'] = ''
  process.env['windir'] = 'E:\\W'
  expect(winSystemTool('taskkill.exe')).toBe('E:\\W\\System32\\taskkill.exe')
})
