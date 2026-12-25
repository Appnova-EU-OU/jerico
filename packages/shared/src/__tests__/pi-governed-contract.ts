// Fixtures of the governed Pi contract. Plain data: the server tests and the
// daemon tests play the same frames. Nothing here calls the code under test,
// so the bytes and tokens below are built by hand.
import type { ClaudeDeliveryVerdict } from '../claude-delivery.js'
import type { PiControlFrame, PiControlLink, PiGovernedSpawnFrame, PiProfile } from '../pi-governed.js'
import type { PanelMeta, SpawnAttemptId } from '../types.js'

export const PI_FIXTURE = {
  userId: 'user-fixture',
  daemonId: 'd'.repeat(64),
  agentId: 'panel-fixture',
  spawnAttemptId: '11111111-1111-4111-8111-111111111111' as SpawnAttemptId,
  workspaceId: 'workspace-fixture',
  projectId: 'project-fixture',
  panelInstanceId: 3,
  dispatchId: '22222222-2222-4222-8222-222222222222',
  model: 'openai/gpt-fixture',
  rulesText: '[JERICO RULES]\n1. A fixture rule.',
} as const

export const PI_FIXTURE_PROFILES: readonly PiProfile[] = ['orchestrator', 'planner', 'reviewer', 'developer', 'executor']

/** The credential payload, before base64url and before the MAC. */
export type PiCredentialPayload = [string, string, string, string, string, string, string, string]

export function piCredentialPayload(profile: PiProfile): PiCredentialPayload {
  return [
    PI_FIXTURE.userId, PI_FIXTURE.daemonId, PI_FIXTURE.agentId, PI_FIXTURE.spawnAttemptId,
    'pi_governed_v1', PI_FIXTURE.workspaceId, PI_FIXTURE.projectId, profile,
  ]
}

/** A token with the right form and a MAC that never verifies. */
export function unsignedPiCredential(payload: unknown): string {
  const binary = Array.from(new TextEncoder().encode(JSON.stringify(payload)), byte => String.fromCharCode(byte)).join('')
  const encoded = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  return ['jpc1', encoded, 'A'.repeat(43)].join('.')
}

export function piSpawnFrame(profile: PiProfile): PiGovernedSpawnFrame {
  return {
    type: 'spawn',
    piGovernedV1: { v: 1, profile },
    agentKey: 'pi',
    role: profile,
    agentId: PI_FIXTURE.agentId,
    daemonId: PI_FIXTURE.daemonId,
    spawnAttemptId: PI_FIXTURE.spawnAttemptId,
    workspaceId: PI_FIXTURE.workspaceId,
    projectId: PI_FIXTURE.projectId,
    cols: 120,
    rows: 40,
    model: PI_FIXTURE.model,
    piEffort: 'high',
    daemonLocalPath: '/fixture/project',
    systemPrompt: `You are the ${profile}.\n\n${PI_FIXTURE.rulesText}`,
    rules: {
      packId: 'builtin', packVersion: 1, digest: 'a'.repeat(64),
      text: PI_FIXTURE.rulesText, chars: PI_FIXTURE.rulesText.length,
    },
    panelCredential: unsignedPiCredential(piCredentialPayload(profile)),
  }
}

/** Every refused frame differs from the valid reviewer frame in `change` alone. `undefined` removes the field. */
export interface InvalidPiSpawn { name: string; change: Record<string, unknown>; refusal: string }

const INVALID = 'pi_governed_request_invalid'
const reviewerClaims = (index: number, value: unknown): string => {
  const payload: unknown[] = piCredentialPayload('reviewer')
  payload[index] = value
  return unsignedPiCredential(payload)
}
const rules = piSpawnFrame('reviewer').rules

/** Exactly 131,072 bytes of UTF-8 in far fewer characters: the last prompt that is allowed. */
const promptPadding = 128 * 1024 - PI_FIXTURE.rulesText.length
export const PI_LARGEST_PROMPT = PI_FIXTURE.rulesText + 'é'.repeat(Math.floor(promptPadding / 2)) + 'x'.repeat(promptPadding % 2)

export const INVALID_PI_SPAWNS: readonly InvalidPiSpawn[] = [
  { name: 'another message type', change: { type: 'spawn_cancel' }, refusal: INVALID },
  { name: 'another agent', change: { agentKey: 'claude' }, refusal: INVALID },
  { name: 'no launch field', change: { piGovernedV1: undefined }, refusal: INVALID },
  { name: 'unknown launch version', change: { piGovernedV1: { v: 2, profile: 'reviewer' } }, refusal: INVALID },
  { name: 'profile differs from role', change: { piGovernedV1: { v: 1, profile: 'developer' } }, refusal: INVALID },
  { name: 'no role', change: { role: undefined }, refusal: INVALID },
  { name: 'role shell', change: { role: 'shell' }, refusal: 'pi_role_unsupported' },
  { name: 'role runner', change: { role: 'runner' }, refusal: 'pi_role_unsupported' },

  { name: 'no agent id', change: { agentId: undefined }, refusal: INVALID },
  { name: 'no machine id', change: { daemonId: undefined }, refusal: INVALID },
  { name: 'no attempt', change: { spawnAttemptId: undefined }, refusal: INVALID },
  { name: 'attempt is not a UUID', change: { spawnAttemptId: 'attempt', panelCredential: reviewerClaims(3, 'attempt') }, refusal: INVALID },
  { name: 'no workspace', change: { workspaceId: undefined }, refusal: INVALID },
  { name: 'no project', change: { projectId: undefined }, refusal: INVALID },
  { name: 'no columns', change: { cols: undefined }, refusal: INVALID },
  { name: 'zero rows', change: { rows: 0 }, refusal: INVALID },

  { name: 'no model', change: { model: undefined }, refusal: 'pi_model_required' },
  { name: 'model without provider', change: { model: 'gpt-fixture' }, refusal: 'pi_model_invalid' },
  { name: 'unknown effort', change: { piEffort: 'extreme' }, refusal: 'pi_effort_invalid' },

  { name: 'no local path', change: { daemonLocalPath: undefined }, refusal: INVALID },
  { name: 'null local path', change: { daemonLocalPath: null }, refusal: INVALID },
  { name: 'relative local path', change: { daemonLocalPath: 'fixture/project' }, refusal: INVALID },

  { name: 'no system prompt', change: { systemPrompt: undefined }, refusal: INVALID },
  { name: 'system prompt without the rules', change: { systemPrompt: 'You are the reviewer.' }, refusal: INVALID },
  { name: 'system prompt above 128 KiB in UTF-8', change: { systemPrompt: `${PI_LARGEST_PROMPT}x` }, refusal: INVALID },
  { name: 'no rules', change: { rules: undefined }, refusal: INVALID },
  { name: 'empty rules text', change: { rules: { ...rules, text: '', chars: 0 } }, refusal: INVALID },
  { name: 'rules without a digest', change: { rules: { ...rules, digest: undefined } }, refusal: INVALID },

  { name: 'no credential', change: { panelCredential: undefined }, refusal: INVALID },
  { name: 'credential with 4 fields', change: { panelCredential: unsignedPiCredential(piCredentialPayload('reviewer').slice(0, 4)) }, refusal: INVALID },
  { name: 'credential with 9 fields', change: { panelCredential: unsignedPiCredential([...piCredentialPayload('reviewer'), 'x']) }, refusal: INVALID },
  { name: 'credential for another machine', change: { panelCredential: reviewerClaims(1, 'other') }, refusal: INVALID },
  { name: 'credential for another panel', change: { panelCredential: reviewerClaims(2, 'other') }, refusal: INVALID },
  { name: 'credential for another attempt', change: { panelCredential: reviewerClaims(3, '33333333-3333-4333-8333-333333333333') }, refusal: INVALID },
  { name: 'credential with another scope', change: { panelCredential: reviewerClaims(4, 'pi_project_v1') }, refusal: INVALID },
  { name: 'credential for another workspace', change: { panelCredential: reviewerClaims(5, 'other') }, refusal: INVALID },
  { name: 'credential for another project', change: { panelCredential: reviewerClaims(6, 'other') }, refusal: INVALID },
  { name: 'credential for another profile', change: { panelCredential: reviewerClaims(7, 'developer') }, refusal: INVALID },

  { name: 'manual launch field', change: { piManualV1: true }, refusal: INVALID },
  { name: 'manual workspace field', change: { piWorkspaceManualV1: true }, refusal: INVALID },
  { name: 'session to resume', change: { sessionId: 'session' }, refusal: INVALID },
  { name: 'runner command', change: { runnerCmd: 'npm run dev' }, refusal: INVALID },
  { name: 'group', change: { groupId: 'group' }, refusal: INVALID },
  { name: 'persona', change: { personaId: 'persona' }, refusal: INVALID },
  { name: 'orchestrator scope', change: { orchScope: 'project' }, refusal: INVALID },
  { name: 'scheduled duty', change: { scheduledDutyV1: { version: 1, providerRevision: 1 } }, refusal: INVALID },
  { name: 'blast radius confirmation', change: { confirmBlastRadius: false }, refusal: INVALID },
  { name: 'scheduled worktree', change: { daemonBindingSetVia: 'sched_worktree' }, refusal: INVALID },
  { name: 'field nobody knows', change: { somethingNew: 1 }, refusal: INVALID },
]

// ── Delivery ─────────────────────────────────────────────────────────────────

const target = { type: 'input', agentId: PI_FIXTURE.agentId, daemonId: PI_FIXTURE.daemonId } as const
const bound = { dispatchId: PI_FIXTURE.dispatchId, panelInstanceId: PI_FIXTURE.panelInstanceId } as const

/** `data` is base64 of UTF-8 text. The brief and the composer text have more than one line. */
export const PI_INPUT_FRAMES = {
  /** "First line\nSecond line: é" */
  brief: { ...target, ...bound, data: 'Rmlyc3QgbGluZQpTZWNvbmQgbGluZTogw6k=', source: 'orchestrator', ownsSubmit: true, kind: 'brief' },
  /** "A message" */
  message: { ...target, ...bound, data: 'QSBtZXNzYWdl', source: 'orchestrator', ownsSubmit: true, kind: 'message' },
  /** "A notice" */
  notice: { ...target, data: 'QSBub3RpY2U=', source: 'orchestrator', notice: true, watchId: 'watch-fixture', kind: 'completion' },
  /** "One\nTwo" */
  composer: { ...target, ...bound, data: 'T25lClR3bw==', source: 'user' },
  /** "k" */
  typed: { ...target, data: 'aw==', source: 'user' },
} as const

interface PiVerdictFrame {
  type: 'orch_submit_state'
  agentId: string
  state: 'submitted' | 'pending'
  delivery: ClaudeDeliveryVerdict
}
const verdict = (state: PiVerdictFrame['state'], kind: ClaudeDeliveryVerdict['verdict'], reason?: string): PiVerdictFrame => ({
  type: 'orch_submit_state', agentId: PI_FIXTURE.agentId, state,
  delivery: { v: 1, dispatchId: PI_FIXTURE.dispatchId, verdict: kind, ...(reason === undefined ? {} : { reason }) },
})
export const PI_VERDICT_FRAMES = {
  accepted: verdict('submitted', 'delivered'),
  refused: verdict('pending', 'unsupported', 'pi_queue_full'),
  ended: verdict('submitted', 'unconfirmed', 'pi_ended'),
} as const

export function piRosterEntry(profile: PiProfile): PanelMeta {
  return {
    agentId: PI_FIXTURE.agentId,
    spawnAttemptId: PI_FIXTURE.spawnAttemptId,
    agentKey: 'pi',
    role: profile,
    workspaceId: PI_FIXTURE.workspaceId,
    projectId: PI_FIXTURE.projectId,
    model: PI_FIXTURE.model,
    credentialBound: true,
    mcpConfigured: true,
    panelInstanceId: PI_FIXTURE.panelInstanceId,
    startupGate: null,
    startupGatePanelInstanceId: PI_FIXTURE.panelInstanceId,
    piGovernedV1: {
      v: 1, profile, truncated: false,
      deliveries: [
        { dispatchId: PI_FIXTURE.dispatchId, state: 'pending' },
        { dispatchId: '44444444-4444-4444-8444-444444444444', state: 'accepted' },
        { dispatchId: '55555555-5555-4555-8555-555555555555', state: 'refused', reason: 'pi_text_too_large' },
      ],
    },
  }
}

// ── Control channel ──────────────────────────────────────────────────────────

/** A frame as bytes: 4-byte big-endian length, then the text as it is given. */
export function controlBytes(body: string | Uint8Array, length?: number): Uint8Array {
  const payload = typeof body === 'string' ? new TextEncoder().encode(body) : body
  const size = length ?? payload.length
  const out = new Uint8Array(4 + payload.length)
  out.set([(size >>> 24) & 255, (size >>> 16) & 255, (size >>> 8) & 255, size & 255])
  out.set(payload, 4)
  return out
}

export function joinBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}

const sha = 'b'.repeat(64)
/** One frame of every type on every link, numbered from 1. */
export const PI_CONTROL_STREAMS: { readonly [L in PiControlLink]: readonly PiControlFrame<L>[] } = {
  daemonToSupervisor: [
    { v: 1, seq: 1, t: 'start', profile: 'reviewer', provider: 'openai', modelId: 'gpt-fixture', effort: 'high', systemPrompt: `Role é\n${PI_FIXTURE.rulesText}`, rulesDigest: 'a'.repeat(64), rulesText: PI_FIXTURE.rulesText },
    { v: 1, seq: 2, t: 'submit', dispatchId: PI_FIXTURE.dispatchId, kind: 'brief', text: 'First line\nSecond line: 🙂', sha256: sha },
    { v: 1, seq: 3, t: 'rules', digest: 'c'.repeat(64), text: 'New rules' },
    { v: 1, seq: 4, t: 'stop' },
  ],
  supervisorToDaemon: [
    { v: 1, seq: 1, t: 'hello', secret: 'fixture', pid: 4242 },
    { v: 1, seq: 2, t: 'ready', provider: 'openai', modelId: 'gpt-fixture', effort: null, promptSha256: sha, rulesTextDigest: sha, tools: ['bridge_get_my_task'] },
    { v: 1, seq: 3, t: 'accepted', dispatchId: PI_FIXTURE.dispatchId },
    { v: 1, seq: 4, t: 'refused', dispatchId: PI_FIXTURE.dispatchId, reason: 'pi_queue_full' },
    { v: 1, seq: 5, t: 'turn', state: 'started', dispatchId: PI_FIXTURE.dispatchId },
    { v: 1, seq: 6, t: 'rules_applied', digest: 'c'.repeat(64), textDigest: sha },
    { v: 1, seq: 7, t: 'fatal', code: 'fixture' },
  ],
  supervisorToModel: [
    { v: 1, seq: 1, t: 'start', profile: 'developer', provider: 'openai', modelId: 'gpt-fixture', systemPrompt: 'Role', rulesDigest: 'a'.repeat(64), rulesText: 'Rules' },
    { v: 1, seq: 2, t: 'submit', dispatchId: PI_FIXTURE.dispatchId, kind: 'user', text: 'Typed', sha256: sha },
    { v: 1, seq: 3, t: 'rules', digest: 'c'.repeat(64), text: 'New rules' },
    { v: 1, seq: 4, t: 'result', id: 1, ok: true, text: 'File text', truncated: false },
  ],
  modelToSupervisor: [
    { v: 1, seq: 1, t: 'ready', provider: 'openai', modelId: 'gpt-fixture', effort: 'high', promptSha256: sha, rulesTextDigest: sha, tools: [] },
    { v: 1, seq: 2, t: 'accepted', dispatchId: PI_FIXTURE.dispatchId },
    { v: 1, seq: 3, t: 'refused', dispatchId: PI_FIXTURE.dispatchId, reason: 'pi_ledger_full' },
    { v: 1, seq: 4, t: 'turn', state: 'ended', dispatchId: PI_FIXTURE.dispatchId },
    { v: 1, seq: 5, t: 'rules_applied', digest: 'c'.repeat(64), textDigest: sha },
    { v: 1, seq: 6, t: 'file', id: 1, op: 'read', args: { path: 'README.md', offset: 0, all: true } },
    { v: 1, seq: 7, t: 'git', id: 2, op: 'status', args: {} },
  ],
  supervisorToFileChild: [
    { v: 1, seq: 1, t: 'file', id: 1, op: 'search', args: { query: 'é' } },
  ],
  fileChildToSupervisor: [
    { v: 1, seq: 1, t: 'result', id: 1, ok: false, text: 'not found', truncated: false },
  ],
}

export function controlStreamBytes(frames: readonly object[]): Uint8Array {
  return joinBytes(...frames.map(frame => controlBytes(JSON.stringify(frame))))
}

const stop = (seq: number): string => JSON.stringify({ v: 1, seq, t: 'stop' })
const submit = (change: object): string => JSON.stringify({ ...PI_CONTROL_STREAMS.daemonToSupervisor[1], seq: 1, ...change })

/** Streams on `daemonToSupervisor`. `frames` valid frames come first, then the stream is fatal. */
export interface InvalidControlStream { name: string; bytes: Uint8Array; frames: number; error: string }
export const INVALID_CONTROL_STREAMS: readonly InvalidControlStream[] = [
  { name: 'length 0', bytes: controlBytes(''), frames: 0, error: 'length_invalid' },
  { name: 'length 1', bytes: controlBytes('1'), frames: 0, error: 'length_invalid' },
  { name: 'oversized, only the header arrived', bytes: controlBytes('', 1_048_577), frames: 0, error: 'length_invalid' },
  { name: 'oversized with the top bit set', bytes: controlBytes('', 0xffff_ffff), frames: 0, error: 'length_invalid' },
  { name: 'oversized after a valid frame', bytes: joinBytes(controlBytes(stop(1)), controlBytes('', 1_048_577)), frames: 1, error: 'length_invalid' },
  { name: 'invalid JSON', bytes: controlBytes('{"v":1,'), frames: 0, error: 'json_invalid' },
  { name: 'invalid UTF-8', bytes: controlBytes(joinBytes(new TextEncoder().encode('{"v":1,"seq":1,"t":"stop","x":"'), Uint8Array.of(0xff), new TextEncoder().encode('"}'))), frames: 0, error: 'json_invalid' },
  { name: 'JSON that is not an object', bytes: controlBytes('[]'), frames: 0, error: 'json_invalid' },
  { name: 'JSON null', bytes: controlBytes('null'), frames: 0, error: 'json_invalid' },
  { name: 'wrong v', bytes: controlBytes('{"v":2,"seq":1,"t":"stop"}'), frames: 0, error: 'version_invalid' },
  { name: 'no v', bytes: controlBytes('{"seq":1,"t":"stop"}'), frames: 0, error: 'version_invalid' },
  { name: 'unknown t', bytes: controlBytes('{"v":1,"seq":1,"t":"pause"}'), frames: 0, error: 'type_unknown' },
  { name: 't of the other direction', bytes: controlBytes('{"v":1,"seq":1,"t":"hello","secret":"x","pid":1}'), frames: 0, error: 'type_unknown' },
  { name: 't from the object prototype', bytes: controlBytes('{"v":1,"seq":1,"t":"constructor"}'), frames: 0, error: 'type_unknown' },
  { name: 'seq starts at 0', bytes: controlBytes(stop(0)), frames: 0, error: 'seq_invalid' },
  { name: 'seq starts at 2', bytes: controlBytes(stop(2)), frames: 0, error: 'seq_invalid' },
  { name: 'gap in seq', bytes: joinBytes(controlBytes(stop(1)), controlBytes(stop(3))), frames: 1, error: 'seq_invalid' },
  { name: 'repeated seq', bytes: joinBytes(controlBytes(stop(1)), controlBytes(stop(1))), frames: 1, error: 'seq_invalid' },
  { name: 'seq as text', bytes: controlBytes('{"v":1,"seq":"1","t":"stop"}'), frames: 0, error: 'seq_invalid' },
  { name: 'submit without text', bytes: controlBytes(submit({ text: undefined })), frames: 0, error: 'fields_invalid' },
  { name: 'submit of an unknown kind', bytes: controlBytes(submit({ kind: 'steer' })), frames: 0, error: 'fields_invalid' },
]

/** A valid frame, then one that stops in the middle. Not fatal until the connection closes. */
export const TRUNCATED_CONTROL_STREAM = joinBytes(controlBytes(stop(1)), controlBytes(stop(2)).slice(0, -1))
