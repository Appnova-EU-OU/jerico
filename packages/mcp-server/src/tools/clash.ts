// Flow builder package D — the clash lead's tool. ONE tool with an action enum
// (a new tool costs a prompt update per role, so there is exactly one). Zod
// validates the argument SHAPE only; the roster, the brief digest, the seal
// store, the phase machine and the lead identity are all enforced by the server.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { isProjectScoped, request, type BridgeContext } from '../api.js'
import { safeTool as safe } from '../tool-result.js'

export const CLASH_ACTIONS = ['roster', 'register_seat', 'seat_report', 'check', 'finish'] as const

const TopicReport = z.object({
  agreements: z.array(z.string().min(1).max(2000)).max(100),
  disagreements: z.array(z.object({ topic: z.string().min(1).max(480), resolution: z.string().min(1).max(2000).nullable() }).strict()).max(100),
  evidence: z.array(z.string().min(1).max(2000)).max(200),
  unresolved: z.array(z.string().min(1).max(2000)).max(100),
}).strict()

export const ClashSchema = {
  action: z.enum(CLASH_ACTIONS).describe('roster: snapshot the roster and read the playbook (first call). register_seat: confirm a reader seat (the dispatch already bound it; a repeat of the same tuple is a no-op). seat_report: record a sealed seat\'s report location. check: ask the server whether every seat sealed complete (server-side seal store, never PTY text). finish: stage the final outcome (the clash completes when your own completion is sealed).'),
  occurrenceId: z.string().min(1).max(128).describe('The clash occurrence id from your kickoff.'),
  seatId: z.string().min(1).max(128).optional().describe('register_seat / seat_report: a seat id from the roster.'),
  panelId: z.string().min(1).max(128).optional().describe('register_seat: the reader panel you spawned for this seat (never your own panel).'),
  completionId: z.string().min(1).max(128).optional().describe('register_seat: the completion id returned when you dispatched the brief to that panel.'),
  briefDigest: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('register_seat: the brief digest from the playbook; a different digest is refused.'),
  reportRef: z.string().min(1).max(256).optional().describe('seat_report (optional annotation): a repository-relative path or an /api/ reference to the seat\'s report. Never an absolute host path.'),
  outcome: z.object({
    kind: z.enum(['topic', 'code']),
    report: TopicReport.optional(),
    summary: z.string().min(1).max(480).optional(),
    findings: z.array(z.object({
      title: z.string().min(1).max(200),
      severity: z.enum(['info', 'low', 'medium', 'high', 'critical']),
      evidence: z.string().min(1).max(1000),
      location: z.string().min(1).max(300).optional(),
    }).strict()).min(1).max(20).optional(),
  }).strict().optional().describe('finish: kind "topic" with a structured report, or kind "code" with the report, a summary and the findings that describe the change to make. The outcome is STAGED; the clash is complete only when your own bridge_complete_free_task is sealed afterwards (send no result there).'),
}

export function registerClashTools(server: McpServer, ctx: BridgeContext): void {
  server.tool(
    'bridge_clash',
    'Reconciling-lead procedure for ONE clash occurrence. Only the lead panel the server launched for that occurrence is accepted. Start with action "roster". ' +
    'The server fixes the roster, the brief digest and the phase; a short or failed team ends the occurrence incomplete and is never counted as a smaller success.',
    ClashSchema,
    params => safe(async () => {
      if (!isProjectScoped(ctx)) throw new Error('project_scope_required')
      const need = <T>(value: T | undefined, name: string): T => { if (value === undefined) throw new Error(`missing required argument: ${name}`); return value }
      const base = `${ctx.serverUrl.replace(/\/$/, '')}/api/workspaces/${ctx.workspaceId}/projects/${ctx.projectId}/clash-occurrences/${encodeURIComponent(params.occurrenceId)}`
      switch (params.action) {
        case 'roster': return request(ctx, 'POST', `${base}/roster`, {})
        case 'register_seat': return request(ctx, 'POST', `${base}/seats`, { seatId: need(params.seatId, 'seatId'), panelId: need(params.panelId, 'panelId'), completionId: need(params.completionId, 'completionId'), briefDigest: need(params.briefDigest, 'briefDigest') })
        case 'seat_report': return request(ctx, 'POST', `${base}/seats`, { seatId: need(params.seatId, 'seatId'), reportRef: need(params.reportRef, 'reportRef') })
        case 'check': return request(ctx, 'POST', `${base}/check`, {})
        case 'finish': {
          const outcome = need(params.outcome, 'outcome')
          // Only the shape is checked here; the server validates the combination, the quorum, the phase and the result.
          return request(ctx, 'POST', `${base}/finish`, { outcome })
        }
      }
    }),
  )
}
