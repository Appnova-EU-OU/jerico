import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { DutyChannelCore, type ChannelClock, type NativeBinding, type NativeEvent } from './duty-channel-core.js'
import type { PublicationKind, PublicationObserver } from './duty-channel-observation.js'

export function classifyDutyPublication(content: string, projectId: string): PublicationKind | undefined {
  const prefix = `Duty inbox v1: project ${projectId} has `
  const suffix = ' unread. Call bridge_duty_inbox to review. Call confirm_hint with the nonce in metadata.'
  const middle = content.startsWith(prefix) && content.endsWith(suffix) ? content.slice(prefix.length, -suffix.length) : ''
  return content === 'Duty channel readiness check. Call confirm_hint with the nonce in metadata.' ? 'probe' : /^[1-9][0-9]*$/.test(middle) && Number.isSafeInteger(Number(middle)) ? 'hint' : undefined
}
/** Factory only. Its control boundary must be bound to an authenticated daemon lease by the launcher. */
export function createDutyChannelServer(binding: NativeBinding, emit: (event: NativeEvent) => void, options: { clock?: ChannelClock; random?: () => string; observer?: PublicationObserver } = {}) {
  const server = new Server({ name: 'jerico_duty', version: '1.0.0' }, {
    capabilities: { tools: {}, experimental: { 'claude/channel': {} } },
    instructions: 'Use confirm_hint only to return the nonce supplied in channel metadata.',
  })
  const core = new DutyChannelCore(binding, async params => {
    const kind = classifyDutyPublication(params.content, binding.projectId)
    const observer = options.observer
    try { if (kind) observer?.attempt(kind); else observer?.invalidate() } catch { try { observer?.invalidate() } catch {} }
    try {
      await server.notification({ method: 'notifications/claude/channel', params } as never)
      try { if (kind) observer?.settled(kind, 'returned') } catch { try { observer?.invalidate() } catch {} }
    } catch (error) {
      try { if (kind) observer?.settled(kind, 'rejected') } catch { try { observer?.invalidate() } catch {} }
      throw error
    }
  }, emit, options)
  server.setRequestHandler(ListToolsRequestSchema, () => {
    core.toolsListed()
    return { tools: [{ name: 'confirm_hint', description: 'Return the nonce from duty channel metadata.', inputSchema: { type: 'object', properties: { nonce: { type: 'string', pattern: '^[a-f0-9]{64}$' } }, required: ['nonce'], additionalProperties: false } }] }
  })
  server.setRequestHandler(CallToolRequestSchema, request => {
    const args = request.params.arguments
    if (request.params.name === 'confirm_hint' && args && Object.keys(args).length === 1 && Object.prototype.hasOwnProperty.call(args, 'nonce')) core.confirm(args['nonce'])
    return { content: [{ type: 'text', text: 'Receipt processed.' }] }
  })
  server.onclose = () => { core.close(); try { options.observer?.close() } catch {} }
  return { server, offer: core.offer.bind(core) }
}
