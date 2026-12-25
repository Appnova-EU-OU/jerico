import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { prepareHookTargetForSpawn } from '../hooks/install.js'
import { governedSpawnRefusal, rulesHookProviders, supportsProcessHooks } from '../hooks/platform-support.js'
import { buildCodexRulesArgs, processHookSpawnArgs } from '../hooks/rules-script.js'
import { getAgyHooksDir } from '../profile.js'
import { buildReadyCapabilities, recordHookInstallOutcome } from '../ws/client.js'
import { getHookInstallRefusal } from '../hooks/state.js'

const POSIX: NodeJS.Platform[] = ['darwin', 'linux']
const saved = { ...process.env }
let home = ''

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'jerico-hook-support-'))
  process.env.HOME = home
  process.env.USERPROFILE = home
  process.env.BRIDGE_PROFILE = 'test'
})
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
  Object.assign(process.env, saved)
  rmSync(home, { recursive: true, force: true })
})

test('only Codex and Agy lose process hooks, and only on Windows', () => {
  for (const agent of ['codex', 'agy']) {
    expect(supportsProcessHooks(agent, 'win32')).toBe(false)
    for (const platform of POSIX) expect(supportsProcessHooks(agent, platform)).toBe(true)
  }
  for (const agent of ['opencode', 'claude', 'qwen', 'sh']) {
    for (const platform of [...POSIX, 'win32' as const]) expect(supportsProcessHooks(agent, platform)).toBe(true)
  }
})

test('ready capabilities advertise what the platform can run', () => {
  const duty = { version: 1 as const, providers: {} }
  expect(buildReadyCapabilities(duty, { platform: 'win32', opencodeVersion: '1.15.2' }).rulesHooksV1?.providers).toEqual(['opencode'])
  for (const platform of POSIX) {
    expect(buildReadyCapabilities(duty, { platform, opencodeVersion: '1.15.2' }).rulesHooksV1?.providers).toEqual(['codex', 'agy', 'opencode'])
  }
  expect(rulesHookProviders('win32', '1.15.2')).toEqual(['opencode'])
})

test('Windows spawn args carry no Codex hook flags or Agy hooks directory', () => {
  expect(processHookSpawnArgs('codex', 'win32')).toEqual([])
  expect(processHookSpawnArgs('agy', 'win32')).toEqual([])
})

test('POSIX spawn args are unchanged', () => {
  for (const platform of POSIX) {
    expect(processHookSpawnArgs('codex', platform)).toEqual(buildCodexRulesArgs())
    expect(processHookSpawnArgs('agy', platform)).toEqual(['--add-dir', getAgyHooksDir()])
  }
})

test('OpenCode and Claude get no provider argv from this path on any platform', () => {
  for (const platform of [...POSIX, 'win32' as const]) {
    expect(processHookSpawnArgs('opencode', platform)).toEqual([])
    expect(processHookSpawnArgs('claude', platform)).toEqual([])
  }
})

test('Windows preparation writes no runner script or Agy config for Codex and Agy', async () => {
  expect(await prepareHookTargetForSpawn('codex', 'win32')).toBe('unsupported-platform')
  expect(await prepareHookTargetForSpawn('agy', 'win32')).toBe('unsupported-platform')
  expect(existsSync(path.join(home, '.jerico'))).toBe(false)
})

test('POSIX preparation still writes the runner and the Agy config', async () => {
  expect(await prepareHookTargetForSpawn('agy', 'linux')).toBe('installed')
  expect(existsSync(path.join(getAgyHooksDir(), '.agents', 'hooks.json'))).toBe(true)
  expect(readFileSync(path.join(getAgyHooksDir(), '..', 'hooks', 'jerico-rules-hook.sh'), 'utf8')).toContain('#!/bin/sh')
})

test('Claude preparation is not refused on Windows', async () => {
  expect(await prepareHookTargetForSpawn('claude', 'win32')).not.toBe('unsupported-platform')
})

test('an unsupported platform is not recorded as a hook install refusal', () => {
  recordHookInstallOutcome('unsupported-platform', 'codex')
  expect(getHookInstallRefusal('codex')).toBeUndefined()
})

test('orchestrator mode is refused with a reason for Codex and Agy on Windows', () => {
  for (const agent of ['codex', 'agy']) {
    const reason = governedSpawnRefusal(agent, 'orchestrator', 'win32')
    expect(reason).toContain(agent)
    expect(reason).toContain('Windows')
    expect(reason).toContain('worker panel')
  }
})

test('every other spawn stays allowed', () => {
  for (const role of ['developer', 'reviewer', 'planner', 'executor', 'shell', 'runner', undefined]) {
    for (const agent of ['codex', 'agy']) expect(governedSpawnRefusal(agent, role, 'win32')).toBeNull()
  }
  for (const agent of ['claude', 'opencode']) expect(governedSpawnRefusal(agent, 'orchestrator', 'win32', '1.15.2')).toBeNull()
  for (const platform of POSIX) {
    for (const agent of ['codex', 'agy', 'claude', 'opencode']) expect(governedSpawnRefusal(agent, 'orchestrator', platform, '1.15.2')).toBeNull()
  }
})

test('the spawn path refuses before preparing hooks, through the terminal error frame', () => {
  const client = readFileSync(path.join(import.meta.dir, '..', 'ws', 'client.ts'), 'utf8')
  const refusal = client.indexOf('governedSpawnRefusal(msg.agentKey, msg.role, process.platform, agent.version)')
  expect(refusal).toBeGreaterThan(-1)
  expect(refusal).toBeLessThan(client.indexOf('prepareHookTargetForSpawn(target)'))
  expect(client.slice(refusal, refusal + 400)).toContain("failPreHandle({ code: 'SPAWN_FAILED', message: governedRefusal })")
})
