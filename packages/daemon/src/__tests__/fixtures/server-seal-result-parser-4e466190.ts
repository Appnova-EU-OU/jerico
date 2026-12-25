// Frozen copy of the seal-result parser of the SERVER AS IT WAS at commit 4e466190
// (its completion-evidence module), i.e. a server that predates the
// `answerBinding` field. Function bodies and regexes are verbatim from that commit; only the type
// imports became string aliases and the relay/daemon plumbing was dropped. It proves that a reply
// from the current daemon still parses on such a server (its parser is closed-key).
type CompletionEvidenceRecord = { marker: string; agent: string; verdict: string; exitCode?: number }
type CompletionEvidenceSealError = string
export interface ParsedSealCompletionEvidenceResult {
  requestId: string
  completionId: string
  agentId: string
  panelInstanceId: number
  sealed: boolean
  record?: CompletionEvidenceRecord
  error?: CompletionEvidenceSealError
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const REQUEST_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const AGENT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const MARKER_RE = /^[A-Z0-9][A-Z0-9_-]{0,63}_DONE$/
const VERDICT_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const SEAL_ERRORS = new Set<string>([
  'invalid_request', 'panel_instance_mismatch', 'not_registered', 'binding_mismatch',
  'wrong_task_kind', 'already_sealed', 'released', 'write_failed',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const allowedSet = new Set(allowed)
  return Object.keys(value).every(key => allowedSet.has(key))
}

function parseEnvelopeBinding(value: Record<string, unknown>): {
  requestId: string
  completionId: string
  agentId: string
  panelInstanceId: number
} | null {
  if (typeof value.requestId !== 'string' || !REQUEST_ID_RE.test(value.requestId)) return null
  if (typeof value.completionId !== 'string' || !UUID_RE.test(value.completionId)) return null
  if (typeof value.agentId !== 'string' || !AGENT_RE.test(value.agentId)) return null
  if (!Number.isSafeInteger(value.panelInstanceId) || (value.panelInstanceId as number) <= 0) return null
  return {
    requestId: value.requestId,
    completionId: value.completionId,
    agentId: value.agentId,
    panelInstanceId: value.panelInstanceId as number,
  }
}

export function parseCompletionEvidenceRecord(value: unknown): CompletionEvidenceRecord | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ['marker', 'agent', 'verdict', 'exitCode'])) return null
  if (typeof value.marker !== 'string' || !MARKER_RE.test(value.marker)) return null
  if (typeof value.agent !== 'string' || !AGENT_RE.test(value.agent)) return null
  if (typeof value.verdict !== 'string' || !VERDICT_RE.test(value.verdict)) return null
  if (value.exitCode !== undefined && (!Number.isSafeInteger(value.exitCode) || (value.exitCode as number) < 0 || (value.exitCode as number) > 255)) return null
  return value.exitCode === undefined
    ? { marker: value.marker, agent: value.agent, verdict: value.verdict }
    : { marker: value.marker, agent: value.agent, verdict: value.verdict, exitCode: value.exitCode as number }
}

export function parseSealCompletionEvidenceResult(value: unknown): ParsedSealCompletionEvidenceResult | null {
  if (!isRecord(value) || !hasOnlyKeys(value, [
    'type', 'requestId', 'completionId', 'agentId', 'panelInstanceId', 'sealed', 'record', 'error',
  ])) return null
  if (value.type !== 'seal_completion_evidence_result' || typeof value.sealed !== 'boolean') return null
  const binding = parseEnvelopeBinding(value)
  if (!binding) return null
  const record = value.record === undefined ? undefined : parseCompletionEvidenceRecord(value.record)
  if (value.sealed) {
    if (!record || value.error !== undefined) return null
    return { ...binding, sealed: true, record }
  }
  if (typeof value.error !== 'string' || !SEAL_ERRORS.has(value.error)) return null
  if (value.error !== 'already_sealed' && value.record !== undefined) return null
  if (value.error === 'already_sealed' && !record) return null
  return { ...binding, sealed: false, error: value.error, ...(record ? { record } : {}) }
}

