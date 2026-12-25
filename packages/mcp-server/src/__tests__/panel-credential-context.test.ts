import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { stdioContextFromEnv } from '../stdio-context.js'

// A panel launched with its own server-issued credential (panelCredentialV1)
// has BRIDGE_PANEL_CREDENTIAL and no BRIDGE_TOKEN in its environment; the
// stdio MCP child authenticates as that panel with it. A panel on an older
// daemon still has only the daemon token.

const PANEL_ENV = {
  BRIDGE_SERVER_URL: 'http://bridge.test',
  BRIDGE_WORKSPACE_ID: 'workspace-1',
  BRIDGE_PROJECT_ID: 'project-1',
  BRIDGE_PANEL_ID: 'panel-1',
  BRIDGE_SPAWN_ATTEMPT_ID: '11111111-1111-4111-8111-111111111111',
}

describe('stdio MCP context from the panel environment', () => {
  it('authenticates with the panel credential when the panel has one', () => {
    const result = stdioContextFromEnv({ ...PANEL_ENV, BRIDGE_PANEL_CREDENTIAL: 'jpc1.payload.mac' })
    assert.ok(result.ok)
    assert.equal(result.ctx.token, 'jpc1.payload.mac')
    assert.equal(result.ctx.agentId, 'panel-1')
    assert.equal(result.ctx.spawnAttemptId, PANEL_ENV.BRIDGE_SPAWN_ATTEMPT_ID)
  })

  it('prefers the panel credential over a daemon token that is somehow also present', () => {
    const result = stdioContextFromEnv({ ...PANEL_ENV, BRIDGE_PANEL_CREDENTIAL: 'jpc1.payload.mac', BRIDGE_TOKEN: 'machine-token' })
    assert.ok(result.ok)
    assert.equal(result.ctx.token, 'jpc1.payload.mac')
  })

  it('falls back to the daemon token on an older daemon', () => {
    const result = stdioContextFromEnv({ ...PANEL_ENV, BRIDGE_TOKEN: 'machine-token' })
    assert.ok(result.ok)
    assert.equal(result.ctx.token, 'machine-token')
  })

  it('names what is missing', () => {
    const result = stdioContextFromEnv({ BRIDGE_SERVER_URL: 'http://bridge.test', BRIDGE_PANEL_ID: 'panel-1' })
    assert.ok(!result.ok)
    assert.deepEqual(result.missing, ['BRIDGE_PANEL_CREDENTIAL or BRIDGE_TOKEN', 'BRIDGE_WORKSPACE_ID', 'BRIDGE_PROJECT_ID'])
  })
})
