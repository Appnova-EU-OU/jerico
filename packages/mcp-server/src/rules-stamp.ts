import { parseRulesStamp, type RulesStamp } from '@jerico/shared'
import type { BridgeContext } from './api.js'

/**
 * The latest rules stamp the server returned to this MCP session
 * (`x-jerico-rules` on every response to a panel caller). Read-only evidence:
 * the server re-derives freshness itself on every action, so nothing here can
 * make a stale panel fresh.
 */
const stamps = new WeakMap<BridgeContext, RulesStamp>()

export function noteRulesStamp(ctx: BridgeContext, header: string | null | undefined): void {
  const stamp = parseRulesStamp(header)
  if (stamp) stamps.set(ctx, stamp)
}

export function latestRulesStamp(ctx: BridgeContext): RulesStamp | undefined {
  return stamps.get(ctx)
}

export function describeRulesStamp(stamp: RulesStamp | null | undefined): string {
  if (!stamp) return 'unknown (no stamp from the server yet)'
  return `pack ${stamp.pack} · digest ${stamp.digest} · context epoch ${stamp.epoch} (rules delivered at epoch ${stamp.deliveredEpoch}) · ${stamp.state}`
}

type ToolHandler = (...args: unknown[]) => unknown
type ToolRegistrar = Record<'tool' | 'registerTool', ToolHandler>

/**
 * Every tool result of a panel session carries the server's latest rules stamp
 * in `_meta["jerico/rules"]` — machine-readable, outside the model's text, so
 * it costs no context. Applied once, before any tool is registered.
 */
export function stampToolResults(server: ToolRegistrar, ctx: BridgeContext): void {
  for (const method of ['tool', 'registerTool'] as const) {
    const register = server[method].bind(server)
    server[method] = (...args: unknown[]) => {
      const handler = args.at(-1)
      if (typeof handler === 'function') {
        args[args.length - 1] = async (...handlerArgs: unknown[]) => {
          const result = await (handler as ToolHandler)(...handlerArgs)
          const stamp = latestRulesStamp(ctx)
          if (!stamp || !result || typeof result !== 'object' || Array.isArray(result)) return result
          const meta = (result as { _meta?: Record<string, unknown> })._meta ?? {}
          return { ...result, _meta: { ...meta, 'jerico/rules': stamp } }
        }
      }
      return register(...args)
    }
  }
}
