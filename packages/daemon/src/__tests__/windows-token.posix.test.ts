import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectSidecar, writeSidecar, powerShellDpapiProvider as provider } from '@jerico/shared/windows-token'
import { loadConfig, mergeSettings, saveConfig } from '../config.js'
import { getConfigPath } from '../profile.js'
import { deleteAllTokens, deleteToken, getToken, hasToken, setToken } from '../token-store.js'

import { home, server, setPlatform, sidecar, legacy, write, read, fakeProtect, fakeUnprotect, registerTokenFixture } from './windows-token.fixture.js'

registerTokenFixture()

test.each(['darwin', 'linux'] as const)(
  '%s file store leaves settings bytes and Windows sidecar untouched',
  (target) => {
    setPlatform(target)
    process.env.JERICO_ISOLATED_HARNESS = '1'
    process.env.JERICO_HARNESS_FILE_TOKEN_STORE = '1'
    write(sidecar(), { sentinel: 'untouched' })
    expect(setToken('existing')).toBe('file')
    mergeSettings({ server, token: 'ignored' })
    expect(fs.readFileSync(getConfigPath(), 'utf8')).toBe(JSON.stringify({ token: 'existing', server }, null, 2))
    saveConfig({ server, token: 'ignored', name: 'unchanged' })
    expect(fs.readFileSync(getConfigPath(), 'utf8')).toBe(JSON.stringify({ server, name: 'unchanged', token: 'existing' }, null, 2))
    expect(getToken()).toEqual({ found: true, token: 'existing', source: 'file' })
    expect(deleteToken()).toEqual({ file: { status: 'removed' }, keychain: 'not_applicable' })
    expect(fs.readFileSync(sidecar(), 'utf8')).toBe('{"sentinel":"untouched"}')
  },
)
