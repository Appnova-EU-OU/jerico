/**
 * The stdio MCP child's context, read from the environment its panel was
 * launched with. A panel the server issued its own credential to
 * (panelCredentialV1) has BRIDGE_PANEL_CREDENTIAL and no daemon token, and
 * authenticates as exactly that panel; a panel on an older daemon has only
 * BRIDGE_TOKEN. The credential always wins, so the two never mix.
 */
import { readUnverifiedPiGovernedClaims } from '@jerico/shared'
import type { BridgeContext } from './api.js'

export type StdioContextResult =
  | { ok: true; ctx: BridgeContext }
  | { ok: false; missing: string[] }

export function stdioContextFromEnv(env: Record<string, string | undefined>): StdioContextResult {
  const token = env['BRIDGE_PANEL_CREDENTIAL'] || env['BRIDGE_TOKEN']
  const missing = [
    ...(env['BRIDGE_SERVER_URL'] ? [] : ['BRIDGE_SERVER_URL']),
    ...(token ? [] : ['BRIDGE_PANEL_CREDENTIAL or BRIDGE_TOKEN']),
    ...['BRIDGE_WORKSPACE_ID', 'BRIDGE_PROJECT_ID', 'BRIDGE_PANEL_ID'].filter(key => !env[key]),
  ]
  if (missing.length > 0 || !token) return { ok: false, missing }
  return {
    ok: true,
    ctx: {
      serverUrl:   env['BRIDGE_SERVER_URL']!,
      token,
      workspaceId: env['BRIDGE_WORKSPACE_ID']!,
      projectId:   env['BRIDGE_PROJECT_ID']!,
      agentId:     env['BRIDGE_PANEL_ID'] || undefined,
      spawnAttemptId: env['BRIDGE_SPAWN_ATTEMPT_ID'] || undefined,
      personaId:   env['BRIDGE_PERSONA_ID'] || undefined,
    },
  }
}

/**
 * `--pi-governed-stdio`: the child of a governed Pi panel. It starts only with
 * the panel's own scoped credential, and only if that credential was issued for
 * exactly this launch. The signature is the server's to check, on each request.
 */
export function piGovernedContextFromEnv(env: Record<string, string | undefined>): { ok: true; ctx: BridgeContext } | { ok: false; error: string } {
  if (env['BRIDGE_TOKEN'] !== undefined) return { ok: false, error: 'BRIDGE_TOKEN must not be set' }
  const missing = ['BRIDGE_SERVER_URL', 'BRIDGE_PANEL_CREDENTIAL', 'BRIDGE_WORKSPACE_ID', 'BRIDGE_PROJECT_ID', 'BRIDGE_PANEL_ID', 'BRIDGE_SPAWN_ATTEMPT_ID']
    .filter(key => !env[key])
  if (missing.length > 0) return { ok: false, error: `missing ${missing.join(', ')}` }
  const claims = readUnverifiedPiGovernedClaims(env['BRIDGE_PANEL_CREDENTIAL'])
  if (!claims) return { ok: false, error: 'BRIDGE_PANEL_CREDENTIAL is not a governed Pi credential' }
  if (claims.workspaceId !== env['BRIDGE_WORKSPACE_ID'] || claims.projectId !== env['BRIDGE_PROJECT_ID']
    || claims.agentId !== env['BRIDGE_PANEL_ID'] || claims.spawnAttemptId !== env['BRIDGE_SPAWN_ATTEMPT_ID']) {
    return { ok: false, error: 'BRIDGE_PANEL_CREDENTIAL was issued for another launch' }
  }
  return {
    ok: true,
    ctx: {
      serverUrl: env['BRIDGE_SERVER_URL']!, token: env['BRIDGE_PANEL_CREDENTIAL']!,
      workspaceId: claims.workspaceId, projectId: claims.projectId, agentId: claims.agentId, spawnAttemptId: claims.spawnAttemptId,
      piGoverned: { profile: claims.profile, daemonId: claims.daemonId },
    },
  }
}
