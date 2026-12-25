// ============================================================================
// Bootstrap Prompt — Small spawn-time instruction for pull-default architecture
// ============================================================================

import { AGENT_ROLES } from './types.js'
import type { AgentRole } from './types.js'

export function buildBootstrapPrompt(role: AgentRole): string {
  if (!AGENT_ROLES.includes(role)) {
    throw new Error(`buildBootstrapPrompt: unknown role "${role}"`)
  }
  const blueprintNudge = role === 'orchestrator'
    ? `\n\nOn your first message, call bridge_get_blueprint: if the project blueprint is empty, warn the user, and ask to update it whenever a feature completes.`
    : ''
  return `You are running as role="${role}" in the Bridge orchestration system.

Your binding rules are the [JERICO RULES] block the server places in this system
prompt. They are delivered again after context compaction and inside any
rules_stale refusal; follow the most recent copy you have.

Your operating manual (procedures, tool reference, error recovery) is stored in
the workspace database. Load it once per context: if its text is not in this
conversation yet, call this MCP tool before any other action:
    bridge_get_role_prompt({ role: "${role}" })

A new message or a [BRIDGE-ORCH] notice starts a new turn, not a new session: do
not load the manual again for one. Load it again only after context compaction,
after a rules_stale refusal, or when Bridge tells you that your role changed.

Follow the manual for procedures; where it differs from the JERICO RULES block,
the rules win.

If bridge_get_role_prompt is unavailable, keep following the JERICO RULES block,
do not improvise procedures the manual would define, and tell the user the manual
could not be loaded.${blueprintNudge}`
}

