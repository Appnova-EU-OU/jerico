import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PI_FIXTURE } from '../../../shared/src/__tests__/pi-governed-contract.js'

test('the registration announces governed Pi, reports the panel, and opens the delivery with the capability of the server', async () => {
  const home = mkdtempSync(join(tmpdir(), 'jerico-pi-connection-'))
  try {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'pi-governed-connection.fixture.ts')], { env: { PATH: process.env.PATH, HOME: home }, stdout: 'pipe', stderr: 'pipe' })
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    expect({ code, err }).toMatchObject({ code: 0 })
    const result = JSON.parse(out.split('\n').find(line => line.startsWith('TEST_RESULT '))!.slice('TEST_RESULT '.length))
    expect(result.governed).toEqual({
      capabilities: ['piLaunchEffortV1', 'piLaunchModelsV1', 'piProjectOrchestratorV1', 'piWorkerV1'],
      order: ['ready', 'daemon_resync', 'panel_state'], state: 'idle',
      roster: [[PI_FIXTURE.spawnAttemptId, { v: 1, profile: 'developer', truncated: false, deliveries: [] }]],
      // The brief before the end of the launch check arrives too: it needs the server's capability only.
      early: 1, deliveredNow: 2,
    })
    // A server without governed Pi sees the panel and can end it, but it hands it no text.
    expect(result.old).toMatchObject({ capabilities: [], early: 0, deliveredNow: 0 })
    expect(result.old.roster).toHaveLength(1)
    expect(result).toMatchObject({ detectedGoverned: [true], detectedOld: [false], live: 1 })
  } finally { rmSync(home, { recursive: true, force: true }) }
}, 30_000)
