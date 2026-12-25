import { expect, test } from 'bun:test'
import { win32 } from 'node:path'
import { containsWritePath, hasWindowsUnsafeComponent } from './write-jail.js'

test('Windows containment is case-insensitive, handles UNC share roots and sibling prefixes', () => {
  expect(containsWritePath('D:\\proj', 'D:\\proj-other\\a', win32.sep)).toBe(false)
  expect(containsWritePath('D:\\proj', 'D:\\proj\\a', win32.sep)).toBe(true)
  expect(containsWritePath('D:\\proj', 'D:\\proj', win32.sep)).toBe(true)
  expect(containsWritePath('D:\\Proj', 'd:\\PROJ\\a', win32.sep)).toBe(true)
  expect(containsWritePath('\\\\server\\share\\', '\\\\server\\share\\dir\\f', win32.sep)).toBe(true)
  expect(containsWritePath('\\\\server\\share\\', '\\\\server\\share2\\f', win32.sep)).toBe(false)
  expect(containsWritePath('\\\\server\\share', '\\\\server\\share\\dir\\f', win32.sep)).toBe(true)
})

test('POSIX containment is unchanged and stays case-sensitive', () => {
  expect(containsWritePath('/tmp/Proj', '/tmp/proj/a', '/')).toBe(false)
  expect(containsWritePath('/tmp/proj', '/tmp/proj/a', '/')).toBe(true)
  expect(containsWritePath('/tmp/proj', '/tmp/proj-other/a', '/')).toBe(false)
  expect(containsWritePath('/', '/tmp/x', '/')).toBe(false)
})

test('Windows-special path components are rejected', () => {
  for (const bad of ['CON', 'nul.txt', 'dir\\COM1', 'LPT9.log', 'file:stream', 'dir\\a:b', 'trailing.', 'trailing ', 'ok\\sub.']) {
    expect(hasWindowsUnsafeComponent(bad)).toBe(true)
  }
  for (const good of ['a.txt', 'console.log', 'com10', 'my dir\\file', 'x.y.z', '.hidden', 'auxiliary']) {
    expect(hasWindowsUnsafeComponent(good)).toBe(false)
  }
})
