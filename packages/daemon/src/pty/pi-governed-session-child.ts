// Entry of the model process. Descriptor 3 is the Bridge MCP child, descriptor 4
// the control link to the supervisor. This process holds the provider login and
// must never hold an identity for the Bridge.
import { copyFileSync, existsSync } from 'node:fs'
import { Socket } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { PI_PROFILE_ACCESS, PiControlDecoder, PiControlEncoder, type PiControlBody } from '@jerico/shared'
import type { PiGovernedSelection } from './pi-governed-paths.js'
import { PiGovernedSession, type PiSdk } from './pi-governed-session.js'

async function main(): Promise<void> {
  if (Object.keys(process.env).some(key => key.startsWith('BRIDGE_') || key.startsWith('JERICO_PI_CONTROL'))) {
    throw new Error('identity_in_model_process')
  }
  const selection = JSON.parse(process.env.JERICO_PI_SESSION ?? '') as PiGovernedSelection
  const shellEnv = process.env.JERICO_PI_SHELL_ENV ? JSON.parse(process.env.JERICO_PI_SHELL_ENV) as Record<string, string> : undefined
  delete process.env.JERICO_PI_SESSION
  delete process.env.JERICO_PI_SHELL_ENV

  const link = new Socket({ fd: 4, readable: true, writable: true })
  const encoder = new PiControlEncoder('modelToSupervisor')
  const decoder = new PiControlDecoder('supervisorToModel')
  let session: PiGovernedSession | undefined
  let ending = false
  const end = (code: number): void => {
    if (ending) return
    ending = true
    // Shell commands are stopped and a renewed login is stored, but not for long.
    setTimeout(() => process.exit(code), 1000)
    void Promise.resolve(session?.dispose()).catch(() => {}).finally(() => process.exit(code))
  }
  link.once('close', () => end(1))
  link.on('error', () => end(1))
  process.on('SIGTERM', () => end(0))
  process.on('SIGHUP', () => end(0))
  process.on('SIGINT', () => { void session?.interrupt().catch(() => {}) })

  const fail = (error: unknown): void => {
    // Provider and MCP messages can hold values of the profile. Codes of this adapter are safe.
    const code = error instanceof Error && /^[a-z_]{1,40}$/.test(error.message) ? error.message : 'start_failed'
    process.stderr.write(`Pi session unavailable: ${code}\n`)
    end(1)
  }

  const open = async (frame: Parameters<PiGovernedSession['start']>[0]): Promise<void> => {
    const { permission } = process as { permission?: { has(scope: string): boolean } }
    if (!PI_PROFILE_ACCESS[frame.profile].shell && (!permission || permission.has('child'))) throw new Error('isolation_required')
    // The catalog that the model picker saw, in a place this process may write.
    const store = join(selection.enrollment, 'models-store.json')
    if (existsSync(store)) copyFileSync(store, join(selection.scratch, 'models-store.json'))

    const mcp = new Socket({ fd: 3, readable: true, writable: true })
    mcp.once('close', () => end(1))
    const client = new Client({ name: 'jerico-governed-pi', version: '1' })
    // MCP's stdio transport is symmetric. Both streams are ends of one private
    // socket, so Pi never starts an MCP command.
    await client.connect(new StdioServerTransport(mcp, mcp))
    const sdk = await import(pathToFileURL(selection.sdkEntry).href) as PiSdk
    // `~` in Pi's own file tools means the user's home, as in the shell.
    if (shellEnv?.HOME) process.env.HOME = shellEnv.HOME
    const opened = new PiGovernedSession({
      sdk, selection, shellEnv,
      bridge: {
        listTools: async () => await client.listTools(),
        // A seal may wait 90 seconds for a reconnect of the daemon.
        callTool: async (name, args, signal) => await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 180_000 }) as { isError?: boolean; content: unknown[] },
      },
      send: (body: PiControlBody<'modelToSupervisor'>) => { if (!link.destroyed) link.write(encoder.encode(body)) },
      write: text => { process.stdout.write(text) },
    })
    session = opened
    await opened.start(frame)
  }

  let opened = false
  link.on('data', (chunk: Buffer) => {
    const { frames, error } = decoder.push(chunk)
    for (const frame of frames) {
      if (frame.t === 'start') {
        if (opened) return fail(new Error('start_repeated'))
        opened = true
        void open(frame).catch(fail)
      } else if (!session) {
        if (frame.t === 'submit') link.write(encoder.encode({ t: 'refused', dispatchId: frame.dispatchId, reason: 'pi_not_ready' }))
        else if (frame.t === 'rules') return fail(new Error('rules_before_ready'))
      } else if (frame.t === 'submit') session.submit(frame)
      else if (frame.t === 'rules') session.rules(frame)
      else session.result(frame)
    }
    if (error) fail(new Error('control_protocol'))
  })
}

main().catch(() => {
  process.stderr.write('Pi session unavailable: start_failed\n')
  process.exit(1)
})
