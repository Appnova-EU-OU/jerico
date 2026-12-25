import { readFileSync, existsSync, mkdirSync, copyFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkDaemonBundle } from './check-bundle.mjs'
import { runPreflight } from './build-preflight.mjs'
import { piGovernedAssetHashes, piGovernedBuildOptions, piGovernedEntries } from './pi-governed-assets.mjs'
import { smokeExecutorDigest } from './smoke-executor-digest.mjs'
import { execFileSync } from 'node:child_process'

// Absolute script-derived paths (works regardless of process.cwd())
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const daemonDir = path.resolve(__dirname, '..')
const rootDir = process.env.BUILD_PREFLIGHT_ROOT
  ? path.resolve(process.env.BUILD_PREFLIGHT_ROOT)
  : path.resolve(__dirname, '../../..')
const mcpSrcDir = path.join(rootDir, 'packages/mcp-server')
const inspectDir = path.join(rootDir, 'packages/inspect-runtime')
const pkg = JSON.parse(readFileSync(path.join(daemonDir, 'package.json'), 'utf8'))
const buildCommit = process.env.JERICO_BUILD_COMMIT || null
if (buildCommit) {
  const git = (...args) => execFileSync('git', args, { cwd: rootDir, encoding: 'utf8' }).trim()
  const head = git('rev-parse', 'HEAD')
  if (buildCommit !== head) throw new Error('[build] JERICO_BUILD_COMMIT must equal HEAD')
  const dirty = git('status', '--porcelain', '--untracked-files=all', '--', '.', ':(exclude)**/dist/**')
  if (dirty) throw new Error('[build] source checkout is dirty')
}

// Target output directory: JERICO_DAEMON_BUILD_OUT or default daemon/dist
const distDir = process.env.JERICO_DAEMON_BUILD_OUT
  ? (path.isAbsolute(process.env.JERICO_DAEMON_BUILD_OUT)
      ? process.env.JERICO_DAEMON_BUILD_OUT
      : path.resolve(daemonDir, process.env.JERICO_DAEMON_BUILD_OUT))
  : path.join(daemonDir, 'dist')

// Inspect-runtime JS source
const INSPECT_RUNTIME_SRC = path.join(inspectDir, 'dist/jerico-inspect.js')

// ── Run Preflight Check BEFORE any output is created ───────────────────────────
runPreflight({
  rootDir,
  daemonDir,
  mcpDir: mcpSrcDir,
  inspectDir,
  inspectRuntimeDist: INSPECT_RUNTIME_SRC,
})

// Once preflight passes, dynamically import esbuild
const { build } = await import('esbuild')

// Read inspect-runtime JS to inline into daemon bundle
const inspectRuntimeJs = readFileSync(INSPECT_RUNTIME_SRC, 'utf-8')
if (!inspectRuntimeJs || inspectRuntimeJs.trim().length === 0) {
  throw new Error(`[build] inspect-runtime empty at ${INSPECT_RUNTIME_SRC} — refusing to ship a daemon that 500s on /__jerico/inspect.js`)
}
const inspectRuntimeDefine = JSON.stringify(inspectRuntimeJs)

// Ensure output directory exists
mkdirSync(distDir, { recursive: true })

// ── 1. Build MCP server (bridge-mcp.cjs) ────────────────────────────────────────
// Before the daemon: a governed Pi panel starts this file, and the daemon bundle carries its hash.
// Swallowed MCP failures are disallowed — must build or exit non-zero

try {
  await build({
    entryPoints: [path.join(mcpSrcDir, 'src/index.ts')],
    bundle:      true,
    platform:    'node',
    format:      'cjs',
    target:      'node20',
    outfile:     path.join(distDir, 'bridge-mcp.cjs'),
    banner:      { js: '#!/usr/bin/env node' },
    external:    [],
  })
  console.log(`[build] bridge-mcp bundled → ${path.join(distDir, 'bridge-mcp.cjs')}`)
} catch (err) {
  console.error('[build] bridge-mcp failed:', err)
  process.exit(1)
}

// ── 2. Build the processes of a governed Pi panel ───────────────────────────────

try {
  for (const { name, entry } of piGovernedEntries) {
    await build({ ...piGovernedBuildOptions, entryPoints: [path.join(daemonDir, 'src/pty', entry)], outfile: path.join(distDir, name) })
    console.log(`[build] ${name} bundled → ${path.join(distDir, name)}`)
  }
} catch (err) {
  console.error('[build] governed Pi processes failed:', err)
  process.exit(1)
}

// ── 3. Build daemon (index.js) ──────────────────────────────────────────────────

try {
  await build({
    entryPoints: [path.join(daemonDir, 'src/index.ts')],
    bundle:      true,
    minify:      true,
    platform:    'node',
    format:      'cjs',
    target:      'node20',
    outfile:     path.join(distDir, 'index.js'),
    external:    ['node-pty', './bridge-mcp.cjs', './codegraph.cjs', './store-lock.cjs', 'bun:sqlite', 'better-sqlite3'],
    define: {
      'process.env.AGENT_VERSION': JSON.stringify(pkg.version),
      'process.env.JERICO_BUILD_COMMIT': JSON.stringify(buildCommit),
      'globalThis.__JERICO_INSPECT_RUNTIME__': inspectRuntimeDefine,
      'globalThis.__JERICO_SMOKE_EXECUTOR_DIGEST__': JSON.stringify(smokeExecutorDigest(rootDir)),
      '__JERICO_PI_GOVERNED_ASSET_HASHES__': JSON.stringify(piGovernedAssetHashes(distDir)),
    },
  })
  console.log(`[build] bridge-agent v${pkg.version} bundled → ${path.join(distDir, 'index.js')}`)
} catch (err) {
  console.error('[build] bridge-agent failed:', err)
  process.exit(1)
}

// ── 3b. Build OpenCode worker thread (opencode-worker.js) ────────────────────────

try {
  await build({
    entryPoints: [path.join(daemonDir, 'src/pty/opencode-worker.ts')],
    bundle:      true,
    minify:      true,
    platform:    'node',
    format:      'cjs',
    target:      'node20',
    outfile:     path.join(distDir, 'opencode-worker.js'),
    external:    ['better-sqlite3'],
  })
  console.log(`[build] opencode-worker bundled → ${path.join(distDir, 'opencode-worker.js')}`)
} catch (err) {
  console.error('[build] opencode-worker failed:', err)
  process.exit(1)
}

// ── 4. Build duty channel (duty-channel.cjs) ────────────────────────────────────

try {
  await build({
    entryPoints: [path.join(mcpSrcDir, 'src/duty-channel-stdio.ts')],
    bundle:      true,
    minify:      true,
    platform:    'node',
    format:      'cjs',
    target:      'node20',
    outfile:     path.join(distDir, 'duty-channel.cjs'),
  })
  console.log(`[build] duty-channel bundled → ${path.join(distDir, 'duty-channel.cjs')}`)
} catch (err) {
  console.error('[build] duty-channel failed:', err)
  process.exit(1)
}

// ── 5. Build duty rewake helper (duty-rewake-waiter.cjs) ─────────────────────────

try {
  await build({
    entryPoints: [path.join(daemonDir, 'src/hooks/duty-rewake-waiter.ts')],
    bundle:      true,
    minify:      true,
    platform:    'node',
    format:      'cjs',
    target:      'node20',
    outfile:     path.join(distDir, 'duty-rewake-waiter.cjs'),
  })
  console.log(`[build] duty-rewake-waiter bundled → ${path.join(distDir, 'duty-rewake-waiter.cjs')}`)
} catch (err) {
  console.error('[build] duty-rewake-waiter failed:', err)
  process.exit(1)
}

// ── 6. Build Store exe writer lock (store-lock.cjs) ─────────────────────────────
// Own bundle so the main bundle never requires the native better-sqlite3 (engine-free gate, ci.yml).

try {
  await build({
    entryPoints: [path.join(daemonDir, 'src/store-lock.ts')],
    bundle:      true,
    minify:      true,
    platform:    'node',
    format:      'cjs',
    target:      'node20',
    outfile:     path.join(distDir, 'store-lock.cjs'),
    external:    ['better-sqlite3'],
  })
  console.log(`[build] store-lock bundled → ${path.join(distDir, 'store-lock.cjs')}`)
} catch (err) {
  console.error('[build] store-lock failed:', err)
  process.exit(1)
}

// ── Optional: Copy install script to dist if it exists ──────────────────────────

try {
  const scriptSrc = path.join(rootDir, 'scripts/install-sim-prereqs.sh')
  const scriptDst = path.join(distDir, 'scripts/install-sim-prereqs.sh')
  if (existsSync(scriptSrc)) {
    mkdirSync(path.dirname(scriptDst), { recursive: true })
    copyFileSync(scriptSrc, scriptDst)
    console.log(`[build] install-sim-prereqs.sh → ${scriptDst}`)
  }
} catch (err) {
  console.warn('[build] copy install-sim-prereqs.sh failed:', err)
}

// ── Verify all required artifacts exist and are non-empty ─────────────────────

const REQUIRED_ARTIFACTS = [
  'index.js',
  'opencode-worker.js',
  'bridge-mcp.cjs',
  ...piGovernedEntries.map(({ name }) => name),
  'duty-channel.cjs',
  'duty-rewake-waiter.cjs',
  'store-lock.cjs',
]

for (const artifact of REQUIRED_ARTIFACTS) {
  const filePath = path.join(distDir, artifact)
  if (!existsSync(filePath)) {
    console.error(`[build] FAILED: missing required artifact: ${artifact} at ${filePath}`)
    process.exit(1)
  }
  const stat = statSync(filePath)
  if (stat.size === 0) {
    console.error(`[build] FAILED: required artifact is empty (0 bytes): ${artifact} at ${filePath}`)
    process.exit(1)
  }
}
console.log(`[build] all ${REQUIRED_ARTIFACTS.length} required daemon artifacts verified in ${distDir}`)

// Verify daemon bundle execution and baked-in version
checkDaemonBundle(path.join(distDir, 'index.js'), pkg.version)
