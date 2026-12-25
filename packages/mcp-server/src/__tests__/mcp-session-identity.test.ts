import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchesMcpSessionIdentity } from '../mcp-session-identity.js'

test('HTTP MCP session keeps the bearer and route scope of its authenticated owner', () => {
  const bound = { token: 'owner-token', workspaceId: 'workspace-1', projectId: 'project-1' }
  assert.equal(matchesMcpSessionIdentity(bound, { ...bound }), true)
  assert.equal(matchesMcpSessionIdentity(bound, { ...bound, token: 'other-token' }), false)
  assert.equal(matchesMcpSessionIdentity(bound, { ...bound, token: 'short' }), false)
  assert.equal(matchesMcpSessionIdentity(bound, { ...bound, workspaceId: 'workspace-2' }), false)
  assert.equal(matchesMcpSessionIdentity(bound, { ...bound, projectId: 'project-2' }), false)
})
