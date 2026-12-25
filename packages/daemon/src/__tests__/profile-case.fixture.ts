// PR #773 round 2 A7: on win32 the profile name is case-folded before it salts locks and ports.
import { afterEach, expect, test } from 'bun:test'
import { getHealthPort, getProfileSalt } from '../profile.js'

const original = process.env.BRIDGE_PROFILE
afterEach(() => { if (original === undefined) delete process.env.BRIDGE_PROFILE; else process.env.BRIDGE_PROFILE = original })

export function withProfile<T>(name: string | undefined, fn: () => T): T {
  if (name === undefined) delete process.env.BRIDGE_PROFILE; else process.env.BRIDGE_PROFILE = name
  return fn()
}
