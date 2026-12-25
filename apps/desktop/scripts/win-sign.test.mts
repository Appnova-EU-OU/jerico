// scripts/win-sign.js: the electron-builder win.sign hook. Every case runs on any OS: platform,
// env and every side effect (signtool, PowerShell, the log file) are injected, and nothing is spawned.
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ws = require('./win-sign.js')

const SIGNTOOL = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin\\10.0.26100.0\\x64\\signtool.exe'
const VENDORED = 'C:\\Users\\user\\AppData\\Local\\electron-builder\\Cache\\winCodeSign\\winCodeSign-2.6.0\\windows-10\\x64\\signtool.exe'
const THUMB = 'A1B2C3D4E5F60718293A4B5C6D7E8F9012345678'
const SUBJECT = 'CN=Example Ltd, O=Example Ltd, L=Tallinn, C=EE'
const APP = 'C:\\build dir\\apps\\desktop\\dist\\win-unpacked\\jerico.exe'
const INSTALLER = 'C:\\build dir\\apps\\desktop\\dist\\jerico-Setup-1.2.3.exe'
const UNINSTALLER = 'C:\\build dir\\apps\\desktop\\dist\\__uninstaller-nsis-jerico.exe'
const DAEMON = 'C:\\build dir\\packages\\daemon\\dist\\bin\\bridge-agent-win-x64.exe'

const PUB = 'CN=Example Ltd, O=Example Ltd, C=EE'
// What electron-builder passes the hook: the file, the hash pass and the resolved win options.
const job = (p: string, hash = 'sha256', options: Record<string, unknown> = { publisherName: [PUB] }) => ({ path: p, hash, options })
const unsignedJob = (p: string) => ({ path: p, hash: 'sha256', options: {} })

const storeEnv = (over: Record<string, string> = {}) => ({
  JERICO_WIN_SIGN: '1',
  JERICO_WIN_SIGN_PROVIDER: 'store',
  JERICO_SIGNTOOL: SIGNTOOL,
  JERICO_WIN_CERT_SHA1: THUMB,
  JERICO_WIN_PUBLISHER_NAME: PUB,
  JERICO_WIN_SIGN_LOG: 'C:\\logs\\win-sign-log.json',
  ...over,
})

const azureEnv = (over: Record<string, string> = {}) => ({
  JERICO_WIN_SIGN: '1',
  JERICO_WIN_SIGN_PROVIDER: 'azure',
  JERICO_SIGNTOOL: SIGNTOOL,
  JERICO_AZURE_DLIB: 'C:\\tools\\artifact signing\\Azure.CodeSigning.Dlib.dll',
  JERICO_AZURE_METADATA: 'C:\\tools\\artifact signing\\metadata.json',
  JERICO_WIN_PUBLISHER_NAME: PUB,
  JERICO_WIN_SIGN_LOG: 'C:\\logs\\win-sign-log.json',
  ...over,
})

type Call = { cmd: string; args: string[] }

function fakeDeps(env: Record<string, string | undefined>, over: Record<string, unknown> = {}) {
  const calls: Call[] = []
  const logs: string[] = []
  const entries: Array<Record<string, unknown>> = []
  const sleeps: number[] = []
  const signResults: Array<{ status: number; stdout?: string; stderr?: string }> = []
  const deps = {
    platform: 'win32',
    env,
    log: (m: string) => logs.push(m),
    exec: (cmd: string, args: string[]) => {
      calls.push({ cmd, args })
      if (args[0] === 'sign') {
        const r = signResults.shift() ?? { status: 0 }
        return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
      }
      return { status: 0, stdout: 'Successfully verified', stderr: '' }
    },
    sleep: async (ms: number) => { sleeps.push(ms) },
    exists: () => true,
    fileVersion: () => '10.0.26100.1742',
    readSignature: () => ({ Status: 'Valid', Subject: SUBJECT, HasTimestamp: true }),
    sha256: (p: string) => `hash-of-${p}`,
    appendLog: (_p: string, e: Record<string, unknown>) => { entries.push(e) },
    now: () => '2026-11-10T00:00:00.000Z',
    version: () => '1.2.3',
    ...over,
  }
  return { deps, calls, logs, entries, sleeps, signResults }
}

beforeEach(() => ws._resetForTests())

test('no JERICO_WIN_SIGN: no-op, says "unsigned build", spawns nothing', async () => {
  const f = fakeDeps({})
  await ws.sign(unsignedJob(APP), null, f.deps)
  await ws.sign(unsignedJob(INSTALLER), null, f.deps)
  assert.equal(f.calls.length, 0)
  assert.equal(f.entries.length, 0)
  assert.deepEqual(f.logs, ['[win-sign] unsigned build (JERICO_WIN_SIGN not set)'])
})

test('non-win32: no-op even when signing is configured', async () => {
  const f = fakeDeps(storeEnv(), { platform: 'darwin' })
  await ws.sign(job(APP, 'sha256'), null, f.deps)
  assert.equal(f.calls.length, 0)
  assert.match(f.logs[0], /unsigned build \(platform darwin\)/)
})

test('JERICO_WIN_SIGN=1 with incomplete env throws and names what is missing', async () => {
  for (const drop of ['JERICO_WIN_SIGN_PROVIDER', 'JERICO_SIGNTOOL', 'JERICO_WIN_PUBLISHER_NAME', 'JERICO_WIN_CERT_SHA1']) {
    const env: Record<string, string> = storeEnv()
    delete env[drop]
    const f = fakeDeps(env)
    await assert.rejects(ws.sign(job(APP, 'sha256'), null, f.deps), new RegExp(drop))
    assert.equal(f.calls.length, 0)
  }
  for (const drop of ['JERICO_AZURE_DLIB', 'JERICO_AZURE_METADATA']) {
    const env: Record<string, string> = azureEnv()
    delete env[drop]
    await assert.rejects(ws.sign(job(APP, 'sha256'), null, fakeDeps(env).deps), new RegExp(drop))
  }
})

test('malformed values throw: flag, provider, thumbprint, TSA', () => {
  assert.throws(() => ws.resolveConfig(storeEnv({ JERICO_WIN_SIGN: 'true' }), 'win32'), /must be "1" or unset/)
  assert.throws(() => ws.resolveConfig(storeEnv({ JERICO_WIN_SIGN_PROVIDER: 'pfx' }), 'win32'), /one of azure, store/)
  assert.throws(() => ws.resolveConfig(storeEnv({ JERICO_WIN_CERT_SHA1: 'abc' }), 'win32'), /40-character hex/)
  assert.throws(() => ws.resolveConfig(storeEnv({ JERICO_WIN_TSA: 'timestamp.example' }), 'win32'), /not an http/)
})

test('CSC_LINK or WIN_CSC_LINK on Windows throws, signed or not', async () => {
  for (const name of ['CSC_LINK', 'WIN_CSC_LINK']) {
    await assert.rejects(ws.sign(job(APP, 'sha256'), null, fakeDeps(storeEnv({ [name]: 'base64p12' })).deps), /CSC_LINK/)
    await assert.rejects(ws.sign(job(APP, 'sha256'), null, fakeDeps({ [name]: 'base64p12' }).deps), /CSC_LINK/)
  }
  // The macOS build is no concern of this hook.
  assert.equal(ws.resolveConfig({ CSC_LINK: 'x' }, 'darwin').enabled, false)
})

test('sha1 pass is skipped; sha256 pass signs', async () => {
  const f = fakeDeps(storeEnv())
  await ws.sign(job(APP, 'sha1'), null, f.deps)
  assert.equal(f.calls.length, 0)
  await ws.sign(job(APP, 'sha256'), null, f.deps)
  assert.deepEqual(f.calls.map((c) => c.args[0]), ['sign', 'verify'])
})

test('store argv: SHA-256, thumbprint, RFC 3161 timestamp, path with spaces as one element', () => {
  const cfg = ws.resolveConfig(storeEnv(), 'win32')
  assert.deepEqual(ws.buildSignArgs(cfg, APP), [
    'sign', '/v', '/fd', 'SHA256', '/tr', 'http://timestamp.digicert.com', '/td', 'SHA256', '/sha1', THUMB, APP,
  ])
  const custom = ws.resolveConfig(storeEnv({ JERICO_WIN_TSA: 'http://ts.example.test/rfc3161' }), 'win32')
  assert.equal(ws.buildSignArgs(custom, APP)[5], 'http://ts.example.test/rfc3161')
})

test('azure argv: dlib + metadata + Microsoft timestamp, paths with spaces unquoted', () => {
  const cfg = ws.resolveConfig(azureEnv(), 'win32')
  assert.deepEqual(ws.buildSignArgs(cfg, INSTALLER), [
    'sign', '/v', '/fd', 'SHA256', '/tr', 'http://timestamp.acs.microsoft.com', '/td', 'SHA256',
    '/dlib', 'C:\\tools\\artifact signing\\Azure.CodeSigning.Dlib.dll',
    '/dmdf', 'C:\\tools\\artifact signing\\metadata.json',
    INSTALLER,
  ])
  assert.ok(!ws.buildSignArgs(cfg, INSTALLER).some((a: string) => a.startsWith('"')), 'no pre-quoted argv')
})

test('azure refuses the vendored winCodeSign signtool and anything older than the minimum', async () => {
  await assert.rejects(
    ws.sign(job(APP, 'sha256'), null, fakeDeps(azureEnv({ JERICO_SIGNTOOL: VENDORED })).deps),
    /vendored signtool/,
  )
  ws._resetForTests()
  await assert.rejects(
    ws.sign(job(APP, 'sha256'), null, fakeDeps(azureEnv(), { fileVersion: () => '10.0.17763.1' }).deps),
    /older than 10\.0\.22621\.755/,
  )
  ws._resetForTests()
  const ok = fakeDeps(azureEnv(), { fileVersion: () => '10.0.22621.755', readSignature: () => ({ Status: 'Valid', Subject: SUBJECT, HasTimestamp: true }) })
  await ws.sign(job(APP, 'sha256'), null, ok.deps)
  assert.equal(ok.entries.length, 1)
})

test('store mode accepts the vendored signtool (local self-signed tests)', async () => {
  const f = fakeDeps(storeEnv({ JERICO_SIGNTOOL: VENDORED }))
  await ws.sign(job(APP, 'sha256'), null, f.deps)
  assert.equal(f.calls[0].cmd, VENDORED)
})

test('relative or missing signtool throws', async () => {
  await assert.rejects(ws.sign(job(APP, 'sha256'), null, fakeDeps(storeEnv({ JERICO_SIGNTOOL: 'signtool.exe' })).deps), /absolute path/)
  ws._resetForTests()
  await assert.rejects(ws.sign(job(APP, 'sha256'), null, fakeDeps(storeEnv(), { exists: (p: string) => p !== SIGNTOOL }).deps), /does not exist/)
})

test('ALLOW_UNTRUSTED is refused under CI and honoured locally', async () => {
  assert.throws(() => ws.resolveConfig(storeEnv({ JERICO_WIN_SIGN_ALLOW_UNTRUSTED: '1', CI: 'true' }), 'win32'), /refused when CI is set/)
  const untrusted = { readSignature: () => ({ Status: 'UnknownError', Subject: SUBJECT, HasTimestamp: true }) }
  const strict = fakeDeps(storeEnv(), { ...untrusted, exec: (c: string, a: string[]) => ({ status: a[0] === 'verify' ? 1 : 0, stdout: '', stderr: 'root not trusted' }) })
  await assert.rejects(ws.sign(job(APP, 'sha256'), null, strict.deps), /verify \/pa failed/)
  ws._resetForTests()
  const local = fakeDeps(storeEnv({ JERICO_WIN_SIGN_ALLOW_UNTRUSTED: '1' }), { ...untrusted, exec: (c: string, a: string[]) => ({ status: a[0] === 'verify' ? 1 : 0, stdout: '', stderr: '' }) })
  await ws.sign(job(APP, 'sha256'), null, local.deps)
  assert.equal(local.entries[0].trusted, false)
  assert.ok(local.logs.some((l) => /chain not trusted/.test(l)))
})

test('retries timestamp/network failures up to 3 attempts, then throws', async () => {
  const f = fakeDeps(storeEnv())
  f.signResults.push(
    { status: 1, stderr: 'SignTool Error: The specified timestamp server either could not be reached' },
    { status: 1, stderr: 'SignTool Error: The specified timestamp server either could not be reached' },
  )
  await ws.sign(job(APP, 'sha256'), null, f.deps)
  assert.equal(f.calls.filter((c) => c.args[0] === 'sign').length, 3)
  assert.deepEqual(f.sleeps, [5000, 10000])

  ws._resetForTests()
  const g = fakeDeps(storeEnv())
  for (let i = 0; i < 3; i++) g.signResults.push({ status: 1, stderr: 'timestamp server could not be reached' })
  await assert.rejects(ws.sign(job(APP, 'sha256'), null, g.deps), /attempt 3\/3/)
  assert.equal(g.calls.filter((c) => c.args[0] === 'sign').length, ws.MAX_ATTEMPTS)
  assert.equal(g.entries.length, 0)
})

test('a non-retryable signtool failure throws at once', async () => {
  const f = fakeDeps(storeEnv())
  f.signResults.push({ status: 1, stderr: 'SignTool Error: No certificates were found that met all the given criteria.' })
  await assert.rejects(ws.sign(job(APP, 'sha256'), null, f.deps), /attempt 1\/3[\s\S]*No certificates/)
  assert.equal(f.sleeps.length, 0)
})

test('post-sign checks: wrong subject, no timestamp, NotSigned all throw', async () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ Status: 'Valid', Subject: 'CN=Someone Else, O=Someone Else, C=EE', HasTimestamp: true }, /does not match JERICO_WIN_PUBLISHER_NAME/],
    [{ Status: 'Valid', Subject: SUBJECT, HasTimestamp: false }, /not timestamped/],
    [{ Status: 'NotSigned', Subject: null, HasTimestamp: false }, /no valid signature/],
    [{ Status: 'HashMismatch', Subject: SUBJECT, HasTimestamp: true }, /no valid signature/],
  ]
  for (const [sig, re] of cases) {
    ws._resetForTests()
    await assert.rejects(ws.sign(job(APP, 'sha256'), null, fakeDeps(storeEnv(), { readSignature: () => sig }).deps), re)
  }
})

test('sign log records each role with hash and version', async () => {
  const f = fakeDeps(storeEnv())
  for (const p of [APP, UNINSTALLER, INSTALLER]) await ws.sign(job(p, 'sha256'), null, f.deps)
  await ws.cli([DAEMON], f.deps)
  assert.deepEqual(f.entries.map((e) => e.role), ['app', 'uninstaller', 'installer', 'daemon'])
  assert.equal(f.entries[0].sha256, `hash-of-${APP}`)
  assert.equal(f.entries[0].version, '1.2.3')
  assert.equal(f.entries[0].subject, SUBJECT)
  assert.equal(f.entries[0].trusted, true)
})

test('roleFor classifies electron-builder paths', () => {
  assert.equal(ws.roleFor(APP), 'app')
  assert.equal(ws.roleFor(INSTALLER), 'installer')
  assert.equal(ws.roleFor(UNINSTALLER), 'uninstaller')
  assert.equal(ws.roleFor(DAEMON), 'daemon')
  assert.equal(ws.roleFor('C:\\x\\win-unpacked\\resources\\bridge-agent.exe'), 'daemon')
  assert.equal(ws.roleFor('C:\\x\\win-unpacked\\resources\\elevate.exe'), 'elevate')
  assert.equal(ws.roleFor('C:\\x\\something.exe'), 'other')
})

test('CLI: unsigned build returns false; --role overrides; bad usage throws', async () => {
  assert.equal(await ws.cli([DAEMON], fakeDeps({}).deps), false)
  const f = fakeDeps(storeEnv())
  assert.equal(await ws.cli([DAEMON, '--role', 'daemon'], f.deps), true)
  assert.equal(f.entries[0].role, 'daemon')
  await assert.rejects(ws.cli([], fakeDeps(storeEnv()).deps), /usage/)
})

test('secrets never reach logs or error messages', async () => {
  const secret = 'S3cr3t-client-value'
  const env = storeEnv({ AZURE_CLIENT_SECRET: secret, JERICO_PFX_PASSWORD: 'hunter2-pass' })
  const f = fakeDeps(env)
  f.signResults.push({ status: 1, stderr: `SignTool Error: bad thing with ${secret} and hunter2-pass` })
  const err = await ws.sign(job(APP, 'sha256'), null, f.deps).then(() => null, (e: Error) => e)
  assert.ok(err)
  assert.ok(!err!.message.includes(secret) && !err!.message.includes('hunter2-pass'), err!.message)
  assert.match(err!.message, /\*\*\*/)
  ws._resetForTests()
  const g = fakeDeps(env)
  await ws.sign(job(APP, 'sha256'), null, g.deps)
  const all = g.logs.join('\n') + JSON.stringify(g.entries)
  assert.ok(!all.includes(secret))
  assert.ok(!g.logs.some((l) => l.includes(THUMB)), 'argv (thumbprint) is not logged')
})

test('matchesPublisher mirrors electron-updater: DN subset or CN', () => {
  assert.ok(ws.matchesPublisher(SUBJECT, 'Example Ltd'))
  assert.ok(ws.matchesPublisher(SUBJECT, 'CN=Example Ltd, O=Example Ltd, C=EE'))
  assert.ok(!ws.matchesPublisher(SUBJECT, 'CN=Example Ltd, L=Tartu'))
  assert.ok(!ws.matchesPublisher(SUBJECT, 'Example'))
  assert.ok(ws.matchesPublisher('CN="Example, Inc", O="Example, Inc", C=US', 'Example, Inc'))
  assert.ok(ws.matchesPublisher('CN="Example, Inc", O="Example, Inc", C=US', 'CN="Example, Inc", C=US'))
})

test('compareVersions', () => {
  assert.equal(ws.compareVersions('10.0.17763.1', ws.MIN_AZURE_SIGNTOOL), -1)
  assert.equal(ws.compareVersions('10.0.22621.755', ws.MIN_AZURE_SIGNTOOL), 0)
  assert.equal(ws.compareVersions('10.0.26100.1', ws.MIN_AZURE_SIGNTOOL), 1)
})

// ── review fixes, round 1 ─────────────────────────────────────────────────────

// "CN=Example O<U+00DC>, O=Example O<U+00DC>, C=EE", built from a char code so the expected value
// cannot be altered by how this file is saved or decoded.
const U_UML = String.fromCharCode(0xdc)
const NON_ASCII = `CN=Example O${U_UML}, O=Example O${U_UML}, C=EE`
test('injected deps: a non-ASCII signer and publisherName sign; an ASCII-folded name does not match', async () => {
  const env = storeEnv({ JERICO_WIN_PUBLISHER_NAME: NON_ASCII })
  const sig = () => ({ Status: 'Valid', Subject: `${NON_ASCII.replace(', C=EE', '')}, L=Tallinn, C=EE`, HasTimestamp: true })
  const f = fakeDeps(env, { readSignature: sig })
  await ws.sign(job(APP, 'sha256', { publisherName: NON_ASCII }), null, f.deps)
  assert.equal(f.entries.length, 1)
  ws._resetForTests()
  const g = fakeDeps(storeEnv({ JERICO_WIN_PUBLISHER_NAME: 'CN=Example OU, O=Example OU, C=EE' }), { readSignature: sig })
  await assert.rejects(ws.sign(job(APP, 'sha256', { publisherName: 'CN=Example OU, O=Example OU, C=EE' }), null, g.deps), /does not match/)
})

test('unsigned build: a certificate electron-builder resolved (cscInfo) throws', async () => {
  const f = fakeDeps({})
  await assert.rejects(ws.sign({ path: APP, hash: 'sha256', options: {}, cscInfo: { file: 'C:/certs/x.p12' } }, null, f.deps), /cscInfo/)
  assert.equal(f.calls.length, 0)
})

test('unsigned build: win.publisherName or certificate options throw', async () => {
  await assert.rejects(ws.sign({ path: APP, hash: 'sha256', options: { publisherName: 'Example Ltd' } }, null, fakeDeps({}).deps), /win\.publisherName is set .* unsigned build/)
  await assert.rejects(ws.sign({ path: APP, hash: 'sha256', options: { publisherName: ['A', 'B'] } }, null, fakeDeps({}).deps), /unsigned build/)
  for (const key of ['certificateFile', 'certificateSubjectName', 'certificateSha1', 'cscLink']) {
    await assert.rejects(ws.sign({ path: APP, hash: 'sha256', options: { [key]: 'x' } }, null, fakeDeps({}).deps), new RegExp(`win\\.${key}`))
  }
  // Empty / null options are fine; so is the CLI path, which has no builder configuration.
  await ws.sign({ path: APP, hash: 'sha256', options: { publisherName: null } }, null, fakeDeps({}).deps)
  assert.equal(await ws.cli([DAEMON], fakeDeps({}).deps), false)
})

test('signed build: win.publisherName must include JERICO_WIN_PUBLISHER_NAME; arrays (transition) are fine', async () => {
  await assert.rejects(ws.sign(job(APP, 'sha256', {}), null, fakeDeps(storeEnv()).deps), /does not include JERICO_WIN_PUBLISHER_NAME/)
  ws._resetForTests()
  await assert.rejects(ws.sign(job(APP, 'sha256', { publisherName: 'CN=Other, C=EE' }), null, fakeDeps(storeEnv()).deps), /does not include/)
  ws._resetForTests()
  const f = fakeDeps(storeEnv())
  await ws.sign(job(APP, 'sha256', { publisherName: [PUB, 'CN=Next Org, O=Next Org, C=EE'] }), null, f.deps)
  assert.equal(f.entries.length, 1)
  ws._resetForTests()
  await assert.rejects(ws.sign({ path: APP, hash: 'sha256', options: { publisherName: [PUB] }, cscInfo: { thumbprint: 'X' } }, null, fakeDeps(storeEnv()).deps), /cscInfo/)
})

test('signed build: publisherName is compared trimmed on both sides; content is not', async () => {
  for (const [envName, cliName] of [[`${PUB} `, PUB], [` ${PUB}`, PUB], [PUB, `${PUB} `], [PUB, ` ${PUB}  `]]) {
    ws._resetForTests()
    const f = fakeDeps(storeEnv({ JERICO_WIN_PUBLISHER_NAME: envName }))
    await ws.sign(job(APP, 'sha256', { publisherName: cliName }), null, f.deps)
    assert.equal(f.entries.length, 1, JSON.stringify([envName, cliName]))
  }
  ws._resetForTests()
  assert.throws(() => ws.checkBuilderConfig({ options: { publisherName: [' CN=Other, C=EE '] } }, { enabled: true, publisherName: ' CN=Other ' }), /does not include/)
  assert.throws(() => ws.checkBuilderConfig({ options: { publisherName: 'CN=Example  Ltd' } }, { enabled: true, publisherName: 'CN=Example Ltd' }), /does not include/)
  ws.checkBuilderConfig({ options: { publisherName: ['CN=Old', ' CN=New '] } }, { enabled: true, publisherName: 'CN=New ' })
})

test('non-win32 never inspects the builder configuration', async () => {
  const f = fakeDeps({}, { platform: 'darwin' })
  await ws.sign({ path: APP, hash: 'sha256', options: { publisherName: 'x' }, cscInfo: { file: 'y' } }, null, f.deps)
  assert.match(f.logs[0], /platform darwin/)
})

test('RETRYABLE: transport/timestamp failures retry, auth and config errors do not', async () => {
  for (const msg of [
    'SignTool Error: The specified timestamp server either could not be reached or returned an invalid response.',
    'Error: 0x80072EE2 The operation timed out',
    'The underlying connection was closed: An unexpected error occurred on a send.',
    'No such host is known. (timestamp.acs.microsoft.com:80)',
    'Response status code does not indicate success: 503 (Service Unavailable).',
  ]) assert.ok(ws.RETRYABLE.test(msg), msg)
  const notRetryable = [
    'Azure.Identity.AuthenticationFailedException: ClientAssertionCredential authentication failed: AADSTS700024: Client assertion is not within its valid time range.',
    'Azure.Identity.CredentialUnavailableException: EnvironmentCredential authentication unavailable. Check network credentials',
    'SignTool Error: An error occurred while attempting to load the signing certificate; check the timestamp option /tr',
    'Invalid connection string for the metadata file',
    'SignTool Error: No certificates were found that met all the given criteria.',
    'Status: 403 (Forbidden) ErrorCode: Forbidden',
  ]
  for (const msg of notRetryable) {
    assert.ok(!ws.RETRYABLE.test(msg), msg)
    ws._resetForTests()
    const f = fakeDeps(storeEnv())
    f.signResults.push({ status: 1, stderr: msg })
    await assert.rejects(ws.sign(job(APP), null, f.deps), /attempt 1\/3/)
    assert.equal(f.calls.filter((c) => c.args[0] === 'sign').length, 1)
    assert.equal(f.sleeps.length, 0)
  }
})
