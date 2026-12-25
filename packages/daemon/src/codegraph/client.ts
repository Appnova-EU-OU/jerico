import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { publishCodegraphToken } from '../hooks/endpoint.js'
import { getCodegraphDir, getCodegraphPort } from '../profile.js'

function isPkg(): boolean {
  return 'pkg' in process && typeof (process as { pkg?: unknown }).pkg !== 'undefined'
}

function resolveCodegraphEntry(): string {
  // #380 Gap 3: inside a pkg binary there is no codegraph file on disk — the bundle
  // is compiled into the snapshot and reachable only by re-entering the binary as the
  // hidden `codegraph` commander subcommand (index.ts), which require()s codegraph.cjs.
  // So spawn `<binary> codegraph`, NOT a filesystem path (a path would hit commander as
  // an unknown command). Dev keeps the real-path resolution below.
  if (isPkg()) return 'codegraph'
  const daemonEntry = fs.realpathSync(process.argv[1] ?? '')
  const daemonDir = path.dirname(daemonEntry)
  const candidates = [
    path.resolve(daemonDir, '../../codegraph/dist/index.cjs'),
    path.resolve(daemonDir, 'codegraph.cjs'),
    path.resolve(process.cwd(), 'node_modules/.bin/jerico-codegraph'),
  ]
  return candidates.find(p => fs.existsSync(p)) ?? 'jerico-codegraph'
}

// #380 Gap 5: daemons of several profiles run on one machine, so each profile has its
// own port (profile.ts). The mcp-server proxy is passed the SAME value via its
// mcp-config env (ws/client.ts), so both sides of one daemon agree.
export function codegraphPort(): string {
  return process.env['CODEGRAPH_PORT'] || String(getCodegraphPort())
}

const newDoorToken = (): string => randomBytes(32).toString('hex')
let doorToken = newDoorToken()

/**
 * Token of the HTTP door of the current codegraph child. Every child has its own, so
 * a token from before a restart is dead. The child gets it in its environment, MCP
 * children read it from the hook descriptor (0600). Never pass it to a panel as an
 * argument or a config value.
 */
export function codegraphToken(): string { return doorToken }

/** The token could not be published, so no child was started. This is not a crash of codegraph. */
export class DescriptorWriteError extends Error {}

export interface CodegraphConnection {
  client: Client
  transport: StdioClientTransport
  /** Accumulates the codegraph child's stderr (used to detect ABI/DLOPEN crashes). */
  stderrChunks: string[]
}

export async function connectCodegraph(): Promise<CodegraphConnection> {
  const stderrChunks: string[] = []
  // #380: inside a pkg binary, pkg sets process.env.PKG_EXECPATH at runtime. When that
  // marker is present in a child's env, the pkg bootstrap runs in node-compat mode — it
  // treats our first arg ('codegraph') as a module PATH for runMain (`<cwd>/codegraph`)
  // instead of dispatching the app's commander subcommand → MODULE_NOT_FOUND → the child
  // exits in ~35ms → the MCP handshake dies with "Connection closed", the supervisor burns
  // its 7 restarts and gives up, and codegraph is silently unavailable in EVERY packaged
  // build. Just deleting PKG_EXECPATH from the child env is NOT enough: pkg's own spawn
  // patch RE-INJECTS it whenever the spawn command === process.execPath. So we must not
  // spawn the binary directly — we go through a shell (command != execPath, so pkg leaves
  // it alone) that unsets the marker and exec's the binary, which then boots as the bundled
  // app. Same principle as the bridge-mcp shell wrapper. Dev/non-pkg spawns node directly.
  const childEnv: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'PKG_EXECPATH') childEnv[k] = v
  }
  childEnv['CODEGRAPH_PORT'] = codegraphPort()
  // Published before the child starts, so an open door always has its token in the
  // descriptor. If that write fails, no child starts and the supervisor tries again.
  const token = newDoorToken()
  try {
    publishCodegraphToken(token)
  } catch (err) {
    throw new DescriptorWriteError(err instanceof Error ? err.message : String(err))
  }
  doorToken = token
  childEnv['CODEGRAPH_TOKEN'] = token
  childEnv['BRIDGE_PROFILE'] = process.env['BRIDGE_PROFILE'] ?? ''
  childEnv['CODEGRAPH_MANAGED'] = '1'
  childEnv['CODEGRAPH_ADOPTION_DIR'] = getCodegraphDir()

  const entry = resolveCodegraphEntry()
  let command: string
  let args: string[]
  if (isPkg() && process.platform !== 'win32') {
    // exec "$0" "$@"  →  exec <binary> codegraph  (with PKG_EXECPATH unset so the child
    // boots in app mode). Passing the binary as $0 and the entry as $@ keeps it quoting-safe.
    command = '/bin/sh'
    args = ['-c', 'unset PKG_EXECPATH; exec "$0" "$@"', process.execPath, entry]
  } else if (isPkg()) {
    // win32 pkg: no /bin/sh to unset through. pkg's spawn patch only injects the
    // marker when the child env does not define PKG_EXECPATH at all, so an EMPTY
    // value is left alone — and an empty marker matches neither of the values
    // pkg's bootstrap acts on, so the child boots as the bundled app.
    childEnv['PKG_EXECPATH'] = ''
    command = process.execPath
    args = [entry]
  } else {
    // Dev (node): no PKG_EXECPATH leak.
    command = process.execPath
    args = [entry]
  }

  const transport = new StdioClientTransport({
    command,
    args,
    env: childEnv,
    stderr: 'pipe',
  })

  transport.stderr?.on('data', (d: Buffer | string) => {
    stderrChunks.push(d.toString())
  })

  const client = new Client(
    { name: 'bridge-daemon-codegraph-client', version: '0.1.0' },
    { capabilities: {} },
  )

  await client.connect(transport)
  return { client, transport, stderrChunks }
}
