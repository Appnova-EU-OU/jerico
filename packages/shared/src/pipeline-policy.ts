import { isAgentKey, PIPELINE_SEAT_TYPES, type PipelinePair, type PipelineSchemaPayload, type PipelineSeatType, type PipelineSlot } from './types.js'
import { isValidModelId } from './agent-models.js'
export type PipelineValidationCode = 'schema_invalid' | 'seat_type_missing' | 'coder_count' | 'lead_count' | 'insufficient_model_diversity' | 'lean_required' | 'reviewer_equals_coder_pair' | 'seat_model_unavailable' | 'inventory_unknown' | 'agent_not_offered' | 'fallback_breaks_diversity'
export interface PipelineValidationIssue {
  code: PipelineValidationCode
  seatType?: PipelineSeatType
}
export const PIPELINE_AGENTS = ['codex', 'claude'] as const
export type PipelineInventorySource = 'announced' | 'catalog'
// Missing entries are still unknown. An explicit null agent was not detected.
export type PipelineInventory = Partial<Record<typeof PIPELINE_AGENTS[number], {
  models: readonly string[]
  source: PipelineInventorySource
} | null>> | null

export interface PipelineSeatSnapshot extends PipelineSchemaPayload {
  // Older disabled policies predate provenance and have only the roster.
  inventorySources?: Array<PipelinePair & { source: PipelineInventorySource }>
}

export type PipelineLiveVerification = 'auto' | 'attended' | 'off'
export type PipelinePolicyDraft = {
  daemonId: string
  lean: boolean
  budget: PipelineBudget
  liveVerification?: PipelineLiveVerification
} & ({ schemaId: string; expectedSchemaDigest: string } | { roster: PipelineSchemaPayload })
export const PIPELINE_MAX_CORRECTIONS = 2
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const keys = (v: Record<string, unknown>, allowed: string[]) => Object.keys(v).every(k => allowed.includes(k))
export interface PipelineLiveFailure { criterion: string; evidence: string }

// Reserve space for the rest of the 16 Ki-character brief and frozen finding metadata.
const PIPELINE_LIVE_FAILURES_MAX_SERIALIZED_LENGTH = 8192
const controlCharacter = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

export function validPipelineLiveFailures(value: unknown): value is PipelineLiveFailure[] {
  return Array.isArray(value) && value.length <= 10 && value.every(item =>
    object(item) && Object.keys(item).length === 2 && typeof item.criterion === 'string'
    && item.criterion.trim().length > 0 && item.criterion.length <= 256 && !controlCharacter.test(item.criterion)
    && typeof item.evidence === 'string' && item.evidence.trim().length > 0 && item.evidence.length <= 1000
    && !controlCharacter.test(item.evidence),
  ) && JSON.stringify(value).length <= PIPELINE_LIVE_FAILURES_MAX_SERIALIZED_LENGTH
}

/** Identity comparison never treats capitalization or whitespace as diversity. Availability still requires an exact announced id. */
const pairKey = (p: {
  agentKey: string
  model: string
}) => JSON.stringify([p.agentKey.trim().toLowerCase(), p.model.trim().toLowerCase()])
const clash = new Set<PipelineSeatType>(['diagnosis', 'spec', 'reviewer'])

function fallbacksBreakDiversity(slots: PipelineSlot[], minimum: number): boolean {
  if (!slots.some(slot => slot.fallbacks?.length)) return false
  const options = slots.map(slot => [slot, ...(slot.fallbacks ?? [])].map(pairKey))
  // Every combination contains a pair from the first slot. If that pair
  // doesn't cover all slots, any two-pair combination must use a pair from
  // the first uncovered slot. Each slot offers at most three choices.
  return options[0]!.some(first => {
    const uncovered = options.find(choices => !choices.includes(first))
    if (!uncovered) return true
    return minimum === 3 && uncovered.some(second =>
      options.every(choices => choices.includes(first) || choices.includes(second)))
  })
}
export function isPipelineSchemaPayload(value: unknown): value is PipelineSchemaPayload {
  if (!object(value) || !keys(value, ['version', 'groups']) || value.version !== 2 || !Array.isArray(value.groups) || value.groups.length > 8)
    return false
  const seen = new Set<string>()
  return value.groups.every(g => {
    if (!object(g) || !keys(g, ['name', 'color', 'seatType', 'slots']) || typeof g.name !== 'string' || !g.name.trim() || g.name.length > 80 || typeof g.seatType !== 'string' || !PIPELINE_SEAT_TYPES.includes(g.seatType as PipelineSeatType) || seen.has(g.seatType) || (g.color !== undefined && (typeof g.color !== 'string' || !/^#[a-f\d]{6}$/i.test(g.color))) || !Array.isArray(g.slots) || g.slots.length > 50)
      return false
    seen.add(g.seatType)
    return g.slots.every(s => object(s) && keys(s, ['agentKey', 'model', 'count', 'fallbacks']) && typeof s.agentKey === 'string' && isAgentKey(s.agentKey) && typeof s.model === 'string' && isValidModelId(s.model) && Number.isSafeInteger(s.count) && Number(s.count) >= 1 && Number(s.count) <= 50 && (s.fallbacks === undefined || (Array.isArray(s.fallbacks) && s.fallbacks.length <= 2 && s.fallbacks.every(p => object(p) && keys(p, ['agentKey', 'model']) && typeof p.agentKey === 'string' && isAgentKey(p.agentKey) && typeof p.model === 'string' && isValidModelId(p.model)))))
  })
}
/** Shared pure rules; the server supplies the authoritative machine inventory at save (and later arm). */
export function validatePipelineRoster(input: {
  roster: unknown
  lean: boolean
  available: PipelineInventory
  liveVerification?: PipelineLiveVerification
}): PipelineValidationIssue[] {
  if (!isPipelineSchemaPayload(input.roster)) {
    const roster = input.roster
    if (object(roster) && roster.version === 2 && Array.isArray(roster.groups) && roster.groups.length <= PIPELINE_SEAT_TYPES.length) {
      const groups = roster.groups
      const invalidStages = PIPELINE_SEAT_TYPES.filter(seatType => {
        const matching = groups.filter(group => object(group) && group.seatType === seatType)
        return !isPipelineSchemaPayload({ version: 2, groups: matching })
      })
      if (invalidStages.length) return invalidStages.map(seatType => ({ code: 'schema_invalid', seatType }))
    }
    return [{ code: 'schema_invalid' }]
  }
  const errors: PipelineValidationIssue[] = []
  const add = (code: PipelineValidationCode, seatType?: PipelineSeatType) => { if (!errors.some(e => e.code === code && e.seatType === seatType))
    errors.push({ code, ...(seatType ? { seatType } : {}) }); }
  const groups = input.roster.groups
  for (const seatType of PIPELINE_SEAT_TYPES) {
    const slots = groups.find(g => g.seatType === seatType)?.slots ?? []
    const count = slots.reduce((n, s) => n + s.count, 0)
    const optional = seatType === 'confirm' || (seatType === 'live_verifier' && (input.liveVerification !== 'auto'))
    if (!optional && !count)
      add('seat_type_missing', seatType)
    if (seatType === 'coder' && count !== 1)
      add('coder_count', seatType)
    if (seatType === 'lead' && count !== 1)
      add('lead_count', seatType)
    if (clash.has(seatType)) {
      const distinct = new Set(slots.map(pairKey)).size
      const minimum = input.lean ? 2 : 3
      if (distinct < 2)
        add('insufficient_model_diversity', seatType)
      else if (distinct < minimum)
        add('lean_required', seatType)
      if (fallbacksBreakDiversity(slots, minimum))
        add('fallback_breaks_diversity', seatType)
    }
    for (const s of slots)
      for (const p of [s, ...(s.fallbacks ?? [])]) {
        if (p.agentKey !== 'claude' && p.agentKey !== 'codex') {
          add('agent_not_offered', seatType)
          continue
        }
        const entry = input.available?.[p.agentKey]
        if (entry === null)
          add('agent_not_offered', seatType)
        else if (!entry)
          add('inventory_unknown', seatType)
        else if (!entry.models.includes(p.model))
          add('seat_model_unavailable', seatType)
      }
  }
  const coder = groups.find(g => g.seatType === 'coder')?.slots[0]
  const reviewers = groups.find(g => g.seatType === 'reviewer')?.slots ?? []
  if (coder && reviewers.length) {
    if (reviewers.every(p => pairKey(p) === pairKey(coder)))
      add('reviewer_equals_coder_pair', 'reviewer')
    for (const c of [coder, ...(coder.fallbacks ?? [])]) {
      if (reviewers.every(s => [s, ...(s.fallbacks ?? [])].some(p => pairKey(p) === pairKey(c))) && (coder.fallbacks?.length || reviewers.some(s => s.fallbacks?.length)))
        add('fallback_breaks_diversity', 'reviewer')
    }
  }
  return errors
}
export interface PipelineBudget {
  issuesPerNight: number
  launchesPerRun: number
  launchesPerNight: number
  corrections: number
  concurrentPanels: number
  runEnvelopeMinutes: number
  stageDeadlines: Record<PipelineSeatType, number>
}
export function pipelineBudgetDefaults(lean = false, machineCapacity?: number): PipelineBudget {
  return { issuesPerNight: 1, launchesPerRun: lean ? 14 : 18, launchesPerNight: lean ? 15 : 20, corrections: 1, concurrentPanels: machineCapacity === undefined ? 4 : Math.max(2, Math.min(4, machineCapacity - 2)), runEnvelopeMinutes: 240, stageDeadlines: { lead: 25, diagnosis: 25, spec: 25, validator: 30, coder: 60, live_verifier: 30, reviewer: 25, confirm: 25 } }
}
export const PIPELINE_BUDGET_BOUNDS = { issuesPerNight: [0, 5], launchesPerRun: [10, 40], launchesPerNight: [10, 60], corrections: [0, PIPELINE_MAX_CORRECTIONS], concurrentPanels: [2, 12], runEnvelopeMinutes: [60, 480] } as const
export function validatePipelineBudget(value: unknown): string[] {
  if (!object(value))
    return ['budget']
  const errors: string[] = []
  if (!keys(value, [...Object.keys(PIPELINE_BUDGET_BOUNDS), 'stageDeadlines']))
    errors.push('budget')
  for (const [k, [min, max]] of Object.entries(PIPELINE_BUDGET_BOUNDS))
    if (!Number.isSafeInteger(value[k]) || Number(value[k]) < min || Number(value[k]) > max)
      errors.push(k)
  const deadlines = value.stageDeadlines
  if (!object(deadlines) || !keys(deadlines, [...PIPELINE_SEAT_TYPES]) || PIPELINE_SEAT_TYPES.some(s => !Number.isSafeInteger(deadlines[s]) || Number(deadlines[s]) < 1 || Number(deadlines[s]) > Number(value.runEnvelopeMinutes)))
    errors.push('stageDeadlines')
  return errors
}
export interface FlowPipelinePolicy extends PipelineBudget {
  generation: number
  enabled: false
  schemaId: string
  daemonId: string
  lean: boolean
  liveVerification: PipelineLiveVerification
  seatSnapshot: PipelineSeatSnapshot
  seatSnapshotDigest: string
  schemaDigest: string
}
export function pipelineLaunchArithmetic(roster: PipelineSchemaPayload, liveVerification: PipelineLiveVerification = 'attended'): {
  firstPass: number
  correction: number
} {
  const n = (s: PipelineSeatType) => roster.groups.filter(g => g.seatType === s).reduce((sum, g) => sum + g.slots.reduce((sum, s) => sum + s.count, 0), 0)
  const live = liveVerification === 'auto' ? n('live_verifier') : 0
  return { firstPass: PIPELINE_SEAT_TYPES.filter(s => s !== 'confirm').reduce((sum, s) => sum + (s === 'live_verifier' ? live : n(s)), 0), correction: n('coder') + live + n('reviewer') }
}
export function isFlowPipelinePolicy(value: unknown): value is FlowPipelinePolicy {
  if (!object(value))
    return false
  const snapshot = value.seatSnapshot
  if (!object(snapshot) || !keys(snapshot, ['version', 'groups', 'inventorySources']) || !isPipelineSchemaPayload({ version: snapshot.version, groups: snapshot.groups }))
    return false
  const sources = snapshot.inventorySources
  if (sources !== undefined && (!Array.isArray(sources) || !sources.every(entry => object(entry)
    && typeof entry.agentKey === 'string' && isAgentKey(entry.agentKey)
    && typeof entry.model === 'string' && isValidModelId(entry.model)
    && (entry.source === 'announced' || entry.source === 'catalog'))))
    return false
  return Number.isSafeInteger(value.generation) && Number(value.generation) > 0 && value.enabled === false && typeof value.schemaId === 'string' && typeof value.daemonId === 'string' && typeof value.lean === 'boolean' && (value.liveVerification === 'auto' || value.liveVerification === 'attended' || value.liveVerification === 'off') && typeof value.seatSnapshotDigest === 'string' && /^[a-f0-9]{64}$/.test(value.seatSnapshotDigest) && typeof value.schemaDigest === 'string' && /^[a-f0-9]{64}$/.test(value.schemaDigest) && validatePipelineBudget({ issuesPerNight: value.issuesPerNight, launchesPerRun: value.launchesPerRun, launchesPerNight: value.launchesPerNight, corrections: value.corrections, concurrentPanels: value.concurrentPanels, runEnvelopeMinutes: value.runEnvelopeMinutes, stageDeadlines: value.stageDeadlines }).length === 0
}
