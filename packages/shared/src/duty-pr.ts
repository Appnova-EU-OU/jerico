/**
 * Duty PR Mode pure types and contracts for Morning Digest integration.
 * Provenance: Standalone accepted PR mode commit 919ebfcd3129cfe1a83b80a98c18ddb45a7ee2f2
 * Source files:
 *   - packages/shared/src/types.ts (SHA: d1185bf38c7ae184f51acbfb8cffd54befc3b0edd9dfb0d6ee8ff4a0117a8415)
 *   - private server publication module (SHA: 48953bf388d398de3b09669bfbdeb585172b427321c5b3b128ec6beae41a0384)
 *   - private server evidence module (SHA: cde7594587bbc983fd6d3e59f3b6da7cd69f02e2451c14cc0564a851e8e3a5aa)
 */

export type DutyPrPublicationState =
  | 'preparing'
  | 'no_changes'
  | 'awaiting_evidence'
  | 'ready'
  | 'push_pending'
  | 'pushed'
  | 'pr_pending'
  | 'opened'
  | 'uncertain'
  | 'blocked'
  | 'revoked'

export interface DutyPrCandidateBinding {
  candidateRevision: number
  headSha: string
  baseSha: string
  diffDigest: string
}

export interface DutyPrProof {
  reference: string
  excerpt: string
  digest: string
}

export interface DutyPrReview {
  workId: string
  seat: string
  completionId: string
  reviewerIdentity: string
  baseSha: string
  headSha: string
  verdict: 'clean' | 'changes_requested'
  blockersResolved: boolean
  proof: DutyPrProof
}

export interface DutyPrEvidence extends DutyPrCandidateBinding {
  version: 1
  scope: DutyPrProof
  before: { sha: string; steps: string; observedFailure: true; proof: DutyPrProof }
  after: { sha: string; steps: string; observedPass: true; proof: DutyPrProof }
  smoke: { sha: string; verifierIdentity: string; isolatedManifest: DutyPrProof; observedPass: true; proof: DutyPrProof }
  attestation: {
    orchestratorIdentity: string
    inspected: true
    finalSmokeAfterFix: true
    blockersResolved: true
    rulesRespected: true
    proof: DutyPrProof
  }
  reviews: DutyPrReview[]
}

export interface DutyPrPublicationRow extends Record<string, unknown> {
  runId: string
  scheduleId: string
  state: DutyPrPublicationState
  repositoryName: string
  headRef: string
  candidateSha: string | null
  candidateRevision: number
  prUrl: string | null
  evidenceDigest: string | null
  observedAt: string | null
  settledAt?: string | null
  evidence?: unknown
}

/**
 * Validates canonical GitHub repository name and PR URL per 0056/pr-publication constraints.
 * Disallows query strings, fragments, credentials, port overrides, or path traversal.
 */
export function validateCanonicalPrUrl(repoName: unknown, prUrl: unknown): { valid: boolean; prNumber: string | null } {
  if (typeof repoName !== 'string' || typeof prUrl !== 'string') return { valid: false, prNumber: null }
  // Canonical repo regex: ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoName)) return { valid: false, prNumber: null }
  if (repoName.includes('..') || repoName.includes(':') || repoName.includes('@') || repoName.includes('?') || repoName.includes('#')) {
    return { valid: false, prNumber: null }
  }
  let parsed: URL
  try {
    parsed = new URL(prUrl)
  } catch {
    return { valid: false, prNumber: null }
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') return { valid: false, prNumber: null }
  if (parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash) return { valid: false, prNumber: null }
  const expectedPrefix = `/${repoName}/pull/`
  if (!parsed.pathname.startsWith(expectedPrefix)) return { valid: false, prNumber: null }
  const numPart = parsed.pathname.slice(expectedPrefix.length)
  if (!/^[1-9][0-9]*$/.test(numPart)) return { valid: false, prNumber: null }
  return { valid: true, prNumber: numPart }
}

/**
 * Closed, sanitized evidence summary DTO. Strips raw report paths, excerpts, and receipt hashes.
 */
export interface DutyPrEvidenceSummaryDto {
  candidateRevision: number
  headSha: string
  baseSha: string
  diffDigest: string
  beforeFailureObserved: boolean
  afterPassObserved: boolean
  smoke: { verifierIdentity: string; passed: boolean } | null
  attestation: { orchestratorIdentity: string; inspected: boolean; blockersResolved: boolean } | null
  reviews: Array<{ reviewerIdentity: string; verdict: 'clean' | 'changes_requested'; blockersResolved: boolean }>
}

export interface DutyPrVerificationReviewDto {
  reviewerIdentity: string
  verdict: 'clean' | 'changes_requested'
  blockersResolved: boolean
}

export interface DutyPrVerificationSummaryDto {
  completionId: string
  acceptedAt: string
  publicationRunId: string
  repositoryName: string
  headRef: string
  headSha: string
  baseSha: string
  diffDigest: string | null
  evidenceDigest: string | null
  review: DutyPrVerificationReviewDto
  smokePassed: boolean
  orchestratorInspected: boolean
}

/**
 * Parses and sanitizes raw evidence JSON into an explicit, bounded DTO.
 */
export function sanitizeDutyPrEvidence(raw: unknown): DutyPrEvidenceSummaryDto | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  if (obj.version !== 1 || typeof obj.candidateRevision !== 'number' || typeof obj.headSha !== 'string' || typeof obj.baseSha !== 'string' || typeof obj.diffDigest !== 'string') return null
  if (!/^[a-f0-9]{40}$/.test(obj.headSha) || !/^[a-f0-9]{40}$/.test(obj.baseSha) || !/^[a-f0-9]{64}$/.test(obj.diffDigest)) return null

  const smokeObj = obj.smoke && typeof obj.smoke === 'object' && !Array.isArray(obj.smoke) ? (obj.smoke as Record<string, unknown>) : null
  const smoke = smokeObj && typeof smokeObj.verifierIdentity === 'string' && /^[A-Za-z0-9._:-]+$/.test(smokeObj.verifierIdentity) && smokeObj.observedPass === true
    ? { verifierIdentity: smokeObj.verifierIdentity, passed: true }
    : null

  const attObj = obj.attestation && typeof obj.attestation === 'object' && !Array.isArray(obj.attestation) ? (obj.attestation as Record<string, unknown>) : null
  const attestation = attObj && typeof attObj.orchestratorIdentity === 'string' && /^[A-Za-z0-9._:-]+$/.test(attObj.orchestratorIdentity) && attObj.inspected === true
    ? { orchestratorIdentity: attObj.orchestratorIdentity, inspected: true, blockersResolved: attObj.blockersResolved === true }
    : null

  const reviewsList = Array.isArray(obj.reviews) ? obj.reviews : []
  const reviews: Array<{ reviewerIdentity: string; verdict: 'clean' | 'changes_requested'; blockersResolved: boolean }> = []
  for (const r of reviewsList) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue
    const rRec = r as Record<string, unknown>
    if (typeof rRec.reviewerIdentity === 'string' && /^[A-Za-z0-9._:-]+$/.test(rRec.reviewerIdentity) && (rRec.verdict === 'clean' || rRec.verdict === 'changes_requested')) {
      reviews.push({
        reviewerIdentity: rRec.reviewerIdentity,
        verdict: rRec.verdict,
        blockersResolved: rRec.blockersResolved === true
      })
    }
  }

  const beforeObj = obj.before && typeof obj.before === 'object' && !Array.isArray(obj.before) ? (obj.before as Record<string, unknown>) : null
  const afterObj = obj.after && typeof obj.after === 'object' && !Array.isArray(obj.after) ? (obj.after as Record<string, unknown>) : null

  return {
    candidateRevision: obj.candidateRevision,
    headSha: obj.headSha,
    baseSha: obj.baseSha,
    diffDigest: obj.diffDigest,
    beforeFailureObserved: beforeObj?.observedFailure === true,
    afterPassObserved: afterObj?.observedPass === true,
    smoke,
    attestation,
    reviews
  }
}

// ============================================================================
// Changed-path safety (shared by daemon and server)
// ============================================================================

/**
 * Path segments a duty PR candidate may never add, modify, delete or rename
 * (either side). `.github` carries workflows, actions and repository
 * automation that would run with the target repository's credentials.
 */
export const DUTY_PR_DENIED_PATH_SEGMENTS: readonly string[] = Object.freeze(['.git', '.githooks', '.gitmodules', '.github'])

const encoder = new TextEncoder()
/** Browser-safe: this module is also bundled into the web client. */
function utf8Bytes(value: string): number { return encoder.encode(value).length }

// Code points HFS+ ignores when comparing names, so `.git‌hub` aliases
// `.github` on a macOS checkout (the CVE-2014-9390 class).
const HFS_IGNORABLE = /[‌-‏‪-‮⁪-⁯﻿]/g

/** Case-, HFS- and Windows-trailing-dot/space-insensitive comparison form of one segment. */
function comparableSegment(part: string): string {
  return part.replace(HFS_IGNORABLE, '').replace(/[. ]+$/, '').toLowerCase()
}

/**
 * True only for a canonical repository-relative path whose every segment is
 * safe. Non-NFC, control characters, backslashes, empty/dot segments and any
 * denied segment (case-insensitive, HFS-ignorable and trailing dot/space
 * variants included) are refused.
 */
export function isDutyPrChangedPathAllowed(path: unknown): boolean {
  if (typeof path !== 'string' || path.length === 0 || utf8Bytes(path) > DUTY_PR_PATH_MAX_BYTES) return false
  if (path.normalize('NFC') !== path || path.includes('�') || /[\x00-\x1f\x7f\\]/.test(path)) return false
  return path.split('/').every(part => {
    if (part === '' || part === '.' || part === '..') return false
    const comparable = comparableSegment(part)
    return comparable !== '' && comparable !== '..' && !DUTY_PR_DENIED_PATH_SEGMENTS.includes(comparable)
  })
}

export const DUTY_PR_PATH_MANIFEST_VERSION = 1 as const
/** Matches the daemon's linear-history bound; a larger change is not a duty fix. */
export const DUTY_PR_PATH_MANIFEST_MAX_ENTRIES = 1000
export const DUTY_PR_PATH_MAX_BYTES = 1024
/** Upper bound of the canonical serialization, kept below the daemon record cap. */
export const DUTY_PR_PATH_MANIFEST_MAX_BYTES = 262144

/** `git diff --raw --no-renames` statuses: a rename appears as one D and one A entry. */
export type DutyPrChangedPathStatus = 'A' | 'M' | 'D' | 'T'
export interface DutyPrChangedPathEntry { path: string; status: DutyPrChangedPathStatus }
/** Canonical changed-path manifest, bound to the same base/candidate/tree/diff as the inspection. */
export interface DutyPrChangedPathManifest {
  version: typeof DUTY_PR_PATH_MANIFEST_VERSION
  baseSha: string
  candidateSha: string
  treeSha: string
  diffDigest: string
  entries: DutyPrChangedPathEntry[]
}

const MANIFEST_SHA = /^[a-f0-9]{40}$/
const MANIFEST_DIGEST = /^[a-f0-9]{64}$/
const MANIFEST_KEYS = ['version', 'baseSha', 'candidateSha', 'treeSha', 'diffDigest', 'entries'] as const

/** Deterministic serialization; callers hash it with SHA-256 for the manifest digest. */
export function canonicalDutyPrPathManifest(manifest: DutyPrChangedPathManifest): string {
  return JSON.stringify([manifest.version, manifest.baseSha, manifest.candidateSha, manifest.treeSha, manifest.diffDigest, manifest.entries.map(entry => [entry.path, entry.status])])
}

/** Sorted by UTF-16 code unit, which is total and identical on every runtime. */
export function sortDutyPrChangedPaths(entries: readonly DutyPrChangedPathEntry[]): DutyPrChangedPathEntry[] {
  return [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/**
 * Validates an untrusted manifest's SHAPE only: exact keys, version, bounds,
 * strictly ascending unique paths (case-insensitively unique too) and known
 * statuses. Path SAFETY is a separate decision (`isDutyPrChangedPathAllowed`),
 * so a caller can tell "malformed" from "unsafe".
 */
export function parseDutyPrPathManifest(value: unknown): DutyPrChangedPathManifest | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  if (Object.keys(v).length !== MANIFEST_KEYS.length || !MANIFEST_KEYS.every(key => Object.hasOwn(v, key))) return null
  if (v.version !== DUTY_PR_PATH_MANIFEST_VERSION || typeof v.baseSha !== 'string' || !MANIFEST_SHA.test(v.baseSha) || typeof v.candidateSha !== 'string' || !MANIFEST_SHA.test(v.candidateSha)
    || typeof v.treeSha !== 'string' || !MANIFEST_SHA.test(v.treeSha) || typeof v.diffDigest !== 'string' || !MANIFEST_DIGEST.test(v.diffDigest)) return null
  if (!Array.isArray(v.entries) || v.entries.length > DUTY_PR_PATH_MANIFEST_MAX_ENTRIES) return null
  const entries: DutyPrChangedPathEntry[] = []
  const folded = new Set<string>()
  let previous: string | null = null
  for (const raw of v.entries as unknown[]) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
    const e = raw as Record<string, unknown>
    if (Object.keys(e).length !== 2 || typeof e.path !== 'string' || (e.status !== 'A' && e.status !== 'M' && e.status !== 'D' && e.status !== 'T')) return null
    if (e.path.length === 0 || utf8Bytes(e.path) > DUTY_PR_PATH_MAX_BYTES || /[\x00]/.test(e.path)) return null
    if (previous !== null && !(previous < e.path)) return null
    const key = e.path.toLowerCase()
    if (folded.has(key)) return null
    folded.add(key)
    previous = e.path
    entries.push({ path: e.path, status: e.status })
  }
  const manifest: DutyPrChangedPathManifest = { version: DUTY_PR_PATH_MANIFEST_VERSION, baseSha: v.baseSha, candidateSha: v.candidateSha, treeSha: v.treeSha, diffDigest: v.diffDigest, entries }
  if (utf8Bytes(canonicalDutyPrPathManifest(manifest)) > DUTY_PR_PATH_MANIFEST_MAX_BYTES) return null
  return manifest
}

/** First path the shared predicate refuses, or null when every entry is allowed. */
export function firstDeniedDutyPrPath(manifest: DutyPrChangedPathManifest): string | null {
  return manifest.entries.find(entry => !isDutyPrChangedPathAllowed(entry.path))?.path ?? null
}
