/** Explicit, process-local permission to reuse a Claude usage bearer. */
import { readCredentialFile, readCredentialKeychain } from './credentials.js'
import { claudeHomeFingerprint, claudeHomeParts, claudeHomePartsFingerprint, type ClaudeHomeParts } from './launch-scope.js'

const SERVICE = 'Claude Code-credentials'
const FILE = '.claude/.credentials.json'
const MAX_AGE = 12 * 60 * 60_000
const record = (v: unknown): Record<string, unknown> | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
let generation = 0
let state: string = 'not_authorized'
let blocked = false
let lastSampleAt: number | null = null
let expiryTimer: ReturnType<typeof setTimeout> | null = null
let held: { token: string; expiresAt: number; home: string; marker: 'keychain'; generation: number; parts: ClaudeHomeParts } | null = null

function filePreferred(): boolean {
  const file = readCredentialFile(FILE)
  if (!file.found) return file.reason === 'malformed'
  const oauth = record(file.credential.data['claudeAiOauth'])
  return typeof oauth?.['accessToken'] === 'string' && oauth['accessToken'].length > 0
}
function evict(reason: string): void {
  generation++
  if (expiryTimer) clearTimeout(expiryTimer)
  expiryTimer = null
  held = null
  lastSampleAt = null
  blocked = true
  state = reason === 'expired' ? 'expired' : `evicted:${reason}`
}
export function disableBackgroundAuth(): void { evict('disabled'); state = 'not_authorized' }
export function backgroundGeneration(): number { validate(); return generation }
function validate(): void {
  if (!held) return
  if (Date.now() >= held.expiresAt) evict('expired')
  else if (claudeHomeFingerprint() !== held.home) {
    const parts = claudeHomeParts()
    const category = parts === null ? 'read_invalid' : parts.home !== held.parts.home || parts.env !== held.parts.env ? 'env' : parts.settings !== held.parts.settings ? 'settings' : 'state_identity'
    console.log('[daemon] usage.background_auth.home_changed', { category })
    evict('home_changed')
  }
  else if (filePreferred()) evict('source_changed')
}
export function markBackgroundSample(value: number): void { if (isBackgroundGenerationCurrent(value)) lastSampleAt = Date.now() }
export function backgroundSampleAge(): number | null { validate(); return lastSampleAt === null ? null : Math.max(0, Date.now() - lastSampleAt) }
export function backgroundAuthBlocked(): boolean { validate(); return blocked }
export function backgroundAuthStatus(): string { validate(); return state }
export function backgroundCredential(): { token: string; generation: number } | null {
  validate()
  return held ? { token: held.token, generation: held.generation } : null
}
export function isBackgroundGenerationCurrent(value: number): boolean { validate(); return held !== null && generation === value }
export function rejectBackgroundCredential(value: number): void { if (isBackgroundGenerationCurrent(value)) evict('rejected') }
export function isOwnBackgroundRejection(value: number): boolean { return generation === value + 1 && state === 'evicted:rejected' }

/** Exactly one interactive Keychain read, only for the explicit consent action. */
export async function enableBackgroundAuth(): Promise<boolean> {
  generation++
  const attempt = generation
  if (expiryTimer) clearTimeout(expiryTimer)
  expiryTimer = null
  held = null
  lastSampleAt = null
  blocked = true
  state = 'not_authorized'
  const parts = claudeHomeParts()
  if (parts === null || filePreferred()) return false
  const home = claudeHomePartsFingerprint(parts)
  const lookup = await readCredentialKeychain(SERVICE, true)
  if (generation !== attempt) return false
  if (!lookup.found || claudeHomeFingerprint() !== home || filePreferred()) return false
  const oauth = record(lookup.credential.data['claudeAiOauth'])
  const token = oauth?.['accessToken']
  const scopes = oauth?.['scopes']
  if (typeof token !== 'string' || !token || !Array.isArray(scopes) || !scopes.includes('user:profile')) return false
  const rawExpiry = oauth?.['expiresAt']
  const expiry = typeof rawExpiry === 'number' && Number.isFinite(rawExpiry) ? rawExpiry : Date.now() + MAX_AGE
  if (expiry <= Date.now()) { state = 'expired'; return false }
  held = { token, expiresAt: Math.min(expiry, Date.now() + MAX_AGE), home, parts, marker: 'keychain', generation: attempt }
  expiryTimer = setTimeout(() => { if (generation === attempt) evict('expired') }, Math.max(0, held.expiresAt - Date.now()))
  expiryTimer.unref()
  state = 'authorized'
  blocked = false
  return true
}
