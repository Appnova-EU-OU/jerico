// PR #773 follow-up (review r4 F4): an on-disk `ZZR1` is the active `zzr1` on win32, not a sibling install.
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canRemoveSharedMcpWrapper } from '../profile.js'

const savedProfile = process.env['BRIDGE_PROFILE']
const savedHome = process.env['HOME']
let home: string | undefined
afterEach(() => {
  if (savedProfile === undefined) delete process.env['BRIDGE_PROFILE']; else process.env['BRIDGE_PROFILE'] = savedProfile
  if (savedHome === undefined) delete process.env['HOME']; else process.env['HOME'] = savedHome
  if (home) rmSync(home, { recursive: true, force: true })
  home = undefined
})

export function install(...names: string[]): void {
  home = mkdtempSync(join(tmpdir(), 'jerico-wrapper-case-'))
  process.env['HOME'] = home
  for (const name of names) {
    mkdirSync(join(home, '.jerico', 'profiles', name), { recursive: true })
    writeFileSync(join(home, '.jerico', 'profiles', name, 'settings.json'), '{}')
  }
}
