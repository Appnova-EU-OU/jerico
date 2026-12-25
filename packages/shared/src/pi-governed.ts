// ============================================================================
// Governed Pi: the contract between server, daemon and MCP child
// ============================================================================
//
// A governed Pi panel has a role, a project and a credential that the server
// signed for both. Every other Pi panel is manual. This module is pure code
// without Node APIs, because the browser bundle loads the same entry point.
import { splitPiModelId } from './agent-models.js'
import type { RulesInjection } from './rules-protocol.js'
import { isPiThinkingLevel, isSpawnAttemptId, type PiThinkingLevel, type SpawnAttemptId } from './types.js'

/** Claim 4 of a governed panel credential. */
export const PI_GOVERNED_SCOPE = 'pi_governed_v1'
/** Checked Pi versions. The daemon also holds the hash of each one. */
export const PI_GOVERNED_VERSIONS = ['1.7.0'] as const

export const PI_LIMITS = {
  /** JSON part of one control frame. */
  frameBytes: 1_048_576,
  /** `submit.text` in UTF-8. */
  submitTextBytes: 262_144,
  /** `systemPrompt` in UTF-8. */
  systemPromptBytes: 131_072,
  /** Accepted texts that wait for their turn. */
  waitingTexts: 8,
  /** `dispatchId`s kept per process, never evicted. */
  dispatchIds: 4096,
  /** Deliveries in one roster entry. */
  rosterDeliveries: 256,
  /** One file tool result: bytes or lines, whichever comes first. */
  fileResultBytes: 262_144,
  fileResultLines: 2000,
  /** Running file or git requests. */
  fileRequests: 4,
} as const

// ── Profiles ─────────────────────────────────────────────────────────────────

export const PI_PROFILES = ['orchestrator', 'planner', 'reviewer', 'developer', 'executor'] as const
export type PiProfile = typeof PI_PROFILES[number]

/** The panel role is the profile. Roles without a profile cannot be governed. */
export function piProfileForRole(role: unknown): PiProfile | undefined {
  return (PI_PROFILES as readonly unknown[]).includes(role) ? role as PiProfile : undefined
}

export const PI_PROFILE_ACCESS: Record<PiProfile, { files: 'read' | 'write'; shell: boolean }> = {
  orchestrator: { files: 'read',  shell: false },
  planner:      { files: 'read',  shell: false },
  reviewer:     { files: 'read',  shell: false },
  developer:    { files: 'write', shell: true },
  executor:     { files: 'write', shell: true },
}

const PI_WORKER_TOOLS = [
  'bridge_get_my_task', 'bridge_complete_free_task', 'bridge_get_task_steers', 'bridge_ack_task_steer', 'bridge_record_event',
] as const
const PI_ORCHESTRATOR_TOOLS = [
  'bridge_get_my_task', 'bridge_list_agents', 'bridge_dispatch_brief', 'bridge_get_free_task_outcome',
  'bridge_work', 'bridge_spawn_worker', 'bridge_kill_agent', 'bridge_get_agent_status', 'bridge_agent_is_idle',
  'bridge_peek_panel', 'bridge_send_message', 'bridge_list_pi_models', 'bridge_list_agent_models',
  'bridge_record_event', 'bridge_get_project_events', 'bridge_get_project_memory',
] as const

/** Exactly the Bridge tools that the MCP child registers and the adapter expects. */
export function piToolsForProfile(profile: PiProfile): readonly string[] {
  return profile === 'orchestrator' ? PI_ORCHESTRATOR_TOOLS : PI_WORKER_TOOLS
}

// ── Manual and governed ──────────────────────────────────────────────────────

export interface PiPanelFacts {
  agentKey: string
  role?: string | null
  workspaceId?: string | null
  projectId?: string | null
  spawnAttemptId?: string | null
}

/** Says what a panel is. It never admits a request: the signed claims do that. */
export function isGovernedPi(panel: PiPanelFacts | null | undefined): boolean {
  return panel?.agentKey === 'pi' && piProfileForRole(panel.role) !== undefined
    && !!panel.workspaceId && !!panel.projectId && !!panel.spawnAttemptId
}

/** Every Pi panel that is not fully governed. The closed case. */
export function isManualPi(panel: PiPanelFacts | null | undefined): boolean {
  return panel?.agentKey === 'pi' && !isGovernedPi(panel)
}

// ── Credential claims ────────────────────────────────────────────────────────

export interface PiGovernedClaims {
  userId: string
  daemonId: string
  agentId: string
  spawnAttemptId: SpawnAttemptId
  workspaceId: string
  projectId: string
  profile: PiProfile
}

/** The 8-field payload `[userId, daemonId, agentId, spawnAttemptId, scope, workspaceId, projectId, profile]`. */
export function parsePiGovernedClaims(payload: unknown): PiGovernedClaims | null {
  if (!Array.isArray(payload) || payload.length !== 8) return null
  if (!payload.every(value => typeof value === 'string' && value.length > 0 && value.length <= 512)) return null
  const [userId, daemonId, agentId, spawnAttemptId, scope, workspaceId, projectId, role] =
    payload as [string, string, string, string, string, string, string, string]
  const profile = piProfileForRole(role)
  if (scope !== PI_GOVERNED_SCOPE || !profile || !isSpawnAttemptId(spawnAttemptId)) return null
  return { userId, daemonId, agentId, spawnAttemptId, workspaceId, projectId, profile }
}

/**
 * The claims of a governed credential WITHOUT a check of its MAC. The daemon
 * and the MCP child use it to compare claims with their launch. Only the server
 * can verify a credential, so this result never authorizes anything.
 */
export function readUnverifiedPiGovernedClaims(token: unknown): PiGovernedClaims | null {
  if (typeof token !== 'string' || token.length > 4096) return null
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== 'jpc1'
    || !/^[A-Za-z0-9_-]+$/.test(parts[1]!) || !/^[A-Za-z0-9_-]{43}$/.test(parts[2]!)) return null
  try {
    const binary = atob(parts[1]!.replaceAll('-', '+').replaceAll('_', '/'))
    return parsePiGovernedClaims(JSON.parse(decodeUtf8(Uint8Array.from(binary, char => char.charCodeAt(0)))))
  } catch {
    return null
  }
}

// ── Launch ───────────────────────────────────────────────────────────────────

/** server → daemon, on `spawn`. Never together with `piManualV1`. */
export interface PiGovernedLaunchV1 { v: 1; profile: PiProfile }

/** The complete spawn frame of a governed panel, as `piGovernedSpawnRefusal` accepts it. */
export interface PiGovernedSpawnFrame {
  type: 'spawn'
  piGovernedV1: PiGovernedLaunchV1
  agentKey: 'pi'
  /** Equal to `piGovernedV1.profile` and to the profile in the credential. */
  role: PiProfile
  agentId: string
  daemonId: string
  spawnAttemptId: SpawnAttemptId
  workspaceId: string
  projectId: string
  cols: number
  rows: number
  /** Exact `provider/model`. */
  model: string
  piEffort?: PiThinkingLevel
  /** Absolute. The only source of the working directory. */
  daemonLocalPath: string
  /** Role text, then workspace text, then the rules. Contains `rules.text`. */
  systemPrompt: string
  rules: RulesInjection
  panelCredential: string
  /** Allowed, and ignored by the governed launch. */
  orchestratorOwned?: boolean
  cwd?: string
  daemonBindingSetVia?: string | null
  repoUrl?: string
}

/** `message` of `SPAWN_FAILED`, and `error` of the REST answer. */
export const PI_GOVERNED_LAUNCH_REFUSALS = [
  'pi_governed_unavailable', 'pi_governed_request_invalid', 'pi_role_unsupported',
  'pi_model_required', 'pi_model_invalid', 'pi_model_unavailable', 'pi_model_inventory_unavailable',
  'pi_effort_invalid', 'pi_effort_unavailable', 'pi_effort_unsupported', 'pi_runtime_unverified',
] as const
export type PiGovernedLaunchRefusal = typeof PI_GOVERNED_LAUNCH_REFUSALS[number]

const governedSpawnFields: ReadonlySet<string> = new Set<keyof PiGovernedSpawnFrame>([
  'type', 'piGovernedV1', 'agentKey', 'role', 'agentId', 'daemonId', 'spawnAttemptId', 'workspaceId', 'projectId',
  'cols', 'rows', 'model', 'piEffort', 'daemonLocalPath', 'systemPrompt', 'rules', 'panelCredential',
  'orchestratorOwned', 'cwd', 'daemonBindingSetVia', 'repoUrl',
])

/**
 * Checks the shape of a governed spawn frame: the server after enrichment, the
 * daemon on receipt. A field with the value `undefined` counts as absent.
 */
export function piGovernedSpawnRefusal(frame: unknown): Extract<PiGovernedLaunchRefusal,
  'pi_governed_request_invalid' | 'pi_role_unsupported' | 'pi_model_required' | 'pi_model_invalid' | 'pi_effort_invalid'
> | undefined {
  const invalid = 'pi_governed_request_invalid'
  if (!isRecord(frame) || frame.type !== 'spawn' || frame.agentKey !== 'pi'
    || Object.entries(frame).some(([key, value]) => value !== undefined && !governedSpawnFields.has(key))
    || frame.daemonBindingSetVia === 'sched_worktree') return invalid

  if (typeof frame.role !== 'string') return invalid
  const profile = piProfileForRole(frame.role)
  if (!profile) return 'pi_role_unsupported'
  const launch = frame.piGovernedV1
  if (!isRecord(launch) || launch.v !== 1 || launch.profile !== profile) return invalid

  if (frame.model === undefined) return 'pi_model_required'
  if (!splitPiModelId(frame.model)) return 'pi_model_invalid'
  if (frame.piEffort !== undefined && !isPiThinkingLevel(frame.piEffort)) return 'pi_effort_invalid'

  if (!isCount(frame.cols) || !isCount(frame.rows)) return invalid
  if (typeof frame.daemonLocalPath !== 'string' || !frame.daemonLocalPath.startsWith('/')) return invalid

  const { rules, systemPrompt } = frame
  if (!isRecord(rules) || !isText(rules.packId) || !isCount(rules.packVersion) || !isText(rules.digest)
    || !isText(rules.text) || !isCount(rules.chars)) return invalid
  if (typeof systemPrompt !== 'string' || !systemPrompt.includes(rules.text)
    || encodeUtf8(systemPrompt).length > PI_LIMITS.systemPromptBytes) return invalid

  // The claims are text of 1 to 512 characters, so equality also checks the frame's own ids.
  const claims = readUnverifiedPiGovernedClaims(frame.panelCredential)
  if (!claims || claims.profile !== profile || claims.daemonId !== frame.daemonId || claims.agentId !== frame.agentId
    || claims.spawnAttemptId !== frame.spawnAttemptId || claims.workspaceId !== frame.workspaceId
    || claims.projectId !== frame.projectId) return invalid
}

// ── Roster and delivery ──────────────────────────────────────────────────────

export const PI_DELIVERY_REASONS = [
  'pi_stale_instance', 'pi_dispatch_invalid', 'pi_text_too_large',
  'pi_queue_full', 'pi_ledger_full', 'pi_not_ready', 'pi_ended', 'pi_not_received',
] as const
export type PiDeliveryReason = typeof PI_DELIVERY_REASONS[number]
export type PiDeliveryState = 'pending' | 'accepted' | 'refused'
export interface PiDeliveryReport { dispatchId: string; state: PiDeliveryState; reason?: PiDeliveryReason }

/** daemon → server, on each governed panel in `daemon_resync`. */
export interface PiGovernedRosterV1 {
  v: 1
  profile: PiProfile
  /** Every unresolved delivery, then the newest resolved ones, at most 256 in total. */
  deliveries: PiDeliveryReport[]
  /** True when a resolved delivery was left out. Absence then proves nothing. */
  truncated: boolean
}

// ── Control frames inside the daemon's machine ───────────────────────────────

/** daemon → supervisor. The supervisor forwards all but `stop` to the model process. */
export type PiControlDown =
  | { v: 1; seq: number; t: 'start'; profile: PiProfile; provider: string; modelId: string; effort?: PiThinkingLevel; systemPrompt: string; rulesDigest: string; rulesText: string }
  | { v: 1; seq: number; t: 'submit'; dispatchId: string; kind: 'brief' | 'message' | 'user' | 'notice'; text: string; sha256: string }
  | { v: 1; seq: number; t: 'rules'; digest: string; text: string }
  | { v: 1; seq: number; t: 'stop' }

/** supervisor → daemon. All but `hello` and `fatal` come from the model process. */
export type PiControlUp =
  | { v: 1; seq: number; t: 'hello'; secret: string; pid: number }
  | { v: 1; seq: number; t: 'ready'; provider: string; modelId: string; effort: string | null; promptSha256: string; rulesTextDigest: string; tools: string[] }
  | { v: 1; seq: number; t: 'accepted'; dispatchId: string }
  | { v: 1; seq: number; t: 'refused'; dispatchId: string; reason: PiDeliveryReason }
  | { v: 1; seq: number; t: 'turn'; state: 'started' | 'ended' | 'failed'; dispatchId: string }
  | { v: 1; seq: number; t: 'rules_applied'; digest: string; textDigest: string }
  | { v: 1; seq: number; t: 'fatal'; code: string }

/** model process → supervisor, read-only profiles. The supervisor passes `file` on to the file child. */
export type PiFileRequest =
  | { v: 1; seq: number; t: 'file'; id: number; op: 'read' | 'list' | 'search'; args: Record<string, string | number | boolean> }
  | { v: 1; seq: number; t: 'git'; id: number; op: 'diff' | 'show' | 'log' | 'status'; args: Record<string, string | number | boolean> }
export type PiFileResult = { v: 1; seq: number; t: 'result'; id: number; ok: boolean; text: string; truncated: boolean }

type AnyControlFrame = PiControlDown | PiControlUp | PiFileRequest | PiFileResult

/**
 * The frame types of each direction. Every direction counts its own `seq`, so
 * the supervisor encodes a forwarded frame again instead of copying its bytes.
 */
export const PI_CONTROL_LINKS = {
  daemonToSupervisor: ['start', 'submit', 'rules', 'stop'],
  supervisorToDaemon: ['hello', 'ready', 'accepted', 'refused', 'turn', 'rules_applied', 'fatal'],
  supervisorToModel: ['start', 'submit', 'rules', 'result'],
  modelToSupervisor: ['ready', 'accepted', 'refused', 'turn', 'rules_applied', 'file', 'git'],
  supervisorToFileChild: ['file'],
  fileChildToSupervisor: ['result'],
} as const satisfies Record<string, readonly AnyControlFrame['t'][]>
export type PiControlLink = keyof typeof PI_CONTROL_LINKS
export type PiControlFrame<L extends PiControlLink> = Extract<AnyControlFrame, { t: typeof PI_CONTROL_LINKS[L][number] }>

type WithoutHeader<F> = F extends AnyControlFrame ? Omit<F, 'v' | 'seq'> : never
/** A frame as the caller writes it. The encoder adds `v` and `seq`. */
export type PiControlBody<L extends PiControlLink> = WithoutHeader<PiControlFrame<L>>

/** The frame is larger than `PI_LIMITS.frameBytes`. Nothing was sent and no number was used. */
export class PiControlFrameError extends Error {
  constructor(readonly bytes: number) {
    super(`pi control frame too large: ${bytes} bytes`)
    this.name = 'PiControlFrameError'
  }
}

/** Frames for one direction of one connection: a 4-byte big-endian length, then UTF-8 JSON. */
export class PiControlEncoder<L extends PiControlLink> {
  private seq = 0
  constructor(readonly link: L) {}

  /**
   * Throws `PiControlFrameError` for an oversized frame. A text within its own
   * limit can still be oversized: JSON writes a control character as 6 bytes.
   */
  encode(body: PiControlBody<L>): Uint8Array {
    const json = encodeUtf8(JSON.stringify({ ...body, v: 1, seq: this.seq + 1 }))
    if (json.length > PI_LIMITS.frameBytes) throw new PiControlFrameError(json.length)
    this.seq++
    const out = new Uint8Array(4 + json.length)
    new DataView(out.buffer).setUint32(0, json.length)
    out.set(json, 4)
    return out
  }
}

export type PiControlDecodeError =
  /** Below 2 bytes or above `PI_LIMITS.frameBytes`. Reported when the length arrives. */
  | 'length_invalid'
  /** Not UTF-8, not JSON, or not an object. */
  | 'json_invalid'
  | 'version_invalid'
  /** Unknown, or not a type of this direction. */
  | 'type_unknown'
  | 'seq_invalid'
  /** A field of this type is missing or has another type. Unknown fields are ignored. */
  | 'fields_invalid'
  /** The connection closed inside a frame. */
  | 'truncated'

/**
 * Reads one direction of one connection. Every error is fatal: the receiver
 * closes the connection. The frames before the error are still returned.
 */
export class PiControlDecoder<L extends PiControlLink> {
  private readonly header = new Uint8Array(4)
  private body: Uint8Array | undefined
  private filled = 0
  private seq = 0
  private error: PiControlDecodeError | undefined
  constructor(readonly link: L) {}

  push(chunk: Uint8Array): { frames: PiControlFrame<L>[]; error?: PiControlDecodeError } {
    const frames: PiControlFrame<L>[] = []
    let at = 0
    while (!this.error && at < chunk.length) {
      const part: Uint8Array = this.body ?? this.header
      const size = Math.min(part.length - this.filled, chunk.length - at)
      part.set(chunk.subarray(at, at + size), this.filled)
      this.filled += size
      at += size
      if (this.filled < part.length) break
      this.filled = 0
      if (!this.body) {
        const length = new DataView(this.header.buffer).getUint32(0)
        if (length < 2 || length > PI_LIMITS.frameBytes) this.error = 'length_invalid'
        else this.body = new Uint8Array(length)
      } else {
        this.body = undefined
        const frame = this.read(part)
        if (typeof frame === 'string') this.error = frame
        else frames.push(frame)
      }
    }
    return this.error ? { frames, error: this.error } : { frames }
  }

  /** Call it when the connection closes. */
  end(): PiControlDecodeError | undefined {
    if (!this.error && (this.body || this.filled > 0)) this.error = 'truncated'
    return this.error
  }

  private read(bytes: Uint8Array): PiControlFrame<L> | PiControlDecodeError {
    let frame: unknown
    try {
      frame = JSON.parse(decodeUtf8(bytes))
    } catch {
      return 'json_invalid'
    }
    if (!isRecord(frame)) return 'json_invalid'
    if (frame.v !== 1) return 'version_invalid'
    if (!(PI_CONTROL_LINKS[this.link] as readonly unknown[]).includes(frame.t)) return 'type_unknown'
    if (frame.seq !== this.seq + 1) return 'seq_invalid'
    const fields = controlFields[frame.t as AnyControlFrame['t']] as Record<string, (value: unknown) => boolean>
    if (!Object.entries(fields).every(([key, valid]) => valid(frame[key]))) return 'fields_invalid'
    this.seq++
    return frame as PiControlFrame<L>
  }
}

const isString = (value: unknown): value is string => typeof value === 'string'
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean'
const isId = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0
const oneOf = (...values: readonly string[]) => (value: unknown): boolean => isString(value) && values.includes(value)
const isArgs = (value: unknown): boolean => isRecord(value)
  && Object.values(value).every(item => isString(item) || isBoolean(item) || typeof item === 'number')

const controlFields: {
  [T in AnyControlFrame['t']]: Record<Exclude<keyof Extract<AnyControlFrame, { t: T }>, 'v' | 'seq' | 't'>, (value: unknown) => boolean>
} = {
  start: {
    profile: oneOf(...PI_PROFILES), provider: isString, modelId: isString,
    effort: value => value === undefined || isPiThinkingLevel(value),
    systemPrompt: isString, rulesDigest: isString, rulesText: isString,
  },
  submit: { dispatchId: isString, kind: oneOf('brief', 'message', 'user', 'notice'), text: isString, sha256: isString },
  rules: { digest: isString, text: isString },
  stop: {},
  hello: { secret: isString, pid: isCount },
  ready: {
    provider: isString, modelId: isString, effort: value => value === null || isString(value),
    promptSha256: isString, rulesTextDigest: isString, tools: value => Array.isArray(value) && value.every(isString),
  },
  accepted: { dispatchId: isString },
  refused: { dispatchId: isString, reason: oneOf(...PI_DELIVERY_REASONS) },
  turn: { state: oneOf('started', 'ended', 'failed'), dispatchId: isString },
  rules_applied: { digest: isString, textDigest: isString },
  fatal: { code: isString },
  file: { id: isId, op: oneOf('read', 'list', 'search'), args: isArgs },
  git: { id: isId, op: oneOf('diff', 'show', 'log', 'status'), args: isArgs },
  result: { id: isId, ok: isBoolean, text: isString, truncated: isBoolean },
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/** A whole number from 1. */
function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0
}

function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

/** Throws on invalid UTF-8, and keeps a byte order mark so that JSON refuses it. */
function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
}
