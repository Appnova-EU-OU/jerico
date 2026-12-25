import { expect, test } from 'bun:test'
import { getHealthPort, getProfileSalt } from '../profile.js'
import { withProfile } from './profile-case.fixture.js'

test('ZZR1 and zzr1 agree on salt and port on win32', () => {
  expect(withProfile('ZZR1', getProfileSalt)).toBe(withProfile('zzr1', getProfileSalt))
  expect(withProfile('ZZR1', getHealthPort)).toBe(withProfile('zzr1', getHealthPort))
})

test('Dev and DEV are rejected on win32; dev and unnamed keep 3102/3101', () => {
  const realExit = process.exit, realError = console.error
  const messages: string[] = []
  try {
    process.exit = ((code?: number) => { throw new Error(`exit:${code}`) }) as typeof process.exit
    console.error = (...args: unknown[]) => { messages.push(args.join(' ')) }
    for (const name of ['Dev', 'DEV', 'dEv']) {
      expect(() => withProfile(name, getHealthPort)).toThrow('exit:1')
    }
  } finally { process.exit = realExit; console.error = realError }
  expect(messages.length).toBe(3)
  expect(messages[0]).toContain('only by case')
  expect(withProfile('dev', getHealthPort)).toBe(3102)
  expect(withProfile(undefined, getHealthPort)).toBe(3101)
})
