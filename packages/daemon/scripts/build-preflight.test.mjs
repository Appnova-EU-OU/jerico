import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { validatePreflight, isSubpath, resolvePackageDep } from './build-preflight.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const preflightScriptPath = path.join(__dirname, 'build-preflight.mjs')
const buildScriptPath = path.join(__dirname, 'build.mjs')
const actualWorktreeRoot = path.resolve(__dirname, '../../..')

/** Helper to create a synthetic package tree for testing */
function createSyntheticWorkspace(prefix = 'preflight-test-') {
  const root = fs.mkdtempSync(path.join(tmpdir(), prefix))

  const daemonDir = path.join(root, 'packages/daemon')
  const mcpDir = path.join(root, 'packages/mcp-server')
  const inspectDir = path.join(root, 'packages/inspect-runtime')
  const sharedDir = path.join(root, 'packages/shared')

  fs.mkdirSync(daemonDir, { recursive: true })
  fs.mkdirSync(mcpDir, { recursive: true })
  fs.mkdirSync(inspectDir, { recursive: true })
  fs.mkdirSync(sharedDir, { recursive: true })

  // Write minimal package.json files
  fs.writeFileSync(path.join(daemonDir, 'package.json'), JSON.stringify({
    name: 'bridge-agent',
    version: '1.0.0',
    dependencies: {
      'mock-daemon-dep': '^1.0.0',
    },
    devDependencies: {
      '@jerico/shared': 'workspace:*',
      'esbuild': '^0.27.0',
    },
  }, null, 2))

  fs.writeFileSync(path.join(mcpDir, 'package.json'), JSON.stringify({
    name: '@jerico/mcp-server',
    version: '1.0.0',
    dependencies: {
      '@jerico/shared': 'workspace:*',
      'mock-mcp-dep': '^1.0.0',
    },
    devDependencies: {
      'esbuild': '^0.27.0',
    },
  }, null, 2))

  fs.writeFileSync(path.join(inspectDir, 'package.json'), JSON.stringify({
    name: '@jerico/inspect-runtime',
    version: '1.0.0',
    dependencies: {
      'mock-inspect-dep': '^1.0.0',
    },
    devDependencies: {
      'esbuild': '^0.27.0',
    },
  }, null, 2))

  fs.writeFileSync(path.join(sharedDir, 'package.json'), JSON.stringify({
    name: '@jerico/shared',
    version: '1.0.0',
    main: './dist/index.js',
  }, null, 2))
  fs.mkdirSync(path.join(sharedDir, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(sharedDir, 'dist/index.js'), 'module.exports = {};\n')

  return { root, daemonDir, mcpDir, inspectDir, sharedDir }
}

/** Helper to install a mock dependency inside a given package's node_modules */
function installMockDep(pkgDir, depName, content = 'module.exports = {};\n', asPackageJson = true) {
  const depDir = path.join(pkgDir, 'node_modules', depName)
  fs.mkdirSync(depDir, { recursive: true })
  if (asPackageJson) {
    fs.writeFileSync(path.join(depDir, 'package.json'), JSON.stringify({
      name: depName,
      version: '1.0.0',
      main: './index.js',
    }))
  }
  fs.writeFileSync(path.join(depDir, 'index.js'), content)
  return depDir
}

describe('build-preflight helper functions', () => {
  it('isSubpath verifies containment correctly', () => {
    assert.equal(isSubpath('/tmp/root', '/tmp/root/pkg'), true)
    assert.equal(isSubpath('/tmp/root', '/tmp/root/pkg/deep/file.js'), true)
    assert.equal(isSubpath('/tmp/root', '/tmp/other/pkg'), false)
    assert.equal(isSubpath('/tmp/root', '/tmp/root'), false) // self is not subpath
    assert.equal(isSubpath('/tmp/root', '/tmp/root-sibling'), false)
  })
})

describe('build-preflight synthetic package trees', () => {
  it('fails when inspect-runtime artifact is missing', () => {
    const { root, daemonDir, mcpDir, inspectDir } = createSyntheticWorkspace()
    try {
      const result = validatePreflight({
        rootDir: root,
        daemonDir,
        mcpDir,
        inspectDir,
        skipInspectArtifactCheck: false,
      })

      assert.equal(result.ok, false)
      const artifactErr = result.errors.find(e => e.type === 'missing_artifact')
      assert.ok(artifactErr, 'expected missing_artifact error')
      assert.match(artifactErr.message, /inspect-runtime artifact missing/)
      assert.ok(result.recoveryCommands.includes('npx -y pnpm@10.34.6 --filter @jerico/inspect-runtime build'))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails when inspect-runtime artifact is empty (0 bytes)', () => {
    const { root, daemonDir, mcpDir, inspectDir } = createSyntheticWorkspace()
    try {
      const distDir = path.join(inspectDir, 'dist')
      fs.mkdirSync(distDir, { recursive: true })
      fs.writeFileSync(path.join(distDir, 'jerico-inspect.js'), '   \n') // empty/whitespace

      const result = validatePreflight({
        rootDir: root,
        daemonDir,
        mcpDir,
        inspectDir,
        skipInspectArtifactCheck: false,
      })

      assert.equal(result.ok, false)
      const emptyErr = result.errors.find(e => e.type === 'empty_artifact')
      assert.ok(emptyErr, 'expected empty_artifact error')
      assert.match(emptyErr.message, /empty \(0 bytes\)/)
      assert.ok(result.recoveryCommands.includes('npx -y pnpm@10.34.6 --filter @jerico/inspect-runtime build'))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails with exact recovery command when dependencies are missing', () => {
    const { root, daemonDir, mcpDir, inspectDir } = createSyntheticWorkspace()
    try {
      // Create inspect artifact so that check passes
      const distDir = path.join(inspectDir, 'dist')
      fs.mkdirSync(distDir, { recursive: true })
      fs.writeFileSync(path.join(distDir, 'jerico-inspect.js'), 'console.log("runtime");\n')

      const result = validatePreflight({
        rootDir: root,
        daemonDir,
        mcpDir,
        inspectDir,
      })

      assert.equal(result.ok, false)
      const missingDeps = result.errors.filter(e => e.type === 'missing_dep')
      assert.ok(missingDeps.length > 0, 'should detect missing dependencies')

      // Check daemon missing deps
      assert.ok(missingDeps.some(e => e.package === 'daemon' && e.dep === 'mock-daemon-dep'))
      assert.ok(missingDeps.some(e => e.package === 'daemon' && e.dep === 'esbuild'))
      assert.ok(missingDeps.some(e => e.package === 'daemon' && e.dep === '@jerico/shared'))

      // Check mcp-server missing deps
      assert.ok(missingDeps.some(e => e.package === 'mcp-server' && e.dep === 'mock-mcp-dep'))
      assert.ok(missingDeps.some(e => e.package === 'mcp-server' && e.dep === 'esbuild'))
      assert.ok(missingDeps.some(e => e.package === 'mcp-server' && e.dep === '@jerico/shared'))

      // Check inspect-runtime missing deps
      assert.ok(missingDeps.some(e => e.package === 'inspect-runtime' && e.dep === 'mock-inspect-dep'))
      assert.ok(missingDeps.some(e => e.package === 'inspect-runtime' && e.dep === 'esbuild'))

      // Check recovery commands
      assert.ok(result.recoveryCommands.includes('npx -y pnpm@10.34.6 install --frozen-lockfile'))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses workspace packages resolving into another checkout (cross-checkout symlink)', () => {
    const wsA = createSyntheticWorkspace('preflight-ws-a-')
    const wsB = createSyntheticWorkspace('preflight-ws-b-')
    try {
      // Set up valid inspect-runtime in wsA
      const distDir = path.join(wsA.inspectDir, 'dist')
      fs.mkdirSync(distDir, { recursive: true })
      fs.writeFileSync(path.join(distDir, 'jerico-inspect.js'), 'console.log("runtime");\n')

      // Install dependencies in wsA locally
      installMockDep(wsA.daemonDir, 'mock-daemon-dep')
      installMockDep(wsA.daemonDir, 'esbuild')
      installMockDep(wsA.mcpDir, 'mock-mcp-dep')
      installMockDep(wsA.mcpDir, 'esbuild')
      installMockDep(wsA.inspectDir, 'mock-inspect-dep')
      installMockDep(wsA.inspectDir, 'esbuild')

      // Now create a CROSS-CHECKOUT symlink for @jerico/shared in wsA pointing to wsB!
      const wsASharedSymlinkDir = path.join(wsA.daemonDir, 'node_modules/@jerico')
      fs.mkdirSync(wsASharedSymlinkDir, { recursive: true })
      fs.symlinkSync(wsB.sharedDir, path.join(wsASharedSymlinkDir, 'shared'))

      // Also symlink in mcpDir
      const wsAMcpSharedDir = path.join(wsA.mcpDir, 'node_modules/@jerico')
      fs.mkdirSync(wsAMcpSharedDir, { recursive: true })
      fs.symlinkSync(path.join(wsA.root, 'packages/shared'), path.join(wsAMcpSharedDir, 'shared')) // internal, ok

      const result = validatePreflight({
        rootDir: wsA.root,
        daemonDir: wsA.daemonDir,
        mcpDir: wsA.mcpDir,
        inspectDir: wsA.inspectDir,
      })

      assert.equal(result.ok, false)
      const crossCheckout = result.errors.find(e => e.type === 'cross_checkout_workspace')
      assert.ok(crossCheckout, 'must detect cross_checkout_workspace')
      assert.equal(crossCheckout.package, 'daemon')
      assert.equal(crossCheckout.dep, '@jerico/shared')
      assert.match(crossCheckout.message, /resolved outside checkout/)
      assert.ok(result.recoveryCommands.includes('npx -y pnpm@10.34.6 install --frozen-lockfile'))
    } finally {
      fs.rmSync(wsA.root, { recursive: true, force: true })
      fs.rmSync(wsB.root, { recursive: true, force: true })
    }
  })

  it('passes cleanly when all dependencies and prerequisites are locally present', () => {
    const { root, daemonDir, mcpDir, inspectDir, sharedDir } = createSyntheticWorkspace()
    try {
      // 1. inspect artifact
      const distDir = path.join(inspectDir, 'dist')
      fs.mkdirSync(distDir, { recursive: true })
      fs.writeFileSync(path.join(distDir, 'jerico-inspect.js'), 'console.log("runtime");\n')

      // 2. Install all mock deps in each package
      installMockDep(daemonDir, 'mock-daemon-dep')
      installMockDep(daemonDir, 'esbuild')
      const daemonSharedDir = path.join(daemonDir, 'node_modules/@jerico')
      fs.mkdirSync(daemonSharedDir, { recursive: true })
      fs.symlinkSync(sharedDir, path.join(daemonSharedDir, 'shared'))

      installMockDep(mcpDir, 'mock-mcp-dep')
      installMockDep(mcpDir, 'esbuild')
      const mcpSharedDir = path.join(mcpDir, 'node_modules/@jerico')
      fs.mkdirSync(mcpSharedDir, { recursive: true })
      fs.symlinkSync(sharedDir, path.join(mcpSharedDir, 'shared'))

      installMockDep(inspectDir, 'mock-inspect-dep')
      installMockDep(inspectDir, 'esbuild')

      const result = validatePreflight({
        rootDir: root,
        daemonDir,
        mcpDir,
        inspectDir,
      })

      assert.equal(result.ok, true, `Expected preflight to succeed but got errors: ${JSON.stringify(result.errors)}`)
      assert.equal(result.errors.length, 0)
      assert.equal(result.recoveryCommands.length, 0)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('build-preflight cwd independence & exit codes', () => {
  it('exits non-zero with recovery instructions when invoked on fresh/uninstalled workspace', () => {
    const uninstalledWs = createSyntheticWorkspace('uninstalled-preflight-')
    try {
      const res = spawnSync(process.execPath, [preflightScriptPath], {
        cwd: uninstalledWs.root,
        env: { ...process.env, BUILD_PREFLIGHT_ROOT: uninstalledWs.root },
        encoding: 'utf8',
      })

      assert.equal(res.status, 1, `expected exit code 1 on fresh worktree, got ${res.status}`)
      assert.match(res.stderr, /\[preflight\] FAILED/)
      assert.match(res.stderr, /npx -y pnpm@10\.34\.6 install --frozen-lockfile/)
    } finally {
      fs.rmSync(uninstalledWs.root, { recursive: true, force: true })
    }
  })

  it('exits non-zero identically regardless of invocation cwd', () => {
    const uninstalledWs = createSyntheticWorkspace('uninstalled-preflight-cwd-')
    try {
      // Run from daemon subdirectory inside the synthetic workspace
      const res = spawnSync(process.execPath, [preflightScriptPath], {
        cwd: uninstalledWs.daemonDir,
        env: { ...process.env, BUILD_PREFLIGHT_ROOT: uninstalledWs.root },
        encoding: 'utf8',
      })

      assert.equal(res.status, 1, `expected exit code 1 on fresh worktree from packages/daemon, got ${res.status}`)
      assert.match(res.stderr, /\[preflight\] FAILED/)
      assert.match(res.stderr, /npx -y pnpm@10\.34\.6 install --frozen-lockfile/)
    } finally {
      fs.rmSync(uninstalledWs.root, { recursive: true, force: true })
    }
  })

  it('exits 0 with success message on the installed worktree', () => {
    // Run from root
    const resRoot = spawnSync(process.execPath, [preflightScriptPath], {
      cwd: actualWorktreeRoot,
      encoding: 'utf8',
    })
    assert.equal(resRoot.status, 0, `expected exit code 0 on installed worktree, got ${resRoot.status}`)
    assert.match(resRoot.stdout, /\[preflight\] All build prerequisites verified successfully/)

    // Run from daemon dir
    const resDaemon = spawnSync(process.execPath, [preflightScriptPath], {
      cwd: path.join(actualWorktreeRoot, 'packages/daemon'),
      encoding: 'utf8',
    })
    assert.equal(resDaemon.status, 0, `expected exit code 0 on installed worktree from daemon dir, got ${resDaemon.status}`)
    assert.match(resDaemon.stdout, /\[preflight\] All build prerequisites verified successfully/)
  })

  it('build.mjs exits non-zero before writing any output when prerequisites are missing', () => {
    const uninstalledWs = createSyntheticWorkspace('uninstalled-build-')
    const scratchOut = path.join(tmpdir(), `preflight-scratch-out-${Date.now()}`)
    try {
      const res = spawnSync(process.execPath, [buildScriptPath], {
        cwd: uninstalledWs.root,
        env: { ...process.env, BUILD_PREFLIGHT_ROOT: uninstalledWs.root, JERICO_DAEMON_BUILD_OUT: scratchOut },
        encoding: 'utf8',
      })

      assert.equal(res.status, 1, `expected build.mjs to fail with status 1, got ${res.status}`)
      assert.match(res.stderr, /\[preflight\] FAILED/)
      assert.match(res.stderr, /npx -y pnpm@10\.34\.6 install --frozen-lockfile/)

      // Crucial check: verify that scratchOut directory was NOT created before preflight passed!
      assert.equal(fs.existsSync(scratchOut), false, 'build.mjs must NOT create output directory before preflight passes')
    } finally {
      fs.rmSync(uninstalledWs.root, { recursive: true, force: true })
      fs.rmSync(scratchOut, { recursive: true, force: true })
    }
  })
})
