// Builds the Microsoft Store package (pnpm package:msix, after electron-vite build).
//
//   1. electron-builder packs an appx from electron-builder.msix.yml
//   2. that appx is unpacked, its manifest rewritten (scripts/lib/msix-manifest.mjs)
//   3. resources.pri is rebuilt as one file, and it is packed again with the Windows SDK makeappx
//
// Two passes because electron-builder 24 bundles makeappx 10.0.17763.1, which rejects the
// desktop6 virtualization elements. The newer tool comes from the official NuGet package, pinned by
// hash, into the gitignored .msix-sdk folder; nothing is installed. The result is unsigned: the
// Store signs it. Nothing here installs, registers or launches the package.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { storeVersion, toStoreManifest } from './lib/msix-manifest.mjs'
import { checkDaemonProvenance } from './lib/msix-daemon-provenance.mjs'

export const SDK = {
  version: '10.0.26100.9457',
  sha256: '4c2e0d85f3490e7f7c065c35b4c47fe913b1bc9627e9711ae349b2cdc7edc791',
  binDir: 'bin/10.0.26100.0/x64',
}
SDK.url = `https://api.nuget.org/v3-flatcontainer/microsoft.windows.sdk.buildtools/${SDK.version}/microsoft.windows.sdk.buildtools.${SDK.version}.nupkg`

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

function run(file, args) {
  console.log(`> ${path.basename(file)} ${args.join(' ')}`)
  const result = spawnSync(file, args, { cwd: desktop, stdio: 'inherit', windowsHide: true })
  if (result.status !== 0) throw new Error(`${path.basename(file)} exited ${result.status ?? result.error?.message}`)
}

/** Download (once), verify and extract the SDK build tools. Returns the x64 tool folder. */
export async function ensureSdk() {
  const root = path.join(desktop, '.msix-sdk', SDK.version)
  const nupkg = path.join(root, 'download', 'buildtools.nupkg')
  const tools = path.join(root, 'extracted')
  if (!existsSync(nupkg)) {
    mkdirSync(path.dirname(nupkg), { recursive: true })
    console.log(`downloading ${SDK.url}`)
    const response = await fetch(SDK.url)
    if (!response.ok) throw new Error(`SDK download failed: HTTP ${response.status}`)
    writeFileSync(`${nupkg}.part`, Buffer.from(await response.arrayBuffer()))
    renameSync(`${nupkg}.part`, nupkg)
  }
  const actual = sha256(nupkg)
  if (actual !== SDK.sha256) throw new Error(`SDK package hash mismatch: ${actual} (expected ${SDK.sha256}) at ${nupkg}`)
  // Re-extracted every run, from the verified archive, so a changed tool never survives.
  mkdirSync(tools, { recursive: true })
  run(path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', nupkg, '-C', tools, SDK.binDir])
  return path.join(tools, ...SDK.binDir.split('/'))
}

/**
 * electron-builder's priconfig splits scale-200/400 images into resources.scale-*.pri files, which
 * Windows loads only from resource packages in a bundle. This is a single package, so the index is
 * rebuilt with every image in resources.pri.
 */
function rebuildResourceIndex(makepri, layout, workDir) {
  for (const name of readdirSync(layout)) {
    if (/^resources(\..+)?\.pri$/.test(name)) unlinkSync(path.join(layout, name))
  }
  const root = path.join(workDir, 'root')
  cpSync(path.join(layout, 'assets'), path.join(root, 'assets'), { recursive: true })
  const config = path.join(workDir, 'priconfig.xml')
  run(makepri, ['createconfig', '/o', '/cf', config, '/dq', 'en-US', '/pv', '10.0.0'])
  writeFileSync(config, readFileSync(config, 'utf8').replace(/\s*<packaging>[\s\S]*?<\/packaging>/, ''))
  run(makepri, ['new', '/o', '/pr', root, '/cf', config, '/mn', path.join(layout, 'AppxManifest.xml'),
    '/of', path.join(layout, 'resources.pri')])
}

async function main() {
  if (process.platform !== 'win32') throw new Error('the Store package is built on Windows only')
  const { version } = JSON.parse(readFileSync(path.join(desktop, 'package.json'), 'utf8'))
  const target = storeVersion(version)

  const daemon = path.join(desktop, 'resources', 'bridge-agent.exe')
  checkDaemonProvenance({ daemon, version, root: path.resolve(desktop, '../..') })

  const tools = await ensureSdk()
  const makeappx = path.join(tools, 'makeappx.exe')

  const outDir = path.join(desktop, 'dist-store')
  const builderCli = createRequire(path.join(desktop, 'package.json')).resolve('electron-builder/cli.js')
  run(process.execPath, [builderCli, '--config', 'electron-builder.msix.yml', '--win', 'appx', '--x64',
    '--publish', 'never', '-c.extraMetadata.name=jerico'])
  const intermediate = path.join(outDir, 'intermediate-do-not-upload.appx')

  // A fresh folder per run: nothing is deleted recursively, and no stale file can slip into a package.
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  const layout = path.join(outDir, `layout-${stamp}`)
  run(makeappx, ['unpack', '/p', intermediate, '/d', layout, '/nv'])
  // pack regenerates these two; they are not payload.
  for (const name of ['AppxBlockMap.xml', '[Content_Types].xml']) {
    const file = path.join(layout, name)
    if (existsSync(file)) unlinkSync(file)
  }
  const manifest = path.join(layout, 'AppxManifest.xml')
  writeFileSync(manifest, toStoreManifest(readFileSync(manifest, 'utf8'), version))
  rebuildResourceIndex(path.join(tools, 'makepri.exe'), layout, path.join(outDir, `pri-${stamp}`))

  if (sha256(daemon) !== sha256(path.join(layout, 'app', 'resources', 'bridge-agent.exe'))) {
    throw new Error('staged and unpacked daemon hashes differ')
  }

  const artifact = path.join(outDir, `jerico-${target}-x64.appx`)
  run(makeappx, ['pack', '/o', '/d', layout, '/p', artifact])
  unlinkSync(intermediate)
  console.log(`\nStore package: ${artifact}\n  app ${version}, manifest ${target}\n  sha256 ${sha256(artifact)}\n  layout ${layout}`)
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err.message); process.exit(1) })
}
