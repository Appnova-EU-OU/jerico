import { usesOpencodeStandalone } from '../pty/opencode-version.js'

/**
 * The one decision about which provider hooks work on which platform. Capability advertisement,
 * spawn preparation, spawn arguments and the governed-mode refusal all read it, so a provider
 * cannot be advertised on a platform where its hook commands were never written.
 *
 * Codex and Agy run process hooks through a POSIX runner: `VAR=x "script"` commands, a `#!/bin/sh`
 * script and /usr/bin/curl (rules-script.ts). Nothing on a stock Windows machine runs those, and a
 * native runner is out of scope, so they are unsupported there. OpenCode's plugin is JS using fetch
 * (opencode.ts) and Claude's delivery settings are inline curl plus a native HTTP hook
 * (claude-delivery.ts); neither depends on that runner.
 *
 * OpenCode v2 is the exception on every platform: its plugin loader rejects the v1 plugin Jerico
 * writes, so no rules hook ever runs there. Callers pass the detected OpenCode version.
 */
export const RULES_HOOK_PROVIDERS = ['codex', 'agy', 'opencode'] as const
export type RulesHookProvider = (typeof RULES_HOOK_PROVIDERS)[number]

const POSIX_RUNNER_PROVIDERS: readonly string[] = ['codex', 'agy']

/** False only when this provider's hooks need the POSIX runner and the platform has none. */
export function supportsProcessHooks(agentKey: string, platform: NodeJS.Platform = process.platform): boolean {
  return !(platform === 'win32' && POSIX_RUNNER_PROVIDERS.includes(agentKey))
}

/** The providers this daemon may list in rulesHooksV1. */
export function rulesHookProviders(platform: NodeJS.Platform = process.platform, opencodeVersion?: string): RulesHookProvider[] {
  return RULES_HOOK_PROVIDERS.filter(provider => supportsProcessHooks(provider, platform)
    && !(provider === 'opencode' && usesOpencodeStandalone(opencodeVersion)))
}

/**
 * Why this panel cannot run in a governed mode here, or null when it can. An orchestrator is the
 * governed role: the server judges its rules freshness on hook evidence after every context reset
 * (the server rules host), and without a hook it would be running without that re-delivery.
 * Other roles are unaffected, and MCP task completion does not depend on hooks.
 */
export function governedSpawnRefusal(agentKey: string, role: string | undefined, platform: NodeJS.Platform = process.platform, opencodeVersion?: string): string | null {
  if (role !== 'orchestrator') return null
  if (agentKey === 'opencode' && usesOpencodeStandalone(opencodeVersion)) {
    return 'OpenCode v2 cannot run as an orchestrator: it does not load Jerico\'s rules hook plugin, so rules could not be re-delivered after a context reset. Use Claude for the orchestrator; OpenCode still works as a worker panel.'
  }
  if (supportsProcessHooks(agentKey, platform)) return null
  return `${agentKey} cannot run as an orchestrator on Windows: its rules hooks need a POSIX shell, so rules could not be re-delivered after a context reset. Use Claude (or OpenCode v1) for the orchestrator; ${agentKey} still works as a worker panel.`
}
