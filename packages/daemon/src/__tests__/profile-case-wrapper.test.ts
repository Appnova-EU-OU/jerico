import { expect, test } from 'bun:test'
import { canRemoveSharedMcpWrapper } from '../profile.js'
import { install } from './profile-case-wrapper.fixture.js'

test('an identically spelled active profile alone does not keep the wrapper', () => {
  install('same')
  process.env['BRIDGE_PROFILE'] = 'same'
  expect(canRemoveSharedMcpWrapper()).toBe(true)
})
