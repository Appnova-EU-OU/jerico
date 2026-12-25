// ============================================================================
// Jerico rule pack — public data consumed by the server's rules engine
// ============================================================================
//
// `builtin.v1.json` is the source of truth for Jerico's own rules; its shape
// is documented by `rule-pack.schema.json`. These types mirror that schema.
// The engine that compiles and evaluates the pack is server-side and private;
// publishing the pack lets anyone audit what constrains their agents.

import builtinPack from './builtin.v1.json' with { type: 'json' }

export type RuleMode = 'off' | 'shadow' | 'enforce'
export type RuleDecision = 'allow' | 'record' | 'warn' | 'ask' | 'refuse'
export type RuleKind =
  | 'authority' | 'safety' | 'approval' | 'capacity' | 'protocol'
  | 'routing' | 'evidence' | 'quality' | 'tracking' | 'convention'
export type RuleRole = '*' | 'orchestrator' | 'developer' | 'reviewer' | 'planner' | 'executor' | 'shell' | 'runner'
export type RuleScopeLevel = 'builtin' | 'workspace' | 'project' | 'project_member' | 'personal'

export interface RuleRemedy {
  code: string
  status: number
  message: string
}

export interface RuleCase {
  points?: string[]
  when: Record<string, unknown>
  decision: RuleDecision
  remedy?: RuleRemedy
}

export type RuleEvaluator =
  | { type: 'prose' }
  | { type: 'predicate'; points: string[]; cases: RuleCase[] }

export interface RuleSpec {
  schema: 'jerico.rule/1'
  id: string
  rev: number
  kind: RuleKind
  title: string
  intent: string
  appliesTo: { roles: RuleRole[] }
  rank: number
  text: string
  evaluator: RuleEvaluator
  mode: { default: RuleMode; floor: RuleMode }
  selfProtection?: boolean
  scope: { level: RuleScopeLevel; workspaceId: string | null; projectId: string | null; userId: string | null }
  author: { type: 'vendor' | 'user' | 'agent'; id: string; createdVia: 'release' | 'ui' | 'cli' | 'agent_draft' | 'import' }
  permissions: { write: string[]; activate: string[]; loosen: string[]; requireChannel: 'ui' | 'any' }
  conflictsWith?: Array<{ ruleId?: string; ref: string; resolution: string }>
  provenance: { sources: string[]; inventory?: string[] }
}

export interface RulePack {
  schema: 'jerico.rulepack/1'
  id: string
  version: number
  preamble: string
  footer?: string | null
  budgets: { constitution: Record<string, number> }
  rules: RuleSpec[]
}

/** Jerico's builtin rules (pack `builtin`, version 1). */
export const BUILTIN_RULE_PACK: RulePack = builtinPack as RulePack
