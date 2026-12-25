import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'

test('stdio MCP refuses to start without a panel identity', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-mcp-identity-'))
  const bundle = path.resolve(__dirname, '..', 'index.cjs')
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HTTP_MODE: 'false',
    BRIDGE_SERVER_URL: 'http://127.0.0.1:1',
    BRIDGE_TOKEN: 'test-token',
    BRIDGE_WORKSPACE_ID: 'workspace-test',
    BRIDGE_PROJECT_ID: 'project-test',
    HOME: home,
  }
  delete env.BRIDGE_PANEL_ID
  try {
    const result = spawnSync(process.execPath, [bundle], { env, input: '', encoding: 'utf8', timeout: 2000 })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /BRIDGE_PANEL_ID/)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
