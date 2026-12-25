import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { PI_PROFILES, piToolsForProfile, type PiProfile } from '@jerico/shared'
import { registerMcpLive, type BridgeContext } from '../api.js'
import { selectPiProfileTools } from '../pi-governed-tools.js'
import { piGovernedContextFromEnv } from '../stdio-context.js'

const DAEMON = 'd'.repeat(64)
const ATTEMPT = '11111111-1111-4111-8111-111111111111'
const RECEIPT = '22222222-2222-4222-8222-222222222222'

/** The right form with a MAC that never verifies: the child cannot check it. */
function credential(profile: string, change: Partial<Record<number, string>> = {}, length = 8): string {
  const payload = ['user-1', DAEMON, 'panel-1', ATTEMPT, 'pi_governed_v1', 'workspace-1', 'project-1', profile]
  for (const [index, value] of Object.entries(change)) payload[Number(index)] = value!
  return `jpc1.${Buffer.from(JSON.stringify(payload.slice(0, length))).toString('base64url')}.${'A'.repeat(43)}`
}

const env = (profile: PiProfile, patch: Record<string, string | undefined> = {}) => ({
  BRIDGE_SERVER_URL: 'http://bridge.test', BRIDGE_WORKSPACE_ID: 'workspace-1', BRIDGE_PROJECT_ID: 'project-1',
  BRIDGE_PANEL_ID: 'panel-1', BRIDGE_SPAWN_ATTEMPT_ID: ATTEMPT, BRIDGE_PANEL_CREDENTIAL: credential(profile), ...patch,
})

function contextOf(profile: PiProfile): BridgeContext {
  const result = piGovernedContextFromEnv(env(profile))
  assert.ok(result.ok)
  return result.ctx
}

type Result = { isError?: boolean; content: Array<{ text: string }> }
type Tool = { schema: Record<string, { safeParse(value: unknown): { success: boolean } }>; call: (args: Record<string, unknown>) => Promise<Result> }

function toolsOf(ctx: BridgeContext): Map<string, Tool> {
  const tools = new Map<string, Tool>()
  const record = (name: string, ...rest: unknown[]) => {
    tools.set(name, { schema: rest.at(-2) as Tool['schema'], call: rest.at(-1) as Tool['call'] })
  }
  selectPiProfileTools({ tool: record, registerTool: record } as never, ctx)
  return tools
}

async function withFetch<T>(reply: (url: string, init: RequestInit | undefined) => Response, run: (seen: Array<{ method: string; url: string; headers: Headers }>) => Promise<T>): Promise<T> {
  const seen: Array<{ method: string; url: string; headers: Headers }> = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    seen.push({ method: init?.method ?? 'GET', url: String(url), headers: new Headers(init?.headers) })
    return reply(String(url), init)
  }
  try { return await run(seen) } finally { globalThis.fetch = original }
}

test('the governed child starts only with the credential of exactly its launch', () => {
  for (const profile of PI_PROFILES) {
    assert.deepEqual(contextOf(profile).piGoverned, { profile, daemonId: DAEMON })
  }
  const refused: Array<[string, Record<string, string | undefined>]> = [
    ['a machine token', { BRIDGE_TOKEN: 'machine-token' }],
    ['an empty machine token', { BRIDGE_TOKEN: '' }],
    ['no credential', { BRIDGE_PANEL_CREDENTIAL: undefined }],
    ['the 4-field credential', { BRIDGE_PANEL_CREDENTIAL: credential('reviewer', {}, 4) }],
    ['another scope', { BRIDGE_PANEL_CREDENTIAL: credential('reviewer', { 4: 'pi_project_v1' }) }],
    ['an unknown profile', { BRIDGE_PANEL_CREDENTIAL: credential('shell') }],
    ['another panel', { BRIDGE_PANEL_ID: 'panel-2' }],
    ['another attempt', { BRIDGE_SPAWN_ATTEMPT_ID: '33333333-3333-4333-8333-333333333333' }],
    ['another workspace', { BRIDGE_WORKSPACE_ID: 'workspace-2' }],
    ['another project', { BRIDGE_PROJECT_ID: 'project-2' }],
    ...['BRIDGE_SERVER_URL', 'BRIDGE_WORKSPACE_ID', 'BRIDGE_PROJECT_ID', 'BRIDGE_PANEL_ID', 'BRIDGE_SPAWN_ATTEMPT_ID']
      .map((key): [string, Record<string, string | undefined>] => [`no ${key}`, { [key]: undefined }]),
  ]
  for (const [name, patch] of refused) assert.equal(piGovernedContextFromEnv(env('reviewer', patch)).ok, false, name)
})

test('each profile registers exactly its tools, and bridge_work has no quorum proposal', () => {
  for (const profile of PI_PROFILES) {
    assert.deepEqual([...toolsOf(contextOf(profile)).keys()].sort(), [...piToolsForProfile(profile)].sort(), profile)
  }
  const work = toolsOf(contextOf('orchestrator')).get('bridge_work')!
  assert.equal(work.schema['action']!.safeParse('create').success, true)
  assert.equal(work.schema['action']!.safeParse('get').success, true)
  assert.equal(work.schema['action']!.safeParse('propose_quorum').success, false)
  assert.equal('quorum' in work.schema, false)
})

test('the model lists name the signed machine, and the heartbeat offers only tools of the profile', async () => {
  await withFetch(() => Response.json({}), async seen => {
    const tools = toolsOf(contextOf('orchestrator'))
    await tools.get('bridge_list_pi_models')!.call({})
    await tools.get('bridge_list_agent_models')!.call({})
    assert.deepEqual(seen.map(call => new URL(call.url).searchParams.get('daemonId')), [DAEMON, DAEMON])
    await registerMcpLive(contextOf('orchestrator'))
    await registerMcpLive(contextOf('developer'))
    assert.equal(seen[2]!.headers.get('x-bridge-mcp-steer-tools'), '')
    assert.deepEqual(seen[3]!.headers.get('x-bridge-mcp-steer-tools')!.split(',').sort(), ['bridge_ack_task_steer', 'bridge_get_task_steers'])
  })
})

const settle = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve() }
/** Runs a call to its end while the clock moves in steps of one second. */
async function drive(call: Promise<Result>): Promise<{ result: Result; seconds: number }> {
  let result: Result | undefined
  void call.then(value => { result = value })
  let seconds = 0
  for (; seconds < 200; seconds++) {
    await settle()
    await new Promise<void>(resolve => { setImmediate(resolve) })
    if (result) return { result, seconds }
    mock.timers.tick(1000)
  }
  throw new Error('the call did not end')
}

test('a pending identity is retried for every tool; only the seal repeats a retryable 503; the last body is unchanged', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  try {
    const pending = { error: 'panel_identity_pending', message: 'Retry in a few seconds.' }
    const unconfirmed = { ok: false, error: 'completion_attempt_unconfirmed', retryable: true }
    const tools = toolsOf(contextOf('reviewer'))
    const seal = { receiptId: RECEIPT, outcome: 'complete' }

    const answers = (...bodies: Array<[number, unknown]>) => {
      const queue = [...bodies]
      return () => { const [status, body] = queue.length > 1 ? queue.shift()! : queue[0]!; return Response.json(body, { status }) }
    }
    await withFetch(answers([503, pending], [503, pending], [200, { todo: null }]), async seen => {
      const { result, seconds } = await drive(tools.get('bridge_get_my_task')!.call({}))
      assert.deepEqual(JSON.parse(result.content[0]!.text), { todo: null })
      assert.equal(seen.length, 3)
      assert.equal(seconds, 4)
    })
    await withFetch(answers([503, unconfirmed], [503, pending], [200, { ok: true }]), async seen => {
      const { result } = await drive(tools.get('bridge_complete_free_task')!.call(seal))
      assert.deepEqual(JSON.parse(result.content[0]!.text), { ok: true })
      assert.equal(seen.length, 3)
    })
    // Another tool may have had an effect before this answer, so it is not repeated.
    await withFetch(answers([503, unconfirmed]), async seen => {
      const { result } = await drive(tools.get('bridge_record_event')!.call({ eventType: 'note', summary: 'x' }))
      assert.equal(result.isError, true)
      assert.deepEqual(JSON.parse(result.content[0]!.text), unconfirmed)
      assert.equal(seen.length, 1)
    })
    await withFetch(answers([503, pending]), async seen => {
      const { result, seconds } = await drive(tools.get('bridge_complete_free_task')!.call(seal))
      assert.equal(result.isError, true)
      assert.deepEqual(JSON.parse(result.content[0]!.text), pending)
      assert.equal(seconds, 90)
      assert.equal(seen.length, 46)
    })
    const refusal = { ok: false, error: 'rules_refresh_required', rules: 'The full text', detail: { epoch: 2 } }
    await withFetch(answers([409, refusal]), async seen => {
      const { result } = await drive(tools.get('bridge_complete_free_task')!.call(seal))
      assert.deepEqual(JSON.parse(result.content[0]!.text), refusal)
      assert.equal(seen.length, 1)
    })
  } finally {
    mock.timers.reset()
  }
})

test('an ordinary panel keeps its single try', async () => {
  const { getMyAssignment } = await import('../api.js')
  const { piGoverned: _governed, ...ordinary } = contextOf('reviewer')
  await withFetch(() => Response.json({ error: 'panel_identity_pending' }, { status: 503 }), async seen => {
    await assert.rejects(getMyAssignment(ordinary))
    assert.equal(seen.length, 1)
  })
})
