import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { type BridgeContext, sendAgentMessage, pollAgentMessages } from '../api.js'
import { safeTool as safe } from '../tool-result.js'

export function registerMessagingTools(server: McpServer, ctx: BridgeContext): void {
  server.tool(
    'bridge_send_message',
    'Send a message to another agent panel in this project. If toAgentId is omitted, broadcasts to all panels. ' +
    'Use for same-task follow-ups to busy workers. Delivery to a working cr agent is buffered for up to about 60 seconds plus a submit deadline; other conditions can delay delivery further. pushed:true means forwarded to the daemon, not a read receipt; ask the worker to confirm receipt in its report. ' +
    'Buffered delivery types text plus Enter into the TUI, which can answer an approval prompt or merge with a draft; use only for workers without interactive approval prompts. ' +
    'A destructive command aimed at a shell panel (as toAgentId, or as a shell member of a broadcast) needs a human: ' +
    'the server refuses it with 400 { ok: false, error: "blast_radius_human_confirmation_required", message } and no flag an agent sends can authorize it — ' +
    'ask the user to run it themselves in that panel\'s terminal. ' +
    'On a broadcast, a shell target refused this way is reported the same way any other undelivered target is: in failedAgentIds.',
    {
      content:   z.string().min(1).describe('Message content to send to the target agent'),
      toAgentId: z.string().optional().describe('Target panel ID. Omit to broadcast to all panels.'),
    },
    ({ content, toAgentId }) => safe(() => sendAgentMessage(ctx, content, toAgentId)),
  )

  server.tool(
    'bridge_poll_messages',
    'Poll for messages sent to this panel from other agents. Use the returned cursor as the `since` value in your next call to get only new messages.',
    {
      since: z.number().optional().describe('Unix timestamp (ms). Only return messages newer than this. Use cursor from previous response.'),
    },
    ({ since }) => safe(() => pollAgentMessages(ctx, since)),
  )
}
