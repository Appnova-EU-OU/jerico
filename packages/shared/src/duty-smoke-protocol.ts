import { createHash } from 'node:crypto'

/** Server-derived immutable publication, verifier and recipe identity. */
export interface SmokeExecutionBinding {
  userId: string; daemonId: string; workspaceId: string; projectId: string; scheduleId: string; runId: string; operationId: string
  authorWorkId: string; verifierAgentId: string; verifierSpawnAttemptId: string; verifierWorkId: string; verifierSeat: string; verifierSeatId: string
  candidateRevision: number; policyGeneration: number; policyDigest: string; baseSha: string; headSha: string; treeSha: string; diffDigest: string
  recipeDigest: string; stageDigest: string; runnerDigest: string
}
type Base = { type: 'duty_smoke_command'; version: 1; requestId: string; executionId: string; binding: SmokeExecutionBinding; bindingDigest: string; payloadDigest: string }
export type DutySmokeCommand = Base & ({ action: 'start'; registeredProjectPath: string; slotKey: string } | { action: 'status' | 'cancel' })
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const exact = (v: Record<string, unknown>, fields: readonly string[]) => Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v, k))
const ids = ['userId','daemonId','workspaceId','projectId','scheduleId','runId','operationId','authorWorkId','verifierAgentId','verifierSpawnAttemptId','verifierWorkId','verifierSeat','verifierSeatId'] as const
const hashes = ['policyDigest','diffDigest','recipeDigest','stageDigest','runnerDigest'] as const
const shas = ['baseSha','headSha','treeSha'] as const
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
function canonical(v: unknown): string {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v)
  if (typeof v === 'number' && Number.isFinite(v)) return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (!object(v)) throw new TypeError('not JSON')
  return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
}
export function smokeDigest(v: unknown): string { return createHash('sha256').update(canonical(v)).digest('hex') }
export function validSmokeExecutionBinding(v: unknown): v is SmokeExecutionBinding {
  return object(v) && exact(v, [...ids, ...hashes, ...shas, 'candidateRevision', 'policyGeneration'])
    && ids.every(k => typeof v[k] === 'string' && (v[k] as string).length > 0 && (v[k] as string).length <= 256 && !/[\x00-\x1f\x7f]/.test(v[k] as string))
    && hashes.every(k => typeof v[k] === 'string' && /^[a-f0-9]{64}$/.test(v[k] as string))
    && shas.every(k => typeof v[k] === 'string' && /^[a-f0-9]{40}$/.test(v[k] as string))
    && Number.isSafeInteger(v.candidateRevision) && (v.candidateRevision as number) > 0 && Number.isSafeInteger(v.policyGeneration) && (v.policyGeneration as number) > 0
}
export function bindSmokeCommand<T extends DutySmokeCommand>(command: T): T {
  const { requestId: _request, payloadDigest: _digest, ...payload } = command
  return { ...command, payloadDigest: smokeDigest(payload) }
}
export function parseSmokeCommand(value: unknown): DutySmokeCommand | null {
  try {
    if (!object(value) || Buffer.byteLength(JSON.stringify(value)) > 65536 || value.type !== 'duty_smoke_command' || value.version !== 1 || !['start','status','cancel'].includes(value.action as string)) return null
    const fields = ['type','version','requestId','action','executionId','binding','bindingDigest','payloadDigest', ...(value.action === 'start' ? ['registeredProjectPath','slotKey'] : [])]
    if (!exact(value, fields) || typeof value.requestId !== 'string' || !uuid.test(value.requestId) || typeof value.executionId !== 'string' || !uuid.test(value.executionId) || !validSmokeExecutionBinding(value.binding) || value.bindingDigest !== smokeDigest(value.binding)) return null
    if (value.action === 'start' && (typeof value.registeredProjectPath !== 'string' || !value.registeredProjectPath.startsWith('/') || value.registeredProjectPath.length > 4096 || /[\x00-\x1f\x7f]/.test(value.registeredProjectPath) || typeof value.slotKey !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(value.slotKey) || value.slotKey === '.' || value.slotKey === '..')) return null
    const command = value as unknown as DutySmokeCommand
    return typeof value.payloadDigest === 'string' && value.payloadDigest === bindSmokeCommand(command).payloadDigest ? command : null
  } catch { return null }
}

/** Failure output is daemon-captured data, never publication authority. */
export interface SmokeFailureDiagnostic {
  version: 1; trust: 'untrusted_daemon_diagnostic'; phase: string; step: string | null
  exitCode: number | null; timedOut: boolean | null; excerpt: string
}
export function scrubSmokeDiagnostic(value: string): string {
  const cleaned = value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/(?:[A-Za-z]:[\\/]|\/(?:Users|home|private|tmp|var|opt|etc|srv|mnt|Volumes|root|usr|Library|Applications|System|nix|workspace|data|builds)\b)[^\s"'`)]*/g, '<path>')
    .replace(/(Bearer\s+)[^\s"']+/gi, '$1<redacted>')
    .replace(/((?:token|password|secret|api[_-]?key|authorization)["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, '$1<redacted>')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1<redacted>@')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
  let text = Buffer.from(cleaned, 'utf8').subarray(0, 2048).toString('utf8')
  while (Buffer.byteLength(text) > 2048) text = text.slice(0, -1)
  return text.trim() || '(no diagnostic output)'
}
export function parseSmokeFailure(value: unknown): SmokeFailureDiagnostic | null {
  if (!object(value) || !exact(value, ['version','trust','phase','step','exitCode','timedOut','excerpt']) || value.version !== 1 || value.trust !== 'untrusted_daemon_diagnostic'
    || typeof value.phase !== 'string' || !/^(?:(?:before|after)\/[A-Za-z0-9._-]{1,48}|live\/(?:port_free|started|ready|check|terminated|gone)|execution\/(?:preparation|cancelled|guard|cleanup|incomplete))$/.test(value.phase)
    || (value.step !== null && (typeof value.step !== 'string' || !/^[A-Za-z0-9._-]{1,48}$/.test(value.step)))
    || (value.exitCode !== null && !Number.isSafeInteger(value.exitCode)) || (value.timedOut !== null && typeof value.timedOut !== 'boolean')
    || typeof value.excerpt !== 'string' || Buffer.byteLength(value.excerpt) > 2048) return null
  return { ...value, excerpt: scrubSmokeDiagnostic(value.excerpt) } as unknown as SmokeFailureDiagnostic
}
