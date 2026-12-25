import type { RulesInjection } from '@jerico/shared'

/**
 * The server-rendered rules for each panel, as last sent by the server
 * (`spawn.rules`, `rules_injection_set`). The daemon never renders or decides
 * anything about rules: it hands this text back through native provider hooks
 * and system transforms, when no server
 * round trip is possible inside the hook's few seconds.
 */
const MAX_PANELS = 512
const cache = new Map<string, RulesInjection>()

export function setPanelRules(agentId: string, rules: RulesInjection | null): void {
  cache.delete(agentId)
  if (!rules) return
  cache.set(agentId, rules)
  if (cache.size > MAX_PANELS) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
}

export function getPanelRules(agentId: string): RulesInjection | undefined {
  return cache.get(agentId)
}

export function __test_clearPanelRules(): void {
  cache.clear()
}
