import { expect, test } from 'bun:test'
import { win32 } from 'node:path'
import { inboundToNative, outboundToWire } from '../ws/win-paths.js'
import { launchPathComponents } from '../usage/launch-scope.js'
import { containsWritePath } from '../ws/write-jail.js'
import { buildReadyCapabilities, codegraphToolArgs } from '../ws/client.js'

test('quota probes map project paths', () => {
  for (const type of ['duty_quota_probe', 'night_launch_quota_probe']) {
    const msg = { type, projectPath: '/c/work/repo' }
    inboundToNative(msg)
    expect(msg.projectPath).toBe('C:\\work\\repo')
  }
})
test('Windows relative paths traverse every ancestor', () => {
  expect(launchPathComponents(win32.relative('C:\\repo', 'C:\\repo\\one\\two'), win32.sep)).toEqual(['one', 'two'])
  expect(launchPathComponents('one\\name/two', '/')).toEqual(['one\\name', 'two'])
})
test('Windows omits unsupported scheduled worktree capability', () => {
  const duty = { version: 1 as const, providers: {} }
  expect(buildReadyCapabilities(duty, { platform: 'win32' }).scheduledWorktreeCwdV1).toBeUndefined()
  expect(buildReadyCapabilities(duty, { platform: 'darwin' }).scheduledWorktreeCwdV1).toBe(true)
})
test('codegraph uses mapped cwd and maps file without rewriting query', () => {
  expect(codegraphToolArgs('C:\\repo', { cwd: '/c/override', file: '/c/repo/a.ts', query: '/c/literal' }, true)).toEqual({ cwd: 'C:\\repo', file: 'C:\\repo\\a.ts', query: '/c/literal' })
})
test('media preview maps both echoed and resolved paths', () => {
  const result = JSON.parse(outboundToWire(JSON.stringify({ type: 'media_preview_result', path: 'C:\\repo\\a.png', resolvedPath: 'C:\\repo\\a.png' })))
  expect(result.path).toBe('/c/repo/a.png')
  expect(result.resolvedPath).toBe('/c/repo/a.png')
})
test('drive root contains descendants but not sibling paths', () => {
  expect(containsWritePath('/', '/tmp/x', '/')).toBe(false)
  expect(containsWritePath('C:\\', 'C:\\repo\\a', win32.sep)).toBe(true)
  expect(containsWritePath('C:\\repo', 'C:\\repo-other\\a', win32.sep)).toBe(false)
  expect(containsWritePath('C:\\foo', 'C:\\foobar', win32.sep)).toBe(false)
})
