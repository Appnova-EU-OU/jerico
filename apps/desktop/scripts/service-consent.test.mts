import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const routePath = path.join(here, '../src/renderer/src/routes/ServiceConsent.svelte')

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

function loadRoute(bridge: Record<string, (...args: never[]) => unknown>) {
  const source = fs.readFileSync(routePath, 'utf8')
  const instanceScript = source.match(/<script lang="ts">([\s\S]*?)<\/script>/)?.[1]
  assert.ok(instanceScript, 'ServiceConsent instance script exists')

  let onMountCallback: (() => void | (() => void)) | undefined
  let cleanup: (() => void) | undefined
  const advancedSteps: unknown[] = []
  class TestHTMLElement { focus(): void {} }
  const body = {}
  const context: Record<string, unknown> = {
    console,
    Promise,
    HTMLElement: TestHTMLElement,
    document: { activeElement: new TestHTMLElement(), body },
    queueMicrotask,
    window: { bridge },
    onMount: (callback: () => void | (() => void)) => { onMountCallback = callback },
    tick: async () => {},
    currentStep: { set: (step: unknown) => advancedSteps.push(step) },
    WizardStep: { Permissions: 'permissions' },
  }
  context.globalThis = context

  const executable = instanceScript
    .replace(/^\s*import[^\n]+\n/gm, '')
    .replace(/^\s*\$: busy[^\n]+\n/gm, '')
    + `\n;globalThis.__serviceConsent = {
      runAction,
      state: () => ({ status, operationError, errorDetail, configurationError, statusError, understood, lifecycleReady, endpointsLoading, consentLoading }),
      setUnderstood: (value) => { understood = value },
    }\n`
  const js = ts.transpileModule(executable, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText
  vm.runInNewContext(js, context, { filename: routePath })

  return {
    async mount() {
      assert.ok(onMountCallback, 'onMount callback registered')
      cleanup = onMountCallback() as (() => void) | undefined
      await flush()
    },
    unmount() { cleanup?.() },
    handlers: context.__serviceConsent as {
      runAction: (action: 'install' | 'run') => Promise<void>
      state: () => Record<string, unknown>
      setUnderstood: (value: boolean) => void
    },
    advancedSteps,
  }
}

function readyBridge(overrides: Record<string, (...args: never[]) => unknown> = {}) {
  return {
    getConsentStatus: async () => ({ consented: false }),
    getServerEndpoints: async () => ({ ok: true, wsUrl: 'ws://127.0.0.1/ws/daemon' }),
    recordConsent: async () => ({ ok: true }),
    installDaemon: async () => ({ ok: true }),
    runNow: async () => ({ ok: true }),
    ...overrides,
  }
}

test('record failure blocks lifecycle and reports a retryable consent error', async () => {
  let lifecycleCalls = 0
  const route = loadRoute(readyBridge({
    recordConsent: async () => ({ ok: false }),
    installDaemon: async () => { lifecycleCalls++; return { ok: true } },
  }))
  await route.mount()
  route.handlers.setUnderstood(true)
  await route.handlers.runAction('install')

  assert.equal(lifecycleCalls, 0)
  assert.deepEqual(route.advancedSteps, [])
  assert.equal(route.handlers.state().status, 'error')
  assert.match(String(route.handlers.state().operationError), /consent/i)
})

test('readiness gates actions until both endpoint and saved-consent reads settle', async () => {
  const consent = deferred<{ consented: boolean }>()
  let records = 0
  const route = loadRoute(readyBridge({
    getConsentStatus: () => consent.promise,
    recordConsent: async () => { records++; return { ok: true } },
  }))
  const mount = route.mount()
  route.handlers.setUnderstood(true)
  await route.handlers.runAction('run')
  assert.equal(records, 0)
  consent.resolve({ consented: false })
  await mount
  await route.handlers.runAction('run')
  assert.equal(records, 1)
  assert.deepEqual(route.advancedSteps, ['permissions'])
})

test('simultaneous install and run clicks admit one consent and one lifecycle action', async () => {
  const consent = deferred<{ ok: boolean }>()
  let records = 0
  let installs = 0
  let runs = 0
  const route = loadRoute(readyBridge({
    recordConsent: () => { records++; return consent.promise },
    installDaemon: async () => { installs++; return { ok: true } },
    runNow: async () => { runs++; return { ok: true } },
  }))
  await route.mount()
  route.handlers.setUnderstood(true)
  const install = route.handlers.runAction('install')
  await route.handlers.runAction('run')
  assert.equal(records, 1)
  assert.equal(installs, 0)
  assert.equal(runs, 0)
  consent.resolve({ ok: true })
  await install
  assert.equal(installs, 1)
  assert.equal(runs, 0)
  assert.deepEqual(route.advancedSteps, ['permissions'])
})

test('rejected lifecycle result is redacted and retry succeeds once', async () => {
  let calls = 0
  const route = loadRoute(readyBridge({
    runNow: async () => {
      calls++
      if (calls === 1) throw Object.assign(new Error('secret-marker'), { code: 'EIO' })
      return { ok: true }
    },
  }))
  await route.mount()
  route.handlers.setUnderstood(true)
  await route.handlers.runAction('run')
  assert.equal(route.handlers.state().status, 'error')
  assert.equal(route.handlers.state().errorDetail, 'EIO')
  assert.doesNotMatch(String(route.handlers.state().operationError) + String(route.handlers.state().errorDetail), /secret-marker/)
  await route.handlers.runAction('run')
  assert.equal(calls, 2)
  assert.deepEqual(route.advancedSteps, ['permissions'])
})

test('unmount during consent persistence prevents stale lifecycle navigation', async () => {
  const consent = deferred<{ ok: boolean }>()
  let lifecycleCalls = 0
  const route = loadRoute(readyBridge({
    recordConsent: () => consent.promise,
    installDaemon: async () => { lifecycleCalls++; return { ok: true } },
  }))
  await route.mount()
  route.handlers.setUnderstood(true)
  const action = route.handlers.runAction('install')
  route.unmount()
  consent.resolve({ ok: true })
  await action
  assert.equal(lifecycleCalls, 0)
  assert.deepEqual(route.advancedSteps, [])
})

test('consent details disclose provider credential sources and network behavior', () => {
  const source = fs.readFileSync(routePath, 'utf8').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  for (const provider of ['Claude Code', 'Codex', 'Copilot', 'Kimi', 'Antigravity']) {
    assert.ok(source.includes(provider), `disclosure names ${provider}`)
  }
  for (const detail of [
    'GH_TOKEN', 'local agy process', 'undocumented', 'requests go to the relevant provider',
    'browser cookies', 'write, refresh or rotate', "Claude's Keychain", 'agy -p /usage', 'agy usage --json', 'pressing Refresh',
    '--dangerously-bypass-approvals-and-sandbox', 'host access', 'OPENCODE_CONFIG_CONTENT',
    'Aider and Ollama get no additional unattended-mode flag', 'KIMI_CODE_API_KEY',
  ]) assert.ok(source.includes(detail), `disclosure includes ${detail}`)
})
