// scripts/verify-win-signature.mjs: mode selection, app-update.yml checks and the sign-log rules run
// on any OS. The electron-updater verifier case needs Windows: it runs the real verifier against a
// scratch copy of the Microsoft-signed cmd.exe, so no certificate has to be trusted or installed.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  checkSignedFile, checkSignLog, checkUnsignedDist, decideMode, hasPublisherName, main,
  parsePublisherNames, parseRequired, verifyDist,
} from './verify-win-signature.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ws = createRequire(import.meta.url)('./win-sign.js')
const scratch = mkdtempSync(path.join(tmpdir(), 'jerico-verify-sig-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

function capture() {
  const out: string[] = []
  const err: string[] = []
  const log = console.log
  const error = console.error
  console.log = (m: string) => { out.push(m) }
  console.error = (m: string) => { err.push(m) }
  return { out, err, restore: () => { console.log = log; console.error = error } }
}

function distWithAppUpdate(name: string, appUpdate: string) {
  const dist = path.join(scratch, name)
  mkdirSync(path.join(dist, 'win-unpacked', 'resources'), { recursive: true })
  writeFileSync(path.join(dist, 'win-unpacked', 'resources', 'app-update.yml'), appUpdate)
  return dist
}

test('WIN_SIGNING_REQUIRED accepts only "true", "false" or empty (case-sensitive)', () => {
  assert.equal(parseRequired(undefined), false)
  assert.equal(parseRequired(''), false)
  assert.equal(parseRequired('false'), false)
  assert.equal(parseRequired('true'), true)
  for (const bad of ['True', 'TRUE', '1', 'yes', 'on', 'False']) {
    assert.throws(() => parseRequired(bad), /must be "true", "false" or empty/, bad)
    assert.throws(() => decideMode({ WIN_SIGNING_REQUIRED: bad }), /must be "true", "false" or empty/, bad)
  }
})

test('mode: unsigned and not required skips; required without signing fails; JERICO_WIN_SIGN=1 verifies', () => {
  assert.equal(decideMode({}), 'skip')
  assert.equal(decideMode({ WIN_SIGNING_REQUIRED: 'false' }), 'skip')
  assert.throws(() => decideMode({ WIN_SIGNING_REQUIRED: 'true' }), /must be signed/)
  assert.equal(decideMode({ JERICO_WIN_SIGN: '1' }), 'verify')
  assert.equal(decideMode({ JERICO_WIN_SIGN: '1', WIN_SIGNING_REQUIRED: 'true' }), 'verify')
  assert.throws(() => decideMode({ JERICO_WIN_SIGN: 'yes' }), /must be "1"/)
  assert.throws(() => decideMode({ JERICO_WIN_SIGN: '1', JERICO_WIN_SIGN_ALLOW_UNTRUSTED: '1', CI: 'true' }), /refused when CI/)
})

test('main: skip prints the agreed line and exits 0; required-but-unsigned exits 1', async () => {
  const dist = distWithAppUpdate('clean', 'owner: o\nrepo: r\nprovider: github\nupdaterCacheDirName: jerico-updater\n')
  const c = capture()
  try {
    assert.equal(await main(['--dist', dist], {}), 0)
    assert.equal(await main(['--dist', path.join(scratch, 'no-such-dist')], {}), 0)
    assert.equal(await main(['--dist', dist], { WIN_SIGNING_REQUIRED: 'true' }), 1)
    assert.equal(await main(['--dist', dist], { WIN_SIGNING_REQUIRED: 'True' }), 1)
  } finally {
    c.restore()
  }
  assert.deepEqual(c.out, ['unsigned build — signature check skipped', 'unsigned build — signature check skipped'])
  assert.match(c.err[0], /must be signed/)
  assert.match(c.err[1], /must be "true", "false" or empty/)
})

test('main: an unsigned build whose app-update.yml carries a publisherName fails', async () => {
  const dist = distWithAppUpdate('stray', 'owner: o\nprovider: github\npublisherName:\n  - CN=Example Ltd\n')
  assert.deepEqual(checkUnsignedDist(path.join(scratch, 'no-such-dist')), [])
  assert.equal(checkUnsignedDist(dist).length, 1)
  const c = capture()
  try {
    assert.equal(await main(['--dist', dist], {}), 1)
  } finally {
    c.restore()
  }
  assert.equal(c.out.length, 0)
  assert.match(c.err[0], /has a publisherName but this build is unsigned/)
})

test('skip mode under CI: a missing app-update.yml fails; outside CI it skips as before', async () => {
  const empty = path.join(scratch, 'ci-empty-dist')
  mkdirSync(empty, { recursive: true })
  const clean = distWithAppUpdate('ci-clean', 'owner: o\nprovider: github\n')
  assert.deepEqual(checkUnsignedDist(empty, {}), [])
  assert.match(checkUnsignedDist(empty, { CI: 'true' })[0], /cannot prove the unsigned build carries no publisherName/)
  assert.deepEqual(checkUnsignedDist(clean, { CI: 'true' }), [])
  // Another win-<arch>-unpacked directory is checked too.
  const arm = distWithAppUpdate('ci-arm', 'owner: o\n')
  mkdirSync(path.join(arm, 'win-arm64-unpacked', 'resources'), { recursive: true })
  writeFileSync(path.join(arm, 'win-arm64-unpacked', 'resources', 'app-update.yml'), 'owner: o\npublisherName: CN=X\n')
  assert.match(checkUnsignedDist(arm, {}).join(' | '), /win-arm64-unpacked.*has a publisherName/)
  const c = capture()
  try {
    assert.equal(await main(['--dist', empty], { CI: 'true' }), 1)
    assert.equal(await main(['--dist', path.join(scratch, 'no-such-dist')], { CI: 'true' }), 1)
    assert.equal(await main(['--dist', empty], {}), 0)
    assert.equal(await main(['--dist', clean], { CI: 'true' }), 0)
  } finally {
    c.restore()
  }
  assert.equal(c.err.length, 2)
  assert.match(c.err[0], /FAIL missing .*app-update\.yml: cannot prove/)
  assert.deepEqual(c.out, ['unsigned build — signature check skipped', 'unsigned build — signature check skipped'])
})

test('verify: JERICO_WIN_PUBLISHER_NAME and app-update.yml publisherName are compared trimmed', async () => {
  const dist = distWithAppUpdate('trim', 'owner: o\npublisherName:\n  - "CN=Example Ltd "\n')
  writeFileSync(path.join(dist, 'latest.yml'), 'version: 1.0.0\npath: missing-setup.exe\n')
  const notContained = (ps: string[]) => ps.filter((p) => /does not contain JERICO_WIN_PUBLISHER_NAME/.test(p))
  const quiet = () => {}
  assert.deepEqual(notContained(await verifyDist(dist, { JERICO_WIN_PUBLISHER_NAME: ' CN=Example Ltd' }, quiet)), [])
  assert.deepEqual(notContained(await verifyDist(dist, { JERICO_WIN_PUBLISHER_NAME: 'CN=Example Ltd' }, quiet)), [])
  assert.equal(notContained(await verifyDist(dist, { JERICO_WIN_PUBLISHER_NAME: 'CN=Example  Ltd' }, quiet)).length, 1)
})

test('hasPublisherName: key detection without a YAML parser', () => {
  assert.equal(hasPublisherName('owner: o\nrepo: r\n'), false)
  assert.equal(hasPublisherName('owner: o\npublisherName: Example\n'), true)
  assert.equal(hasPublisherName('owner: o\r\npublisherName:\r\n  - CN=X\r\n'), true)
  assert.equal(hasPublisherName('owner: notpublisherName: x\n'), false)
})

test('skip mode loads no dependencies: electron-updater, js-yaml and win-sign.js stay unloaded', () => {
  const script = [
    "import { createRequire } from 'node:module'",
    `const m = await import(${JSON.stringify(new URL('./verify-win-signature.mjs', import.meta.url).href)})`,
    "const code = await m.main(['--dist', process.argv[1]], {})",
    'const cache = Object.keys(createRequire(import.meta.url).cache)',
    "console.log(JSON.stringify({ code, loaded: cache.filter((k) => /electron-updater|js-yaml|win-sign/.test(k)) }))",
  ].join('\n')
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script, path.join(scratch, 'no-such-dist')], {
    encoding: 'utf8', cwd: HERE, env: { ...process.env, JERICO_WIN_SIGN: '', WIN_SIGNING_REQUIRED: '' },
  })
  assert.equal(r.status, 0, r.stderr)
  const last = JSON.parse(r.stdout.trim().split(/\r?\n/).pop() as string)
  assert.deepEqual(last, { code: 0, loaded: [] })
})

test('main: signing enabled against an empty dist fails (missing files)', async () => {
  const c = capture()
  try {
    assert.equal(await main(['--dist', scratch], { JERICO_WIN_SIGN: '1' }), 1)
  } finally {
    c.restore()
  }
  assert.match(c.err.join('\n'), /missing .*app-update\.yml/)
})

test('parsePublisherNames: absent, scalar, list', () => {
  assert.deepEqual(parsePublisherNames('owner: o\nrepo: r\nprovider: github\n'), [])
  assert.deepEqual(parsePublisherNames('provider: github\npublisherName:\n  - CN=Example Ltd, O=Example Ltd, C=EE\n'), ['CN=Example Ltd, O=Example Ltd, C=EE'])
  assert.deepEqual(parsePublisherNames("provider: github\npublisherName: 'Example Ltd'\n"), ['Example Ltd'])
  assert.deepEqual(parsePublisherNames('publisherName:\n  - Old Name\n  - New Name\n'), ['Old Name', 'New Name'])
})

const entry = (role: string, sha256: string, signedAt: string, version = '1.2.3') => ({ role, sha256, signedAt, version })
const hashes = { app: 'A', installer: 'I', daemon: 'D' }

test('sign log: all four roles of this build pass', () => {
  const log = [
    entry('daemon', 'D', '2026-11-10T10:00:00.000Z'),
    entry('app', 'A', '2026-11-10T10:05:00.000Z'),
    entry('elevate', 'E', '2026-11-10T10:05:30.000Z'),
    entry('uninstaller', 'U', '2026-11-10T10:06:00.000Z'),
    entry('installer', 'I', '2026-11-10T10:07:00.000Z'),
  ]
  assert.deepEqual(checkSignLog(log, { version: '1.2.3', hashes }), [])
})

test('sign log: missing roles, stale hashes, other versions and a stale uninstaller all fail', () => {
  assert.equal(checkSignLog({} as unknown as unknown[], { version: '1.2.3', hashes })[0], 'win-sign-log.json is not a JSON array')
  const missing = checkSignLog([entry('app', 'A', '2026-11-10T10:05:00.000Z')], { version: '1.2.3', hashes })
  assert.ok(missing.some((p) => /no installer entry/.test(p)))
  assert.ok(missing.some((p) => /no daemon entry/.test(p)))
  assert.ok(missing.some((p) => /no uninstaller entry/.test(p)))

  const stale = checkSignLog([
    entry('daemon', 'D', '2026-11-10T10:00:00.000Z'),
    entry('app', 'OLD', '2026-11-10T10:05:00.000Z'),
    entry('uninstaller', 'U', '2026-11-10T10:06:00.000Z'),
    entry('installer', 'I', '2026-11-10T10:07:00.000Z'),
  ], { version: '1.2.3', hashes })
  assert.ok(stale.some((p) => /no app entry .* sha256 matches/.test(p)))

  const otherVersion = checkSignLog([
    entry('daemon', 'D', '2026-11-10T10:00:00.000Z', '1.2.2'),
    entry('app', 'A', '2026-11-10T10:05:00.000Z'),
    entry('uninstaller', 'U', '2026-11-10T10:06:00.000Z'),
    entry('installer', 'I', '2026-11-10T10:07:00.000Z'),
  ], { version: '1.2.3', hashes })
  assert.ok(otherVersion.some((p) => /no daemon entry/.test(p)))

  const oldUninstaller = checkSignLog([
    entry('uninstaller', 'U', '2026-11-09T09:00:00.000Z'),
    entry('daemon', 'D', '2026-11-10T10:00:00.000Z'),
    entry('app', 'A', '2026-11-10T10:05:00.000Z'),
    entry('installer', 'I', '2026-11-10T10:07:00.000Z'),
  ], { version: '1.2.3', hashes })
  assert.ok(oldUninstaller.some((p) => /uninstaller entry is not from this build/.test(p)))
})

// Built from a char code so the expected value cannot be altered by how this file is decoded.
const U_UML = String.fromCharCode(0xdc)
const NON_ASCII = `CN=Example O${U_UML}, O=Example O${U_UML}, C=EE`

function fakeFileDeps(sig: Record<string, unknown>, updaterResult: string | null = null) {
  const calls: string[] = []
  return {
    calls,
    deps: {
      readSignature: () => sig,
      verifyWithUpdater: async () => { calls.push('updater'); return updaterResult },
      matchesPublisher: (s: string, n: string) => (ws.matchesPublisher(s, n) as boolean),
    },
  }
}

test('checkSignedFile: the subject is checked even when electron-updater accepts (it accepts on PowerShell errors)', async () => {
  const wrongSubject = fakeFileDeps({ Status: 'Valid', Subject: 'CN=Someone Else, C=EE', HasTimestamp: true }, null)
  const r = await checkSignedFile('app', 'C:/d/jerico.exe', ['CN=Example Ltd, C=EE'], { allowUntrusted: false }, wrongSubject.deps)
  assert.equal(wrongSubject.calls.length, 1)
  assert.ok(r.problems.some((p) => /matches no publisherName/.test(p)), JSON.stringify(r.problems))

  const ok = fakeFileDeps({ Status: 'Valid', Subject: 'CN=Example Ltd, O=Example Ltd, L=Tallinn, C=EE', HasTimestamp: true }, null)
  assert.deepEqual((await checkSignedFile('app', 'C:/d/jerico.exe', ['CN=Example Ltd, C=EE'], { allowUntrusted: false }, ok.deps)).problems, [])

  const rejected = fakeFileDeps({ Status: 'Valid', Subject: 'CN=Example Ltd, C=EE', HasTimestamp: true }, 'publisherNames: …\nraw info')
  assert.ok((await checkSignedFile('app', 'f', ['CN=Example Ltd, C=EE'], { allowUntrusted: false }, rejected.deps)).problems.some((p) => /electron-updater would reject/.test(p)))
})

test('checkSignedFile: status, timestamp, untrusted mode, non-ASCII subjects', async () => {
  const notSigned = fakeFileDeps({ Status: 'NotSigned', Subject: null, HasTimestamp: false })
  const r = await checkSignedFile('installer', 'f', ['X'], { allowUntrusted: false }, notSigned.deps)
  assert.ok(r.problems.some((p) => /status NotSigned/.test(p)))
  assert.ok(r.problems.some((p) => /not timestamped/.test(p)))

  const untrusted = fakeFileDeps({ Status: 'UnknownError', Subject: NON_ASCII, HasTimestamp: true })
  assert.deepEqual((await checkSignedFile('app', 'f', [NON_ASCII], { allowUntrusted: true }, untrusted.deps)).problems, [])
  assert.equal(untrusted.calls.length, 0, 'updater check skipped in untrusted mode')
  assert.ok((await checkSignedFile('app', 'f', [NON_ASCII], { allowUntrusted: false }, untrusted.deps)).problems.some((p) => /status UnknownError/.test(p)))

  const folded = fakeFileDeps({ Status: 'Valid', Subject: NON_ASCII, HasTimestamp: true })
  assert.ok((await checkSignedFile('app', 'f', ['CN=Example OU, O=Example OU, C=EE'], { allowUntrusted: false }, folded.deps)).problems.some((p) => /matches no publisherName/.test(p)))
})
