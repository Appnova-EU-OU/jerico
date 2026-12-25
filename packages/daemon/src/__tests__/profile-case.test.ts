import { expect, test } from 'bun:test'
import { getCodegraphPort, getHealthPort, getProfileSalt } from '../profile.js'
import { codegraphPort } from '../codegraph/client.js'
import { withProfile } from './profile-case.fixture.js'

test('unnamed and dev profiles are unchanged', () => {
  expect(withProfile(undefined, getProfileSalt)).toBe('')
  expect(withProfile(undefined, getHealthPort)).toBe(3101)
  expect(withProfile('dev', getHealthPort)).toBe(3102)
  expect(withProfile('dev', getProfileSalt)).toBe(':profile:dev')
})

test('each profile has its own codegraph port, away from the health ports', () => {
  expect(withProfile(undefined, getCodegraphPort)).toBe(3201)
  expect(withProfile('dev', getCodegraphPort)).toBe(3202)
  const names = ['one', 'two', 'work', 'smoke', 'default']
  const ports = names.map(name => withProfile(name, getCodegraphPort))
  expect(new Set(ports).size).toBe(names.length)
  for (const port of ports) {
    expect(port).toBeGreaterThanOrEqual(3203)
    expect(port).toBeLessThanOrEqual(3299)
  }
  // Every reader in the daemon goes through codegraphPort(), which an explicit port overrides.
  const before = process.env.CODEGRAPH_PORT
  try {
    delete process.env.CODEGRAPH_PORT
    expect(withProfile('two', codegraphPort)).toBe(String(ports[1]))
    process.env.CODEGRAPH_PORT = '4711'
    expect(withProfile('two', codegraphPort)).toBe('4711')
  } finally {
    if (before === undefined) delete process.env.CODEGRAPH_PORT; else process.env.CODEGRAPH_PORT = before
  }
})

// PR #773 round 3: Dev/DEV share the `dev` directory on NTFS but would hash to another port.
