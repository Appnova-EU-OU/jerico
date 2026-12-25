import { expect, test } from 'bun:test'
import { canRemoveSharedMcpWrapper } from '../profile.js'
import { install } from './profile-case-wrapper.fixture.js'

test('win32: the active profile spelled differently on disk is not a sibling', () => {
  install('ZZR1')
  process.env['BRIDGE_PROFILE'] = 'zzr1'
  expect(canRemoveSharedMcpWrapper()).toBe(true)
})

test('win32: a genuinely different profile still keeps the wrapper', () => {
  install('ZZR1', 'other')
  process.env['BRIDGE_PROFILE'] = 'zzr1'
  expect(canRemoveSharedMcpWrapper()).toBe(false)
})
