// Pure command selection for the child-process indexer (spawnIndexChild in index.ts).
// Kept side-effect free so it can be unit-tested without starting the MCP server.

export interface IndexChildSpawn {
  command: string
  args: string[]
  /** Extra env entries applied AFTER PKG_EXECPATH has been stripped from the parent env. */
  env: Record<string, string>
}

export function indexChildSpawn(opts: {
  platform: NodeJS.Platform
  pkg: boolean
  execPath: string
  selfEntry: string
  cwd: string
  force: boolean
}): IndexChildSpawn {
  const { platform, pkg, execPath, selfEntry, cwd, force } = opts
  let command: string
  let args: string[]
  const env: Record<string, string> = {}
  // pkg binary: re-enter via the daemon's `codegraph` carrier subcommand (which
  // forwards to codegraph.cjs). A bare `index` would hit the daemon Commander that
  // has no top-level `index` → "unknown command 'index'". Dev keeps selfEntry().
  if (pkg && platform !== 'win32') {
    // pkg re-injects PKG_EXECPATH when spawn command === execPath; the shell wrapper
    // avoids that so the child boots in app mode and routes `codegraph index` correctly.
    command = '/bin/sh'
    args = ['-c', 'unset PKG_EXECPATH; exec "$0" "$@"', execPath, 'codegraph', 'index', '--cwd', cwd]
  } else if (pkg) {
    // win32 pkg: no /bin/sh to unset through. pkg's spawn patch only injects the
    // marker when the child env does not define PKG_EXECPATH at all, so an EMPTY
    // value is left alone and the child boots as the bundled app (same as
    // packages/daemon/src/codegraph/client.ts).
    env['PKG_EXECPATH'] = ''
    command = execPath
    args = ['codegraph', 'index', '--cwd', cwd]
  } else {
    command = execPath
    args = [selfEntry, 'index', '--cwd', cwd]
  }
  if (force) args.push('--force')
  return { command, args, env }
}
