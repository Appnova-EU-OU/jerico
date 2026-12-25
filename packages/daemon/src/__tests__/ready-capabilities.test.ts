import { expect, test } from 'bun:test'
import { buildReadyCapabilities, isDutyInputSelected } from '../ws/client.js'

test('ready advertises the frozen rules-delivery and native hooks capabilities', () => {
  const capabilities = buildReadyCapabilities({ version: 1, providers: {} }, { platform: 'darwin', opencodeVersion: '1.15.2' })

  expect(capabilities.rulesDeliveryV1).toBe(true)
  expect(capabilities.rulesHooksV1?.providers).toEqual(['codex', 'agy', 'opencode'])
})


test('platform and input options remain independent', () => {
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    for (const protectedInput of [false, true]) for (const hookRewake of [false, true]) {
      const capabilities = buildReadyCapabilities({ version: 1, providers: {} }, { platform, protectedInput, hookRewake, opencodeVersion: '1.15.2' })
      expect(capabilities.dutyInboxProtectedInputV1 === true).toBe(platform !== 'win32' && protectedInput)
      expect(capabilities.dutyInboxHookRewakeV1 === true).toBe(platform === 'darwin' && hookRewake)
      expect(capabilities.dutyPrLiveStageV1 === true).toBe(platform !== 'win32')
      expect(capabilities.dutyPrSmokeRunnerV1 === true).toBe(platform !== 'win32')
      expect(capabilities.dutyPrPublisherV1 === true).toBe(platform !== 'win32')
      expect(capabilities.dutyPrInspectionFenceV1 === true).toBe(platform !== 'win32')
      expect(capabilities.dutyPrPathManifestV1 === true).toBe(platform !== 'win32')
      expect(capabilities.rulesHooksV1?.providers).toEqual(platform === 'win32' ? ['opencode'] : ['codex', 'agy', 'opencode'])
    }
  }
})

test('Windows never selects the protected input router', () => {
  expect(isDutyInputSelected({ dutyProtectedInput: 'protected_input_v1' }, 'win32')).toBe(false)
  expect(isDutyInputSelected({ dutyProtectedInput: 'protected_input_v1' }, 'darwin')).toBe(true)
})

test('smoke execution is advertised only when available on a supported platform', () => {
  const duty = { version: 1 as const, providers: {} }
  expect(buildReadyCapabilities(duty, { platform: 'darwin' }).dutyPrSmokeExecutionV1).toBeUndefined()
  expect(buildReadyCapabilities(duty, { platform: 'darwin', smokeExecution: true }).dutyPrSmokeExecutionV1).toBe(true)
  expect(buildReadyCapabilities(duty, { platform: 'win32', smokeExecution: true }).dutyPrSmokeExecutionV1).toBeUndefined()
})

test('advertises file discovery and the wired text-search engine', () => {
  const capabilities = buildReadyCapabilities({ version: 1, providers: {} })
  expect(capabilities.codeFileListV1).toBe(true)
  expect(capabilities.codeTextSearchV1).toBe(true)
})
