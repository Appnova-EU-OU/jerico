#!/usr/bin/env node
/**
 * Post-build check for a Windows release: the files shipped are signed the way installed
 * clients will check them. Run after `pnpm package:win`, before anything is uploaded.
 *
 *   node scripts/verify-win-signature.mjs [--dist <dir>]
 *
 * Mode (from the environment):
 *   JERICO_WIN_SIGN unset and WIN_SIGNING_REQUIRED != "true"  → unsigned build: only checks that
 *        app-update.yml carries no publisherName, then "unsigned build — signature check skipped".
 *        Under CI a missing dist/win-unpacked/resources/app-update.yml fails: nothing would be checked.
 *   JERICO_WIN_SIGN unset and WIN_SIGNING_REQUIRED == "true"  → fail: this release must be signed
 *   JERICO_WIN_SIGN=1                                         → verify, fail on any problem
 *   WIN_SIGNING_REQUIRED must be "true", "false" or empty (case-sensitive); anything else fails.
 *
 * An unsigned build must not carry a publisherName: every installed client would then reject
 * every later update. Something in the build configuration put it there.
 *
 * What "verify" means:
 *   - dist/win-unpacked/resources/app-update.yml carries publisherName (and, if
 *     JERICO_WIN_PUBLISHER_NAME is set, contains exactly that value: catches CLI quoting drift).
 *   - The installer, win-unpacked/jerico.exe and win-unpacked/resources/bridge-agent.exe pass
 *     electron-updater's own verifySignature with that publisherName: the code an installed
 *     client runs before it installs an update.
 *   - Each is Valid, timestamped and signed by a subject matching a publisherName, per
 *     Get-AuthenticodeSignature. electron-updater's verifier accepts when PowerShell fails, so it
 *     is not trusted alone.
 *   - latest.yml's sha512 is the installer's: nothing changed it after electron-builder hashed it.
 *   - dist/win-sign-log.json (written by scripts/win-sign.js) has app, uninstaller, installer and
 *     daemon entries for this version matching the current files. The uninstaller is embedded in
 *     the installer and deleted from dist, so its log entry is the only evidence.
 *
 * Skip mode loads nothing but Node built-ins: an unsigned build cannot be broken by the
 * dependencies the verify path needs (electron-updater, js-yaml).
 *
 * JERICO_WIN_SIGN_ALLOW_UNTRUSTED=1 (refused under CI) accepts an untrusted chain for local tests
 * with a throwaway certificate. The updater check is then skipped, because electron-updater
 * rejects any untrusted chain outright; the subject match still runs.
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// ── verify-path dependencies, loaded only when verifying ─────────────────────
let updaterRequireCache = null
function updaterRequire(id) {
  if (!updaterRequireCache) updaterRequireCache = createRequire(require.resolve('electron-updater'))
  return updaterRequireCache(id)
}
const yaml = () => updaterRequire('js-yaml')
const winSign = () => require('./win-sign.js')

/** WIN_SIGNING_REQUIRED as a boolean; throws on anything but "true", "false" or empty. */
export function parseRequired(value) {
  const v = value == null ? '' : String(value).trim()
  if (v === '' || v === 'false') return false
  if (v === 'true') return true
  throw new Error(`WIN_SIGNING_REQUIRED must be "true", "false" or empty, got "${v}"`)
}

/** 'skip' | 'verify'; throws when a required signature is missing or a flag is malformed. */
export function decideMode(env) {
  const flag = (env.JERICO_WIN_SIGN || '').trim()
  const required = parseRequired(env.WIN_SIGNING_REQUIRED)
  if (flag && flag !== '1') throw new Error(`JERICO_WIN_SIGN must be "1" or unset, got "${flag}"`)
  if ((env.JERICO_WIN_SIGN_ALLOW_UNTRUSTED || '').trim() === '1' && (env.CI || '').trim()) {
    throw new Error('JERICO_WIN_SIGN_ALLOW_UNTRUSTED is for local tests and is refused when CI is set')
  }
  if (flag === '1') return 'verify'
  if (required) throw new Error('WIN_SIGNING_REQUIRED is true but JERICO_WIN_SIGN is not set: this release must be signed')
  return 'skip'
}

/** True when app-update.yml text has a publisherName key. Built-ins only: used in skip mode. */
export function hasPublisherName(text) {
  return /^[ \t]*publisherName[ \t]*:/m.test(String(text))
}

/** publisherName from app-update.yml text, as an array; [] when absent. */
export function parsePublisherNames(text) {
  const doc = yaml().load(text) || {}
  const v = doc.publisherName
  if (v == null) return []
  return (Array.isArray(v) ? v : [v]).map(String)
}

/**
 * Problems with the sign log, [] when it proves every role was signed in this build.
 * hashes: { app, installer, daemon } → current sha256 of each.
 */
export function checkSignLog(entries, { version, hashes }) {
  if (!Array.isArray(entries)) return ['win-sign-log.json is not a JSON array']
  const mine = entries.filter((e) => e && e.version === version)
  const problems = []
  const matching = (role) => mine.filter((x) => x.role === role && x.sha256 === hashes[role]).pop()
  for (const role of ['app', 'installer', 'daemon']) {
    if (!matching(role)) problems.push(`no ${role} entry for version ${version} whose sha256 matches the current file`)
  }
  const app = matching('app')
  const installer = matching('installer')
  const uninstaller = mine.filter((e) => e.role === 'uninstaller').pop()
  if (!uninstaller) {
    problems.push(`no uninstaller entry for version ${version}`)
  } else if (app && installer && !(uninstaller.signedAt >= app.signedAt && uninstaller.signedAt <= installer.signedAt)) {
    problems.push('the uninstaller entry is not from this build (it must fall between the app and installer entries)')
  }
  return problems
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function sha512b64(file) {
  return createHash('sha512').update(readFileSync(file)).digest('base64')
}

/** Get-AuthenticodeSignature as { Status, Subject, HasTimestamp }, UTF-8 safe (win-sign.js). */
export function readSignature(file) {
  return winSign().readSignature(file)
}

/** electron-updater 6.8.3's own check. Resolves null when accepted, else the reason. */
export function verifyWithUpdater(publisherNames, file) {
  const { verifySignature } = updaterRequire('./windowsExecutableCodeSignatureVerifier.js')
  const logger = { info() {}, warn() {}, error() {}, debug() {} }
  return verifySignature(publisherNames, file, logger)
}

/**
 * Problems with one signed file, [] when it would pass an installed client's check.
 * deps: { readSignature, verifyWithUpdater, matchesPublisher } (injectable for tests).
 */
export async function checkSignedFile(role, file, names, { allowUntrusted }, deps) {
  const problems = []
  const label = `${role} ${path.basename(file)}`
  const sig = deps.readSignature(file)
  const okStatus = sig.Status === 'Valid' || (allowUntrusted && sig.Status === 'UnknownError')
  if (!okStatus) problems.push(`${label}: signature status ${sig.Status}`)
  if (!sig.HasTimestamp) problems.push(`${label}: not timestamped`)
  if (names.length) {
    if (!names.some((n) => deps.matchesPublisher(sig.Subject, n))) {
      problems.push(`${label}: subject "${sig.Subject}" matches no publisherName ${JSON.stringify(names)}`)
    }
    if (!allowUntrusted) {
      const reason = await deps.verifyWithUpdater(names, file)
      if (reason != null) problems.push(`${label}: electron-updater would reject it: ${String(reason).split('\n')[0]}`)
    }
  }
  return { problems, sig }
}

export async function verifyDist(distDir, env, out = console.log) {
  const problems = []
  const allowUntrusted = (env.JERICO_WIN_SIGN_ALLOW_UNTRUSTED || '').trim() === '1'
  const unpacked = path.join(distDir, 'win-unpacked')
  const appUpdate = path.join(unpacked, 'resources', 'app-update.yml')
  const latestYml = path.join(distDir, 'latest.yml')
  for (const p of [appUpdate, latestYml]) if (!existsSync(p)) return [`missing ${p}`]

  const names = parsePublisherNames(readFileSync(appUpdate, 'utf8'))
  if (names.length === 0) problems.push('app-update.yml has no publisherName: installed clients would not verify the next update')
  const expected = (env.JERICO_WIN_PUBLISHER_NAME || '').trim()
  if (expected && !names.some((n) => n.trim() === expected)) {
    problems.push(`app-update.yml publisherName ${JSON.stringify(names)} does not contain JERICO_WIN_PUBLISHER_NAME ${JSON.stringify(expected)}`)
  }

  const latest = yaml().load(readFileSync(latestYml, 'utf8')) || {}
  const files = {
    installer: latest.path ? path.join(distDir, String(latest.path)) : null,
    app: path.join(unpacked, 'jerico.exe'),
    daemon: path.join(unpacked, 'resources', 'bridge-agent.exe'),
  }
  const deps = { readSignature, verifyWithUpdater, matchesPublisher: winSign().matchesPublisher }
  for (const [role, file] of Object.entries(files)) {
    if (!file) { problems.push('latest.yml has no path'); continue }
    if (!existsSync(file)) { problems.push(`missing ${role}: ${file}`); continue }
    const r = await checkSignedFile(role, file, names, { allowUntrusted }, deps)
    problems.push(...r.problems)
    out(`[verify-win-signature] ${role} ${path.basename(file)}: ${r.sig.Status}${r.sig.HasTimestamp ? ', timestamped' : ''}, ${r.sig.Subject || 'no signer'}`)
  }

  if (files.installer && existsSync(files.installer) && latest.sha512 && sha512b64(files.installer) !== latest.sha512) {
    problems.push('latest.yml sha512 does not match the installer: it was modified after electron-builder hashed it')
  }

  const logPath = (env.JERICO_WIN_SIGN_LOG || '').trim() || path.join(distDir, 'win-sign-log.json')
  if (!existsSync(logPath)) {
    problems.push(`missing sign log ${logPath}`)
  } else {
    const hashes = {}
    for (const [role, file] of Object.entries(files)) if (file && existsSync(file)) hashes[role] = sha256(file)
    let entries
    try { entries = JSON.parse(readFileSync(logPath, 'utf8')) } catch { entries = null }
    problems.push(...checkSignLog(entries, { version: String(latest.version || ''), hashes }))
  }
  return problems
}

/** win-unpacked plus any win-<arch>-unpacked directory in distDir (built-ins only). */
function unpackedDirs(distDir) {
  const dirs = new Set(['win-unpacked'])
  try {
    for (const e of readdirSync(distDir, { withFileTypes: true })) {
      if (e.isDirectory() && /^win-[^\/]+-unpacked$/.test(e.name)) dirs.add(e.name)
    }
  } catch { /* no dist: nothing to add */ }
  return [...dirs]
}

/**
 * Unsigned build: the one thing to check is that no publisherName slipped into app-update.yml.
 * Under CI, dist/win-unpacked/resources/app-update.yml must exist: otherwise this check would
 * silently check nothing (a moved output directory, a different target).
 */
export function checkUnsignedDist(distDir, env = {}) {
  const problems = []
  const primary = path.join(distDir, 'win-unpacked', 'resources', 'app-update.yml')
  if ((env.CI || '').trim() && !existsSync(primary)) {
    problems.push(`missing ${primary}: cannot prove the unsigned build carries no publisherName`)
  }
  for (const dir of unpackedDirs(distDir)) {
    const appUpdate = path.join(distDir, dir, 'resources', 'app-update.yml')
    if (existsSync(appUpdate) && hasPublisherName(readFileSync(appUpdate, 'utf8'))) {
      problems.push(
        `${appUpdate} has a publisherName but this build is unsigned. Every installed client would reject every ` +
        'later update. Remove win.publisherName / any certificate from the build configuration.',
      )
    }
  }
  return problems
}

export async function main(argv, env) {
  const i = argv.indexOf('--dist')
  const distDir = path.resolve(i !== -1 ? argv[i + 1] : path.join(DESKTOP_DIR, 'dist'))
  let mode
  try {
    mode = decideMode(env)
  } catch (e) {
    console.error(`[verify-win-signature] ${e.message}`)
    return 1
  }
  if (mode === 'skip') {
    const stray = checkUnsignedDist(distDir, env)
    if (stray.length) {
      for (const p of stray) console.error(`[verify-win-signature] FAIL ${p}`)
      return 1
    }
    console.log('unsigned build — signature check skipped')
    return 0
  }
  const problems = await verifyDist(distDir, env)
  if (problems.length) {
    for (const p of problems) console.error(`[verify-win-signature] FAIL ${p}`)
    return 1
  }
  console.log('[verify-win-signature] installer, app, daemon and uninstaller are signed for this publisherName')
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), process.env).then((code) => process.exit(code))
}
