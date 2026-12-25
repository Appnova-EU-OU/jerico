import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = path.resolve(__dirname, '../../..')
const DEFAULT_DAEMON = path.resolve(__dirname, '..')
const DEFAULT_MCP = path.join(DEFAULT_ROOT, 'packages/mcp-server')
const DEFAULT_INSPECT = path.join(DEFAULT_ROOT, 'packages/inspect-runtime')

/**
 * Returns canonical realpath if it exists, otherwise resolved path.
 */
export function canonicalize(p) {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

/**
 * Checks whether childPath is strictly located inside parentDir.
 */
export function isSubpath(parentDir, childPath) {
  const p = canonicalize(parentDir)
  const c = canonicalize(childPath)
  const rel = path.relative(p, c)
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return false
  }
  return true
}

/**
 * Attempts to resolve a dependency or its package.json from a given require context.
 */
export function resolvePackageDep(req, depName) {
  try {
    return req.resolve(depName)
  } catch (err) {
    try {
      return req.resolve(`${depName}/package.json`)
    } catch {
      return null
    }
  }
}

/**
 * Validates preflight prerequisites for building the daemon in a worktree.
 * Resolves each sibling package's own direct deps from that package's directory
 * and refuses workspace packages resolving into another checkout or missing prerequisites.
 *
 * Returns { ok: boolean, errors: Array<{ package, dep?, type, message, recovery }>, recoveryCommands: string[] }
 */
export function validatePreflight(options = {}) {
  const rootDir = canonicalize(options.rootDir || DEFAULT_ROOT)
  const daemonDir = canonicalize(options.daemonDir || DEFAULT_DAEMON)
  const mcpDir = canonicalize(options.mcpDir || DEFAULT_MCP)
  const inspectDir = canonicalize(options.inspectDir || DEFAULT_INSPECT)
  const inspectRuntimeDist = options.inspectRuntimeDist || path.join(inspectDir, 'dist/jerico-inspect.js')
  const skipInspectArtifactCheck = Boolean(options.skipInspectArtifactCheck)

  const errors = []

  // 1. Check inspect-runtime build artifact prerequisite
  if (!skipInspectArtifactCheck) {
    if (!fs.existsSync(inspectRuntimeDist)) {
      errors.push({
        package: '@jerico/inspect-runtime',
        type: 'missing_artifact',
        message: `@jerico/inspect-runtime artifact missing at ${inspectRuntimeDist}`,
        recovery: 'npx -y pnpm@10.34.6 --filter @jerico/inspect-runtime build',
      })
    } else {
      try {
        const content = fs.readFileSync(inspectRuntimeDist, 'utf8')
        if (!content || content.trim().length === 0) {
          errors.push({
            package: '@jerico/inspect-runtime',
            type: 'empty_artifact',
            message: `@jerico/inspect-runtime artifact at ${inspectRuntimeDist} is empty (0 bytes)`,
            recovery: 'npx -y pnpm@10.34.6 --filter @jerico/inspect-runtime build',
          })
        }
      } catch (err) {
        errors.push({
          package: '@jerico/inspect-runtime',
          type: 'unreadable_artifact',
          message: `Cannot read inspect-runtime artifact at ${inspectRuntimeDist}: ${err.message}`,
          recovery: 'npx -y pnpm@10.34.6 --filter @jerico/inspect-runtime build',
        })
      }
    }
  }

  // 2. Sibling packages to check
  const packages = [
    { name: 'bridge-agent', dir: daemonDir, label: 'daemon' },
    { name: '@jerico/mcp-server', dir: mcpDir, label: 'mcp-server' },
    { name: '@jerico/inspect-runtime', dir: inspectDir, label: 'inspect-runtime' },
  ]

  for (const pkg of packages) {
    const pkgJsonPath = path.join(pkg.dir, 'package.json')
    if (!fs.existsSync(pkgJsonPath)) {
      errors.push({
        package: pkg.label,
        type: 'missing_package',
        message: `package.json not found at ${pkg.dir}`,
        recovery: 'npx -y pnpm@10.34.6 install --frozen-lockfile',
      })
      continue
    }

    let pkgJson
    try {
      pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'))
    } catch (err) {
      errors.push({
        package: pkg.label,
        type: 'invalid_package_json',
        message: `Failed to parse ${pkgJsonPath}: ${err.message}`,
        recovery: 'npx -y pnpm@10.34.6 install --frozen-lockfile',
      })
      continue
    }

    // Identify direct dependencies and build-critical devDependencies to check
    const depsToCheck = new Set()
    if (pkgJson.dependencies && typeof pkgJson.dependencies === 'object') {
      for (const dep of Object.keys(pkgJson.dependencies)) {
        if (!dep.startsWith('@types/')) {
          depsToCheck.add(dep)
        }
      }
    }
    if (pkgJson.devDependencies && typeof pkgJson.devDependencies === 'object') {
      for (const dep of Object.keys(pkgJson.devDependencies)) {
        if (
          dep === 'esbuild' ||
          dep === '@jerico/shared' ||
          dep.startsWith('@jerico/') ||
          dep.startsWith('@bridge/')
        ) {
          depsToCheck.add(dep)
        }
      }
    }

    const req = createRequire(pkgJsonPath)

    for (const dep of depsToCheck) {
      const resolved = resolvePackageDep(req, dep)
      if (!resolved) {
        errors.push({
          package: pkg.label,
          dep,
          type: 'missing_dep',
          message: `Cannot resolve dependency '${dep}' from ${pkg.dir}`,
          recovery: 'npx -y pnpm@10.34.6 install --frozen-lockfile',
        })
        continue
      }

      const isWorkspaceDep =
        dep.startsWith('@jerico/') ||
        dep.startsWith('@bridge/') ||
        pkgJson.dependencies?.[dep]?.startsWith('workspace:') ||
        pkgJson.devDependencies?.[dep]?.startsWith('workspace:') ||
        resolved.includes('/packages/') ||
        resolved.includes('/apps/')

      const realPath = canonicalize(resolved)

      // Refuse packages resolving outside the checkout
      if (!isSubpath(rootDir, resolved) || !isSubpath(rootDir, realPath)) {
        errors.push({
          package: pkg.label,
          dep,
          type: isWorkspaceDep ? 'cross_checkout_workspace' : 'cross_checkout_dep',
          message: `${isWorkspaceDep ? 'Workspace package' : 'Dependency'} '${dep}' in ${pkg.label} resolved outside checkout to ${realPath}`,
          recovery: 'npx -y pnpm@10.34.6 install --frozen-lockfile',
        })
      }
    }
  }

  // Prioritize install command before build command in recovery
  const standardOrder = [
    'npx -y pnpm@10.34.6 install --frozen-lockfile',
    'npx -y pnpm@10.34.6 --filter @jerico/inspect-runtime build',
  ]
  const recoveryCommands = []
  for (const cmd of standardOrder) {
    if (errors.some(e => e.recovery === cmd)) {
      recoveryCommands.push(cmd)
    }
  }
  for (const err of errors) {
    if (err.recovery && !recoveryCommands.includes(err.recovery)) {
      recoveryCommands.push(err.recovery)
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    recoveryCommands,
  }
}

/**
 * Runs preflight validation and exits non-zero if any prerequisite is missing.
 */
export function runPreflight(options = {}) {
  const result = validatePreflight(options)
  if (!result.ok) {
    console.error('[preflight] FAILED: Build prerequisites check failed:')
    for (const err of result.errors) {
      console.error(`  - [${err.package}] ${err.message}`)
    }
    console.error('\n[preflight] Required recovery commands before building:')
    for (const cmd of result.recoveryCommands) {
      console.error(`  ${cmd}`)
    }
    process.exit(1)
  }
  console.log('[preflight] All build prerequisites verified successfully.')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rootDir = process.env.BUILD_PREFLIGHT_ROOT || undefined
  runPreflight(rootDir ? { rootDir } : {})
}
