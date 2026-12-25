// Store manifest rewrite: version mapping, virtualization settings, and the config around it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-ignore -- plain ESM build helper, no declarations
import { MAX_VERSION_TESTED, MIN_VERSION, storeVersion, toStoreManifest } from './lib/msix-manifest.mjs'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('Store version is (major+1).minor.patch.0', () => {
  assert.equal(storeVersion('0.26.70'), '1.26.70.0')
  assert.equal(storeVersion('1.0.0'), '2.0.0.0')
  for (const bad of ['0.26.70-beta.1', '0.26', '0.26.70.0', '65535.0.0', '0.70000.0']) {
    assert.throws(() => storeVersion(bad), bad)
  }
})

/** The manifest electron-builder's own template produces, filled the way AppxTarget fills it. */
function templateManifest(version: string): string {
  const fromDesktop = createRequire(path.join(desktop, 'package.json'))
  const lib = createRequire(fromDesktop.resolve('electron-builder/package.json')).resolve('app-builder-lib/package.json')
  return readFileSync(path.join(path.dirname(lib), 'templates/appx/appxmanifest.xml'), 'utf8')
    .replace(/\$\{(\w+)\}/g, (_m, key: string) => ({
      version: `${version}.0`, description: 'jerico', minVersion: '10.0.14316.0', maxVersionTested: '10.0.14316.0',
    } as Record<string, string>)[key] ?? 'x')
}

test('the rewrite turns the electron-builder template into the Store manifest', () => {
  const out: string = toStoreManifest(templateManifest('0.26.70'), '0.26.70')
  assert.match(out, /\sVersion="1\.26\.70\.0"/)
  assert.match(out, /xmlns:desktop6="http:\/\/schemas\.microsoft\.com\/appx\/manifest\/desktop\/windows10\/6"/)
  assert.match(out, /<desktop6:RegistryWriteVirtualization>disabled<\/desktop6:RegistryWriteVirtualization>/)
  assert.match(out, /<desktop6:FileSystemWriteVirtualization>disabled<\/desktop6:FileSystemWriteVirtualization>\s+<\/Properties>/)
  assert.match(out, /<rescap:Capability Name="runFullTrust"\/>\s+<rescap:Capability Name="unvirtualizedResources"\/>/)
  assert.ok(out.includes(`MinVersion="${MIN_VERSION}"`) && out.includes(`MaxVersionTested="${MAX_VERSION_TESTED}"`))
  assert.doesNotMatch(out, /Description>jerico<|Description="jerico"/)
})

test('a manifest the edits do not fit fails instead of shipping unchanged', () => {
  assert.throws(() => toStoreManifest(templateManifest('0.26.71'), '0.26.70'))
  const once: string = toStoreManifest(templateManifest('0.26.70'), '0.26.70')
  assert.throws(() => toStoreManifest(once, '0.26.70'))
})

test('MSIX config: own assets, disabled startup task, no update feed', () => {
  const config = readFileSync(path.join(desktop, 'electron-builder.msix.yml'), 'utf8')
  assert.match(config, /^publish: null$/m)
  assert.match(config, /identityName: JericoAppnova\.Jerico/)
  assert.match(config, /publisher: CN=F5135595-15A9-4F4C-B0CF-50E5A0140375/)
  assert.match(readFileSync(path.join(desktop, 'msix/extensions.xml'), 'utf8'), /TaskId="JericoStartup" Enabled="false"/)
  // These four names stop electron-builder from adding its sample images.
  const assets = readdirSync(path.join(desktop, 'msix/appx'))
  for (const name of ['StoreLogo.png', 'Square150x150Logo.png', 'Square44x44Logo.png', 'Wide310x150Logo.png']) {
    assert.ok(assets.includes(name), name)
  }
})

// Windows App Certification Kit, "App resources validation".
test('every package image is smaller than 204800 bytes', () => {
  const dir = path.join(desktop, 'msix/appx')
  const names = readdirSync(dir)
  assert.ok(names.length > 0)
  const tooBig = names.map((name) => ({ name, size: statSync(path.join(dir, name)).size })).filter((f) => f.size >= 204_800)
  assert.deepEqual(tooBig, [])
})
