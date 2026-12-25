import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = mkdtempSync(path.join(os.tmpdir(), 'mcp-spawn-'))
const originalHome = process.env.HOME
const originalProfile = process.env.BRIDGE_PROFILE
const originalExecPath = process.execPath
const originalPkg = (process as any).pkg
process.env.HOME = home
process.env.BRIDGE_PROFILE = 'testprofile'
;(process as any).pkg = {}
const bin = path.join(home, 'bin')
const project = path.join(home, 'project')
mkdirSync(bin)
mkdirSync(project)
Object.defineProperty(process, 'execPath', { value: path.join(bin, 'daemon'), configurable: true })
const { PtyManager } = await import('../pty/manager.js')
const { SimulatorManager } = await import('../simulator/manager.js')
const { __test_handleMessage, __test_setCachedAgents } = await import('../ws/client.js')

afterAll(() => {
  process.env.HOME = originalHome
  if (originalProfile === undefined) delete process.env.BRIDGE_PROFILE
  else process.env.BRIDGE_PROFILE = originalProfile
  Object.defineProperty(process, 'execPath', { value: originalExecPath, configurable: true })
  if (originalPkg === undefined) delete (process as any).pkg
  else (process as any).pkg = originalPkg
  rmSync(home, { recursive: true, force: true })
})

for (const agentKey of ['opencode', 'agy', 'claude'] as const) {
  test(`${agentKey} spawn continues without MCP when packaged shim and bundle are missing`, async () => {
    const manager = new PtyManager()
    const simulator = new SimulatorManager('daemon-1')
    const frames: any[] = []
    const ws = { readyState: 1, send: (wire: string) => frames.push(JSON.parse(wire)) } as never
    __test_setCachedAgents([{ key: agentKey, displayName: agentKey, binaryPath: '/bin/sh', authStatus: 'authenticated' }] as any)
    let spawnArgs: any[] | undefined
    manager.spawn = ((...args: any[]) => { spawnArgs = args; return true }) as typeof manager.spawn
    let configured: boolean | undefined
    manager.setPanelMcpConfigured = ((_id, _attempt, value) => { configured = value }) as typeof manager.setPanelMcpConfigured
    await __test_handleMessage({
      type: 'spawn', agentId: `panel-${agentKey}`, daemonId: 'daemon-1', agentKey,
      cols: 80, rows: 24, spawnAttemptId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      workspaceId: 'ws1', projectId: 'pr1', cwd: project, panelCredential: 'fixture',
      ...(agentKey === 'claude' ? { role: 'orchestrator' } : {}),
    } as any, ws, manager, { serverUrl: 'http://127.0.0.1:1', token: 'fixture', dutyNativeChannel: 'development' } as any, simulator)
    expect(spawnArgs).toBeDefined()
    expect(configured).toBe(false)
    expect(frames.find(frame => frame.type === 'agent_spawned')).toBeDefined()
    expect(frames.find(frame => frame.type === 'mcp_status')?.mcpConfigured).toBe(false)
    expect(frames.find(frame => frame.type === 'mcp_status')?.mcpUnavailableReason).toBe('config_setup_failed')
    expect(JSON.stringify(spawnArgs)).not.toContain('bridge-mcp-testprofile')
    expect(JSON.stringify(spawnArgs)).not.toContain('OPENCODE_CONFIG_CONTENT')
  })
}
