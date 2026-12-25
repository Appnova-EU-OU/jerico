// PR #773 round 2 A11 / round 3 3c: bridgeHome() (legacy config, auth-failed / endpoint-rejected flags, lock) follows
// HOME on win32 and os.homedir() elsewhere. HOME and USERPROFILE are DISTINCT directories here, so the pre-round-2
// code (which used os.homedir() == USERPROFILE on win32 for the flags and lock) cannot pass by coincidence.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-profile-HOME-'))
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-profile-USERPROFILE-'))
const saved = { HOME: process.env['HOME'], USERPROFILE: process.env['USERPROFILE'], BRIDGE_PROFILE: process.env['BRIDGE_PROFILE'] }
process.env['HOME'] = homeDir
process.env['USERPROFILE'] = profileDir
delete process.env['BRIDGE_PROFILE']

after(() => {
  for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
  fs.rmSync(homeDir, { recursive: true, force: true })
  fs.rmSync(profileDir, { recursive: true, force: true })
})

// PROFILE_MODULE lets a run be pointed at a scratch copy of an older profile.ts to prove the test is not vacuous.
const profileUrl = process.env['PROFILE_MODULE']
  ? pathToFileURL(path.resolve(process.env['PROFILE_MODULE'])).href
  : pathToFileURL(path.resolve(import.meta.dirname, '../src/main/utils/profile.ts')).href
const { getLegacyConfigPath, getAuthFailedFlagPath, getEndpointRejectedFlagPath, getLockPath } = await import(`${profileUrl}?test=${String(Date.now())}`)

test('on win32 none of these paths fall back to USERPROFILE', () => {
  for (const file of [getLegacyConfigPath(), getAuthFailedFlagPath(), getEndpointRejectedFlagPath(), getLockPath()]) {
    assert.ok(!file.toLowerCase().startsWith(profileDir.toLowerCase()), `${file} must not live under USERPROFILE`)
  }
})
