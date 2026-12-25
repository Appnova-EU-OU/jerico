import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const routePath = path.join(here, '../src/renderer/src/routes/Migrate.svelte')

test('migration rejection and partial failure restore retry state without exposing rejected text', async () => {
  const source = fs.readFileSync(routePath, 'utf8')
  const script = source.match(/<script lang="ts">([\s\S]*?)<\/script>/)?.[1]
  assert.ok(script, 'Migrate instance script exists')
  let onMountCallback: (() => Promise<void>) | undefined
  let attempts = 0
  const steps: string[] = []
  const context: Record<string, unknown> = {
    window: {
      bridge: {
        detectLegacyConfig: async () => ({ found: true, configPath: '/fixture/settings.json', server: 'wss://fixture.invalid' }),
        migrateLegacyConfig: async () => {
          attempts++
          if (attempts === 1) throw new Error('secret-rejection-marker')
          if (attempts === 2) return { ok: false, error: 'retryable settings error' }
          return { ok: true }
        },
      },
    },
    onMount: (callback: () => Promise<void>) => { onMountCallback = callback },
    currentStep: { set: (step: string) => steps.push(step) },
    WizardStep: { Auth: 'auth', ServiceConsent: 'service-consent' },
    setTimeout: (callback: () => void) => { callback(); return 0 },
    Promise,
  }
  context.globalThis = context
  const executable = script
    .replace(/^\s*import[^\n]+\n/gm, '')
    + `\n;globalThis.__migrate = { confirmMigration, useNewToken, state: () => ({ status, error, configPath, server }) }\n`
  const js = ts.transpileModule(executable, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText
  vm.runInNewContext(js, context, { filename: routePath })
  assert.ok(onMountCallback)
  await onMountCallback()
  const route = context.__migrate as {
    confirmMigration: () => Promise<void>
    useNewToken: () => void
    state: () => Record<string, unknown>
  }

  await route.confirmMigration()
  assert.equal(route.state().status, 'found')
  assert.equal(route.state().error, 'Could not carry the token over. Retry or sign in with a new token.')
  assert.doesNotMatch(JSON.stringify(route.state()), /secret-rejection-marker/)
  await route.confirmMigration()
  assert.equal(route.state().status, 'found')
  assert.equal(route.state().error, 'retryable settings error')
  await route.confirmMigration()
  assert.equal(route.state().status, 'done')
  assert.deepEqual(steps, ['service-consent'])
  assert.equal(attempts, 3)
  route.useNewToken()
  assert.deepEqual(steps, ['service-consent', 'auth'])
})

test('retry refreshes the entire disclosure or falls back to sign-in', async () => {
  for (const refresh of ['changed', 'throws', 'missing']) {
    const source = fs.readFileSync(routePath, 'utf8')
    const script = source.match(/<script lang="ts">([\s\S]*?)<\/script>/)![1]
    let mount!: () => Promise<void>
    let detections = 0
    const steps: string[] = []
    const context: Record<string, unknown> = {
      window: { bridge: {
        detectLegacyConfig: async () => {
          if (++detections === 1) return { found: true, configPath: '/old', server: 'wss://old', approvalId: 'old', authServerUrl: 'https://old', warning: 'old' }
          if (refresh === 'throws') throw new Error('refresh failed')
          if (refresh === 'missing') return { found: false }
          return { found: true, configPath: '/new', server: 'wss://new', approvalId: 'new', authServerUrl: 'https://new', warning: 'new' }
        },
        migrateLegacyConfig: async () => ({ ok: false, error: 'retry' }),
      } },
      onMount: (callback: () => Promise<void>) => { mount = callback },
      currentStep: { set: (step: string) => steps.push(step) },
      WizardStep: { Auth: 'auth', ServiceConsent: 'service-consent' }, Promise,
    }
    context.globalThis = context
    const js = ts.transpileModule(script.replace(/^\s*import[^\n]+\n/gm, '') + '\n;globalThis.route = { confirmMigration, state: () => ({ status, error, configPath, server, approvalId, authServerUrl, warning }) }', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText
    vm.runInNewContext(js, context)
    await mount()
    const route = context.route as { confirmMigration: () => Promise<void>; state: () => Record<string, unknown> }
    await route.confirmMigration()
    const state = route.state()
    if (refresh === 'changed') {
      for (const [key, value] of Object.entries({ configPath: '/new', server: 'wss://new', approvalId: 'new', authServerUrl: 'https://new', warning: 'new' })) assert.equal(state[key], value, key)
      assert.equal(state.status, 'found')
    } else {
      for (const key of ['configPath', 'server', 'approvalId', 'authServerUrl', 'warning']) assert.equal(state[key], '', key)
      assert.notEqual(state.status, 'migrating')
      assert.deepEqual(steps, ['auth'])
    }
  }
})
