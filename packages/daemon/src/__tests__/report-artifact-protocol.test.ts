import { describe, expect, test } from 'bun:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { __test_handleMessage, buildReadyCapabilities } from '../ws/client.js'

describe('report artifact protocol', () => {
  test('advertises support and returns only correlated metadata from the actual handler', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'report-rpc-'))
    try {
      await writeFile(path.join(root, 'report'), Buffer.from([0, 255, 1]))
      const sent: any[] = []
      const ws = { readyState: 1, send: (frame: string) => sent.push(JSON.parse(frame)) }
      const request = { type: 'report_artifact_exists' as const, requestId: 'request', projectId: 'project', completionId: 'completion', dispatchId: 'dispatch', agentId: 'agent', panelInstanceId: 1, cwd: root, path: 'report' }
      await __test_handleMessage(request, ws as never, {} as never, {} as never, {} as never)
      expect(sent).toEqual([{ type: 'report_artifact_exists_result', requestId: 'request', projectId: 'project', completionId: 'completion', dispatchId: 'dispatch', agentId: 'agent', panelInstanceId: 1, exists: true }])
      expect(buildReadyCapabilities({ version: 1, providers: {} }).reportArtifactExistsV1).toBe(true)
      await __test_handleMessage({ ...request, panelInstanceId: 0 }, ws as never, {} as never, {} as never, {} as never)
      expect(sent).toHaveLength(1)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})
