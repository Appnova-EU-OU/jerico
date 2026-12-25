// Shared cold boundary for runner child fixtures. Imported ONLY by a fixture
// that runs as a child of runner-isolation.test.mts. Real module references are
// captured here at this module's own evaluation, which happens before the
// importing fixture's mock.module calls, so the probes never compare against a
// mocked binding.
//
// Measured scope (exact): node:child_process and bare child_process (exec,
// execFile, execFileSync, execSync, fork, spawn, spawnSync), node:net and bare
// net (connect, createConnection), node:http/https (request, get), node:tls
// (connect), node:dgram (createSocket), Bun.spawn, Bun.spawnSync, Bun.connect,
// Bun.serve, globalThis.fetch and globalThis.WebSocket. Each is probed through
// its named, bare-specifier and default binding.
import { expect, mock } from 'bun:test'

type AnyFn = (...args: unknown[]) => unknown
type Ns = Record<string, unknown>

const realChildProcess = (await import('node:child_process')) as unknown as Ns
const realNet = (await import('node:net')) as unknown as Ns
const realHttp = (await import('node:http')) as unknown as Ns
const realHttps = (await import('node:https')) as unknown as Ns
const realTls = (await import('node:tls')) as unknown as Ns
const realDgram = (await import('node:dgram')) as unknown as Ns
const realOs = (await import('node:os')) as unknown as Ns

export const CP_NAMES = ['exec', 'execFile', 'execFileSync', 'execSync', 'fork', 'spawn', 'spawnSync'] as const
const NET_SPECS: { name: string; real: Ns; names: readonly string[] }[] = [
  { name: 'net', real: realNet, names: ['connect', 'createConnection'] },
  { name: 'http', real: realHttp, names: ['request', 'get'] },
  { name: 'https', real: realHttps, names: ['request', 'get'] },
  { name: 'tls', real: realTls, names: ['connect'] },
  { name: 'dgram', real: realDgram, names: ['createSocket'] },
]

function replaceNames(real: Ns, names: readonly string[], pick: (name: string) => AnyFn): Ns {
  const mapped: Ns = {}
  for (const name of names) mapped[name] = pick(name)
  const realDefault = (real['default'] ?? {}) as Ns
  return { ...real, ...mapped, default: { ...realDefault, ...mapped } }
}

export interface ColdBoundary {
  state: {
    probing: boolean
    deniedSubprocessProbes: number
    deniedNetworkProbes: number
    unexpectedSubprocessCalls: unknown[][]
    unexpectedNetworkCalls: unknown[][]
  }
  denySubprocess: AnyFn
  denyNetwork: AnyFn
  // Bound (post-mock) child_process namespace, named and bare forms.
  boundChildProcess: Ns
  bareChildProcess: Ns
  // Runs every measured denial inside probe mode and checks each count.
  runProbes: () => { deniedSubprocessProbes: number; deniedNetworkProbes: number }
  expectedSubprocessProbes: number
  expectedNetworkProbes: number
}

// Installs the denials. `execFileSync` may be replaced by an inert in-memory
// callback (token fixture); that name is then excluded from the denial probes
// and is exercised positively by its owner instead. `homedir` pins the OS home
// for node:os, bare os and default bindings; each is verified before return.
export async function installColdBoundary(options: { execFileSync?: AnyFn; homedir?: string } = {}): Promise<ColdBoundary> {
  const state: ColdBoundary['state'] = {
    probing: false,
    deniedSubprocessProbes: 0,
    deniedNetworkProbes: 0,
    unexpectedSubprocessCalls: [],
    unexpectedNetworkCalls: [],
  }
  const denySubprocess: AnyFn = (...args) => {
    if (state.probing) state.deniedSubprocessProbes++
    else state.unexpectedSubprocessCalls.push(args)
    throw new Error('DENIED subprocess')
  }
  const denyNetwork: AnyFn = (...args) => {
    if (state.probing) state.deniedNetworkProbes++
    else state.unexpectedNetworkCalls.push(args)
    throw new Error('DENIED network')
  }
  // Constructible form of the same counted denial: `new WebSocket()` runs the
  // constructor, which throws through denyNetwork and is counted identically.
  class DeniedWebSocket {
    constructor(...args: unknown[]) {
      denyNetwork(...args)
    }
  }
  const overriddenExecFileSync = options.execFileSync
  const cpReplacement = replaceNames(realChildProcess, CP_NAMES, name =>
    name === 'execFileSync' && overriddenExecFileSync ? overriddenExecFileSync : denySubprocess)
  mock.module('node:child_process', () => cpReplacement)
  mock.module('child_process', () => cpReplacement)
  for (const spec of NET_SPECS) {
    const replacement = replaceNames(spec.real, spec.names, () => denyNetwork)
    mock.module(`node:${spec.name}`, () => replacement)
    mock.module(spec.name, () => replacement)
  }
  // Home directory: the same owned path through node:os, bare os and default.
  if (options.homedir !== undefined) {
    const home = options.homedir
    const homedirFn = () => home
    const osReplacement = { ...realOs, homedir: homedirFn, default: { ...((realOs['default'] ?? {}) as Ns), homedir: homedirFn } }
    mock.module('node:os', () => osReplacement)
    mock.module('os', () => osReplacement)
  }

  const bunGlobal = Bun as unknown as Ns
  for (const name of ['spawn', 'spawnSync'] as const) bunGlobal[name] = denySubprocess
  for (const name of ['connect', 'serve'] as const) bunGlobal[name] = denyNetwork
  globalThis.fetch = denyNetwork as unknown as typeof fetch
  globalThis.WebSocket = DeniedWebSocket as unknown as typeof WebSocket

  // Bound probes: resolved through the import system AFTER the mocks above.
  const boundChildProcess = (await import('node:child_process')) as unknown as Ns
  const bareChildProcess = (await import('child_process')) as unknown as Ns
  type Probe = { label: string; kind: 'sub' | 'net'; fn: () => unknown }
  const probes: Probe[] = []
  const expectedFor = (name: string) => (name === 'execFileSync' && overriddenExecFileSync) ? overriddenExecFileSync : denySubprocess
  for (const [form, ns] of [['named', boundChildProcess], ['bare', bareChildProcess]] as const) {
    const defaultObj = ns['default'] as Ns
    for (const name of CP_NAMES) {
      const expected = expectedFor(name)
      expect(ns[name], `child_process ${form} ${name}`).toBe(expected)
      expect(defaultObj[name], `child_process ${form} default ${name}`).toBe(expected)
      if (expected !== denySubprocess) continue
      probes.push({ label: `child_process ${form} ${name}`, kind: 'sub', fn: () => (ns[name] as AnyFn)('probe') })
      probes.push({ label: `child_process ${form} default ${name}`, kind: 'sub', fn: () => (defaultObj[name] as AnyFn)('probe') })
    }
  }
  for (const spec of NET_SPECS) {
    for (const form of ['node:', '']) {
      const ns = (await import(`${form}${spec.name}`)) as unknown as Ns
      const defaultObj = ns['default'] as Ns
      for (const name of spec.names) {
        expect(ns[name], `${spec.name} ${form || 'bare'} ${name}`).toBe(denyNetwork)
        expect(defaultObj[name], `${spec.name} ${form || 'bare'} default ${name}`).toBe(denyNetwork)
        probes.push({ label: `${spec.name} ${form || 'bare'} ${name}`, kind: 'net', fn: () => (ns[name] as AnyFn)('probe') })
        probes.push({ label: `${spec.name} ${form || 'bare'} default ${name}`, kind: 'net', fn: () => (defaultObj[name] as AnyFn)('probe') })
      }
    }
  }
  for (const name of ['spawn', 'spawnSync'] as const) {
    expect(bunGlobal[name]).toBe(denySubprocess)
    probes.push({ label: `Bun.${name}`, kind: 'sub', fn: () => (bunGlobal[name] as AnyFn)('probe') })
  }
  for (const name of ['connect', 'serve'] as const) {
    expect(bunGlobal[name]).toBe(denyNetwork)
    probes.push({ label: `Bun.${name}`, kind: 'net', fn: () => (bunGlobal[name] as AnyFn)('probe') })
  }
  expect(globalThis.fetch).toBe(denyNetwork)
  probes.push({ label: 'fetch', kind: 'net', fn: () => globalThis.fetch('probe' as never) })
  expect(globalThis.WebSocket).toBe(DeniedWebSocket)
  probes.push({ label: 'WebSocket', kind: 'net', fn: () => new (globalThis.WebSocket as unknown as new (...args: unknown[]) => unknown)('probe') })

  if (options.homedir !== undefined) {
    for (const specifier of ['node:os', 'os'] as const) {
      const ns = (await import(specifier)) as unknown as Ns
      const defaultObj = ns['default'] as Ns
      expect((ns['homedir'] as AnyFn)(), `${specifier} homedir`).toBe(options.homedir)
      expect((defaultObj['homedir'] as AnyFn)(), `${specifier} default homedir`).toBe(options.homedir)
    }
  }

  const expectedSubprocessProbes = probes.filter(p => p.kind === 'sub').length
  const expectedNetworkProbes = probes.filter(p => p.kind === 'net').length
  const runProbes = () => {
    state.deniedSubprocessProbes = 0
    state.deniedNetworkProbes = 0
    state.probing = true
    try {
      for (const probe of probes) expect(probe.fn, probe.label).toThrow(/DENIED (subprocess|network)/)
    } finally {
      state.probing = false
    }
    expect(state.deniedSubprocessProbes).toBe(expectedSubprocessProbes)
    expect(state.deniedNetworkProbes).toBe(expectedNetworkProbes)
    return { deniedSubprocessProbes: state.deniedSubprocessProbes, deniedNetworkProbes: state.deniedNetworkProbes }
  }

  return {
    state,
    denySubprocess,
    denyNetwork,
    boundChildProcess,
    bareChildProcess,
    runProbes,
    expectedSubprocessProbes,
    expectedNetworkProbes,
  }
}
