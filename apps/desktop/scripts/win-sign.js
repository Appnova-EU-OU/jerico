'use strict'

/**
 * Windows Authenticode signing — electron-builder `win.sign` hook and a CLI for files
 * electron-builder does not sign itself (resources/bridge-agent.exe).
 *
 * electron-builder 24.13.3 calls this hook for every file it would sign: the app exe
 * (after rcedit), resources/elevate.exe, the NSIS uninstaller and the installer. It calls it even when no
 * certificate is configured, and it ignores the return value, so a hook that returns
 * without signing ships an unsigned file and the build still passes. Every failure
 * here therefore throws.
 *
 *   JERICO_WIN_SIGN            unset/empty → unsigned build (no-op). "1" → sign. Anything else throws.
 *   JERICO_WIN_SIGN_PROVIDER   "azure"  Azure Artifact Signing: signtool + the Artifact Signing dlib
 *                              "store"  a certificate in the Windows store, by SHA-1 thumbprint
 *                                       (OV on a cloud HSM — eSigner CKA, KeyLocker KSP — or a
 *                                       throwaway self-signed certificate for local tests)
 *   JERICO_SIGNTOOL            absolute path to signtool.exe (never auto-discovered)
 *   JERICO_AZURE_DLIB          azure: path to the Artifact Signing dlib (Azure.CodeSigning.Dlib.dll)
 *   JERICO_AZURE_METADATA      azure: path to the dlib metadata.json (Endpoint, account, profile)
 *   JERICO_WIN_CERT_SHA1       store: 40-hex thumbprint of the signing certificate
 *   JERICO_WIN_TSA             RFC 3161 timestamp URL (default per provider). Timestamping is mandatory.
 *   JERICO_WIN_PUBLISHER_NAME  the subject every signed file must carry: a CN ("Example Ltd") or a DN
 *                              subset ("CN=Example Ltd, O=Example Ltd, C=EE"), matched exactly the way
 *                              electron-updater matches publisherName. CI also bakes this value into
 *                              app-update.yml with -c.win.publisherName, so the two cannot drift silently.
 *   JERICO_WIN_SIGN_ALLOW_UNTRUSTED=1
 *                              local tests only (refused when CI is set): accept a signature whose chain
 *                              is not trusted (self-signed), still requiring the subject and a timestamp.
 *   JERICO_WIN_SIGN_LOG        where the record of signed files goes (default dist/win-sign-log.json);
 *                              scripts/verify-win-signature.mjs reads it.
 *
 * CSC_LINK / WIN_CSC_LINK must not be set on Windows: electron-builder would import that
 * certificate (in CI it is the macOS Developer ID .p12) and derive publisherName from it,
 * baking a publisherName into app-update.yml that no Windows update would ever match.
 */

const { spawnSync } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const PROVIDERS = ['azure', 'store']
const DEFAULT_TSA = {
  azure: 'http://timestamp.acs.microsoft.com',
  store: 'http://timestamp.digicert.com',
}
// Microsoft's Artifact Signing quickstart requires a Windows 11 SDK signtool (10.0.22621.755 or
// later) for /dlib. electron-builder's vendored winCodeSign signtool is 10.0.17763.1.
const MIN_AZURE_SIGNTOOL = '10.0.22621.755'
const MAX_ATTEMPTS = 3
// Only transport/timestamp-service failures are worth retrying. Bare words such as "timestamp",
// "network" or "connection" also occur in auth and configuration errors, which never recover on
// retry, so they are not enough on their own.
const RETRYABLE = new RegExp([
  'timestamp server', // signtool: "The specified timestamp server either could not be reached or …"
  'could not be reached',
  'timed out',
  'operation timeout',
  'unable to connect',
  'connection (?:was )?(?:refused|reset|closed|aborted)',
  'name (?:could not be|not) resolved',
  'no such host',
  '\\b50[234] \\(?(?:bad gateway|service unavailable|gateway time-?out)',
  '0x80072ee[0-9a-f]', // WinINet: timeout, cannot connect, name not resolved, connection reset …
  '0x80072efd',
  '0x80072f78',
].join('|'), 'i')

// Windows PowerShell writes piped output in the console's OEM code page; Node reads it as UTF-8.
// Without this a certificate subject such as "CN=Example OÜ" comes back mangled and never matches.
// (electron-updater's verifier does the same with `chcp 65001`.)
// In try/catch: a child with no console can refuse the setter, and that must not make the reader
// throw. A subject decoded wrongly then simply fails to match, so the signed path still fails closed.
const PS_UTF8 = 'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}; '
// Get-AuthenticodeSignature as { Status, Subject, HasTimestamp }; the file comes from $env:JERICO_WS_FILE.
const PS_READ_SIGNATURE =
  '$s = Get-AuthenticodeSignature -LiteralPath $env:JERICO_WS_FILE; ' +
  '[pscustomobject]@{ Status = [string]$s.Status; Subject = $s.SignerCertificate.Subject; ' +
  'HasTimestamp = ($null -ne $s.TimeStamperCertificate) } | ConvertTo-Json -Compress'

const DESKTOP_DIR = path.resolve(__dirname, '..')
// Signing runs only on Windows, so artifact and signtool paths use win32 semantics explicitly;
// on Windows path === path.win32, and the unit tests can exercise them from any host.

class WinSignConfigError extends Error {}

// ── pure helpers ──────────────────────────────────────────────────────────────

/** Split a distinguished name into a Map. Handles quoted values ("O=\"A, B\""). */
function parseDn(dn) {
  const out = new Map()
  let key = ''
  let value = ''
  let inKey = true
  let quoted = false
  const flush = () => {
    const k = key.trim()
    if (k) out.set(k, value.trim().replace(/^"(.*)"$/, '$1'))
    key = ''
    value = ''
    inKey = true
  }
  for (const ch of String(dn)) {
    if (quoted) {
      if (ch === '"') quoted = false
      value += ch
    } else if (ch === '"' && !inKey) {
      quoted = true
      value += ch
    } else if (ch === ',' || ch === ';' || ch === '+') {
      flush()
    } else if (ch === '=' && inKey) {
      inKey = false
    } else if (inKey) {
      key += ch
    } else {
      value += ch
    }
  }
  flush()
  return out
}

/**
 * The same rule electron-updater 6.8.3 applies to publisherName
 * (windowsExecutableCodeSignatureVerifier.js): a DN entry must match every key it lists,
 * a plain string must equal the subject's CN.
 */
function matchesPublisher(subject, publisherName) {
  if (!subject) return false
  const s = parseDn(subject)
  const name = String(publisherName)
  if (name.includes('=')) {
    const want = parseDn(name)
    return want.size > 0 && [...want].every(([k, v]) => s.get(k) === v)
  }
  return s.get('CN') === name
}

function compareVersions(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0)
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d !== 0) return d < 0 ? -1 : 1
  }
  return 0
}

function isVendoredSigntool(p) {
  return /[\\/]winCodeSign[^\\/]*[\\/]/i.test(String(p))
}

/** Which artefact a path is, for the sign log. */
function roleFor(file) {
  const base = path.win32.basename(String(file))
  if (/^__uninstaller-/i.test(base)) return 'uninstaller'
  if (/bridge-agent/i.test(base)) return 'daemon'
  if (/-setup-/i.test(base)) return 'installer'
  // NSIS's elevate.exe helper, copied into resources/ and signed through this hook.
  if (/^elevate\.exe$/i.test(base)) return 'elevate'
  if (/^win-unpacked$/i.test(path.win32.basename(path.win32.dirname(String(file))))) return 'app'
  return 'other'
}

/** Values that must never appear in logs: any secret-looking env var. */
function secretValues(env) {
  return Object.entries(env)
    .filter(([k, v]) => /SECRET|PASSWORD|PASSPHRASE|TOKEN|PRIVATE|CREDENTIAL/i.test(k) && typeof v === 'string' && v.length >= 4)
    .map(([, v]) => v)
}

function redact(text, env) {
  let out = String(text || '')
  for (const v of secretValues(env)) out = out.split(v).join('***')
  return out
}

/**
 * Read the signing configuration. Returns { enabled: false } for an unsigned build and
 * throws WinSignConfigError for anything incomplete or unsafe.
 */
function resolveConfig(env, platform) {
  if (platform !== 'win32') return { enabled: false, otherPlatform: true, reason: `platform ${platform}` }
  if ((env.CSC_LINK || '').trim() || (env.WIN_CSC_LINK || '').trim()) {
    throw new WinSignConfigError(
      'CSC_LINK / WIN_CSC_LINK is set on a Windows build. electron-builder would import that certificate ' +
      '(the macOS Developer ID .p12 in CI) and bake its name into app-update.yml as publisherName. ' +
      'Unset it; Windows signing is configured only through JERICO_WIN_SIGN*.',
    )
  }
  const flag = (env.JERICO_WIN_SIGN || '').trim()
  if (!flag) return { enabled: false, reason: 'JERICO_WIN_SIGN not set' }
  if (flag !== '1') throw new WinSignConfigError(`JERICO_WIN_SIGN must be "1" or unset, got "${flag}"`)

  const missing = []
  const need = (name) => {
    const v = (env[name] || '').trim()
    if (!v) missing.push(name)
    return v
  }
  const provider = need('JERICO_WIN_SIGN_PROVIDER')
  const signtool = need('JERICO_SIGNTOOL')
  const publisherName = need('JERICO_WIN_PUBLISHER_NAME')
  if (provider && !PROVIDERS.includes(provider)) {
    throw new WinSignConfigError(`JERICO_WIN_SIGN_PROVIDER must be one of ${PROVIDERS.join(', ')}, got "${provider}"`)
  }
  const cfg = { enabled: true, provider, signtool, publisherName }
  if (provider === 'azure') {
    cfg.dlib = need('JERICO_AZURE_DLIB')
    cfg.metadata = need('JERICO_AZURE_METADATA')
  } else if (provider === 'store') {
    cfg.thumbprint = need('JERICO_WIN_CERT_SHA1').replace(/\s/g, '').toUpperCase()
    if (cfg.thumbprint && !/^[0-9A-F]{40}$/.test(cfg.thumbprint)) {
      throw new WinSignConfigError('JERICO_WIN_CERT_SHA1 must be a 40-character hex thumbprint')
    }
  }
  if (missing.length) {
    throw new WinSignConfigError(`JERICO_WIN_SIGN=1 but these are not set: ${missing.join(', ')}`)
  }
  cfg.tsa = (env.JERICO_WIN_TSA || '').trim() || DEFAULT_TSA[provider]
  if (!/^https?:\/\/\S+$/i.test(cfg.tsa)) throw new WinSignConfigError(`JERICO_WIN_TSA is not an http(s) URL: "${cfg.tsa}"`)

  const allowUntrusted = (env.JERICO_WIN_SIGN_ALLOW_UNTRUSTED || '').trim() === '1'
  if (allowUntrusted && (env.CI || '').trim()) {
    throw new WinSignConfigError('JERICO_WIN_SIGN_ALLOW_UNTRUSTED is for local tests and is refused when CI is set')
  }
  cfg.allowUntrusted = allowUntrusted
  cfg.logPath = (env.JERICO_WIN_SIGN_LOG || '').trim() || path.join(DESKTOP_DIR, 'dist', 'win-sign-log.json')
  return cfg
}

/** signtool argv for one file. The path is one argv element; spawn quotes it, never a shell. */
function buildSignArgs(cfg, file) {
  const common = ['sign', '/v', '/fd', 'SHA256', '/tr', cfg.tsa, '/td', 'SHA256']
  if (cfg.provider === 'azure') return [...common, '/dlib', cfg.dlib, '/dmdf', cfg.metadata, file]
  if (cfg.provider === 'store') return [...common, '/sha1', cfg.thumbprint, file]
  throw new WinSignConfigError(`unknown provider "${cfg.provider}"`)
}

function buildVerifyArgs(file) {
  return ['verify', '/pa', '/v', file]
}

// ── side-effecting defaults (replaced by tests) ───────────────────────────────

/** Run a PowerShell command and parse its JSON output, decoded as UTF-8. */
function powershellJson(script, env) {
  const r = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', PS_UTF8 + script], {
    encoding: 'utf8', windowsHide: true, timeout: 60_000, env: { ...process.env, ...env },
  })
  if (r.status !== 0) throw new Error(`powershell failed (${r.status}): ${(r.stderr || '').trim()}`)
  return JSON.parse(r.stdout)
}

/** Get-AuthenticodeSignature for one file as { Status, Subject, HasTimestamp }. */
function readSignature(file) {
  return powershellJson(PS_READ_SIGNATURE, { JERICO_WS_FILE: file })
}

function defaultDeps() {
  return {
    platform: process.platform,
    env: process.env,
    log: (m) => console.log(m),
    exec: (cmd, args) => {
      const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10 * 60_000 })
      return { status: r.status, stdout: r.stdout || '', stderr: (r.stderr || '') + (r.error ? String(r.error.message) : '') }
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    exists: (p) => fs.existsSync(p),
    fileVersion: (p) => powershellJson(
      '(Get-Item -LiteralPath $env:JERICO_WS_FILE).VersionInfo.ProductVersion | ConvertTo-Json -Compress',
      { JERICO_WS_FILE: p },
    ),
    readSignature,
    sha256: (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'),
    appendLog: (logPath, entry) => {
      fs.mkdirSync(path.dirname(logPath), { recursive: true })
      let entries = []
      try { entries = JSON.parse(fs.readFileSync(logPath, 'utf8')) } catch { entries = [] }
      if (!Array.isArray(entries)) entries = []
      entries.push(entry)
      fs.writeFileSync(logPath, JSON.stringify(entries, null, 2) + '\n')
    },
    now: () => new Date().toISOString(),
    version: () => {
      try { return require(path.join(DESKTOP_DIR, 'package.json')).version } catch { return null }
    },
  }
}

// ── signing ───────────────────────────────────────────────────────────────────

const checkedSigntools = new Set()

function checkSigntool(cfg, deps) {
  if (checkedSigntools.has(cfg.signtool)) return
  if (!path.win32.isAbsolute(cfg.signtool)) throw new WinSignConfigError(`JERICO_SIGNTOOL must be an absolute path, got "${cfg.signtool}"`)
  if (!deps.exists(cfg.signtool)) throw new WinSignConfigError(`JERICO_SIGNTOOL does not exist: ${cfg.signtool}`)
  if (cfg.provider === 'azure') {
    if (isVendoredSigntool(cfg.signtool)) {
      throw new WinSignConfigError(`electron-builder's vendored signtool (${cfg.signtool}) is too old for the Artifact Signing dlib; use a Windows SDK ${MIN_AZURE_SIGNTOOL}+ signtool`)
    }
    const version = deps.fileVersion(cfg.signtool)
    if (!version || compareVersions(version, MIN_AZURE_SIGNTOOL) < 0) {
      throw new WinSignConfigError(`signtool ${version || '(unknown version)'} is older than ${MIN_AZURE_SIGNTOOL}, the minimum for the Artifact Signing dlib`)
    }
    for (const [name, p] of [['JERICO_AZURE_DLIB', cfg.dlib], ['JERICO_AZURE_METADATA', cfg.metadata]]) {
      if (!deps.exists(p)) throw new WinSignConfigError(`${name} does not exist: ${p}`)
    }
  }
  checkedSigntools.add(cfg.signtool)
}

function tail(text, n = 15) {
  return String(text || '').split(/\r?\n/).filter(Boolean).slice(-n).join('\n')
}

async function runSigntool(cfg, file, deps) {
  const args = buildSignArgs(cfg, file)
  for (let attempt = 1; ; attempt++) {
    const r = deps.exec(cfg.signtool, args)
    if (r.status === 0) return
    const output = `${r.stdout}\n${r.stderr}`
    if (attempt < MAX_ATTEMPTS && RETRYABLE.test(output)) {
      const wait = 5000 * attempt
      deps.log(`[win-sign] signtool failed on attempt ${attempt}/${MAX_ATTEMPTS} (timestamp/network); retrying in ${wait / 1000}s`)
      await deps.sleep(wait)
      continue
    }
    throw new Error(`[win-sign] signtool sign failed for ${file} (exit ${r.status}, attempt ${attempt}/${MAX_ATTEMPTS}):\n${redact(tail(output), deps.env)}`)
  }
}

function verifySigned(cfg, file, deps) {
  const v = deps.exec(cfg.signtool, buildVerifyArgs(file))
  const sig = deps.readSignature(file)
  if (!sig || sig.Status === 'NotSigned' || sig.Status === 'HashMismatch' || !sig.Subject) {
    throw new Error(`[win-sign] ${file} has no valid signature after signing (status ${sig && sig.Status})`)
  }
  if (!sig.HasTimestamp) throw new Error(`[win-sign] ${file} is signed but not timestamped`)
  if (!matchesPublisher(sig.Subject, cfg.publisherName)) {
    throw new Error(`[win-sign] ${file} is signed by "${sig.Subject}", which does not match JERICO_WIN_PUBLISHER_NAME "${cfg.publisherName}"`)
  }
  const trusted = v.status === 0 && sig.Status === 'Valid'
  if (!trusted) {
    if (!cfg.allowUntrusted) {
      throw new Error(`[win-sign] signtool verify /pa failed for ${file} (exit ${v.status}, status ${sig.Status}):\n${redact(tail(`${v.stdout}\n${v.stderr}`), deps.env)}`)
    }
    deps.log(`[win-sign] WARNING ${path.win32.basename(file)}: chain not trusted (status ${sig.Status}) — accepted only because JERICO_WIN_SIGN_ALLOW_UNTRUSTED=1 (local test)`)
  }
  return { subject: sig.Subject, trusted }
}

/** Sign one file. Assumes cfg.enabled. */
async function signFile(cfg, file, role, deps) {
  checkSigntool(cfg, deps)
  if (!deps.exists(file)) throw new Error(`[win-sign] file to sign does not exist: ${file}`)
  deps.log(`[win-sign] signing ${role} ${path.win32.basename(file)} (${cfg.provider})`)
  await runSigntool(cfg, file, deps)
  const { subject, trusted } = verifySigned(cfg, file, deps)
  deps.appendLog(cfg.logPath, {
    role,
    file: path.win32.resolve(file),
    sha256: deps.sha256(file),
    version: deps.version(),
    provider: cfg.provider,
    subject,
    trusted,
    signedAt: deps.now(),
  })
  deps.log(`[win-sign] signed ${role} ${path.win32.basename(file)}`)
}

let loggedUnsigned = false

function logUnsigned(cfg, deps) {
  if (loggedUnsigned) return
  loggedUnsigned = true
  deps.log(`[win-sign] unsigned build (${cfg.reason})`)
}

const CERT_OPTIONS = ['certificateFile', 'certificateSubjectName', 'certificateSha1', 'cscLink']

function asNames(v) {
  if (v == null || v === '') return []
  return (Array.isArray(v) ? v : [v]).map(String)
}

/**
 * Refuse a build whose electron-builder configuration would bake a publisherName or pick up a
 * certificate on its own. Either one ends up in app-update.yml as publisherName (winPackager.js
 * computedPublisherName → PublishManager), and on an unsigned installer that makes every
 * installed client reject every later update. The env-only CSC_LINK check in resolveConfig cannot
 * see a value set in electron-builder.yml or with -c; this sees what electron-builder resolved.
 */
function checkBuilderConfig(configuration, cfg) {
  if (configuration.cscInfo) {
    throw new WinSignConfigError(
      'electron-builder resolved a code-signing certificate for this Windows build (cscInfo). Windows signing ' +
      'goes through JERICO_WIN_SIGN* only; remove the certificate from the build configuration.',
    )
  }
  const options = configuration.options || {}
  const certKeys = CERT_OPTIONS.filter((k) => options[k] != null && options[k] !== '')
  if (certKeys.length) {
    throw new WinSignConfigError(`win.${certKeys.join(', win.')} is set; Windows signing goes through JERICO_WIN_SIGN* only`)
  }
  const names = asNames(options.publisherName)
  if (!cfg.enabled) {
    if (names.length) {
      throw new WinSignConfigError(
        `win.publisherName is set (${JSON.stringify(names)}) on an unsigned build. It would be baked into ` +
        'app-update.yml and every installed client would reject every later update. Set it only when signing.',
      )
    }
    return
  }
  // Trimmed on both sides: the CLI keeps a stray leading/trailing space, and two values that look
  // identical must not fail the build with a misleading "does not include".
  const wanted = String(cfg.publisherName).trim()
  if (!names.some((n) => n.trim() === wanted)) {
    throw new WinSignConfigError(
      `win.publisherName ${JSON.stringify(names)} does not include JERICO_WIN_PUBLISHER_NAME "${cfg.publisherName}". ` +
      'Pass -c.win.publisherName with the signing subject, or installed clients will reject the next update.',
    )
  }
}

/** electron-builder `win.sign` hook. */
async function sign(configuration, _packager, deps = defaultDeps()) {
  const cfg = resolveConfig(deps.env, deps.platform)
  if (cfg.otherPlatform) {
    logUnsigned(cfg, deps)
    return
  }
  checkBuilderConfig(configuration, cfg)
  if (!cfg.enabled) {
    logUnsigned(cfg, deps)
    return
  }
  // signingHashAlgorithms is [sha256]; a sha1 pass would be a second, unsupported signature.
  if (configuration.hash && configuration.hash !== 'sha256') {
    deps.log(`[win-sign] skipping ${configuration.hash} pass for ${path.win32.basename(configuration.path)}`)
    return
  }
  await signFile(cfg, configuration.path, roleFor(configuration.path), deps)
}

/** CLI: node win-sign.js <file> [--role <role>] — used for bridge-agent.exe before packaging. */
async function cli(argv, deps = defaultDeps()) {
  const args = [...argv]
  let role = null
  const i = args.indexOf('--role')
  if (i !== -1) {
    role = args[i + 1]
    args.splice(i, 2)
  }
  if (args.length !== 1) throw new WinSignConfigError('usage: node win-sign.js <file> [--role <role>]')
  const cfg = resolveConfig(deps.env, deps.platform)
  if (!cfg.enabled) {
    logUnsigned(cfg, deps)
    return false
  }
  await signFile(cfg, path.win32.resolve(args[0]), role || roleFor(args[0]), deps)
  return true
}

function resetForTests() {
  loggedUnsigned = false
  checkedSigntools.clear()
}

module.exports = {
  sign,
  cli,
  resolveConfig,
  buildSignArgs,
  buildVerifyArgs,
  matchesPublisher,
  parseDn,
  compareVersions,
  roleFor,
  redact,
  isVendoredSigntool,
  checkBuilderConfig,
  powershellJson,
  readSignature,
  PS_UTF8,
  RETRYABLE,
  WinSignConfigError,
  MIN_AZURE_SIGNTOOL,
  MAX_ATTEMPTS,
  DEFAULT_TSA,
  _resetForTests: resetForTests,
}

if (require.main === module) {
  cli(process.argv.slice(2)).then(
    () => process.exit(0),
    (err) => {
      console.error(redact(err && err.message ? err.message : String(err), process.env))
      process.exit(1)
    },
  )
}
