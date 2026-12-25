// B5 guard: a tracked MCP bundle the daemon can select must register every tool the source registers.
// The daemon prefers packages/mcp-server/dist/index.cjs over its own dist/bridge-mcp.cjs
// (packages/daemon/src/ws/client.ts resolveMcpBinPosix), so a stale committed bundle silently hands a
// worker a tool set without the newest tools. Tool names are derived from the registration source (every
// .tool(...) / .registerTool(...) call in src/tools), never hard-coded here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import ts from 'typescript'

const packageRoot = resolve(__dirname, '../..')
const repoRoot = resolve(packageRoot, '../..')
/** Every bundle path resolveMcpBinPosix may return from a monorepo checkout. */
export const SELECTABLE_BUNDLES = ['packages/mcp-server/dist/index.cjs', 'packages/daemon/dist/bridge-mcp.cjs']

export function registeredToolNames(toolsDir: string): string[] {
  const names = new Set<string>()
  for (const file of readdirSync(toolsDir).filter(entry => entry.endsWith('.ts')).sort()) {
    const sourceFile = ts.createSourceFile(file, readFileSync(resolve(toolsDir, file), 'utf8'), ts.ScriptTarget.Latest, true)
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ['tool', 'registerTool'].includes(node.expression.name.text)) {
        const name = node.arguments[0]
        assert(name && ts.isStringLiteralLike(name), `${file}: dynamic tool names need explicit discovery support`)
        names.add(name.text)
      }
      ts.forEachChild(node, visit)
    }
    visit(sourceFile)
  }
  return [...names].sort()
}

/** The tool names a bundle registers: its `"bridge_x"` string literals that the source also registers. */
export function missingFromBundle(bundleText: string, tools: readonly string[]): string[] {
  return tools.filter(tool => !new RegExp(`["'\`]${tool}["'\`]`).test(bundleText))
}

const tools = registeredToolNames(resolve(packageRoot, 'src/tools'))

test('the registration source yields the tool set (the guard is not vacuous)', () => {
  assert(tools.length >= 40, `expected the full tool set, found ${tools.length}`)
  for (const known of ['bridge_get_my_task', 'bridge_complete_free_task']) assert(tools.includes(known), `${known} not discovered`)
})

for (const bundle of SELECTABLE_BUNDLES) {
  test(`${bundle} registers every tool the source registers`, () => {
    const file = resolve(repoRoot, bundle)
    assert(existsSync(file), `${bundle} is missing`)
    const missing = missingFromBundle(readFileSync(file, 'utf8'), tools)
    assert.deepEqual(missing, [], `${bundle} is stale: rebuild it (cd packages/mcp-server && node scripts/build.mjs; cd ../daemon && node scripts/build.mjs) — missing: ${missing.join(', ')}`)
  })

  test(`${bundle} validates and stamps ordinary dispatches over stdio`, async t => {
    const requests: Array<{ url: string; body: unknown }> = []
    const stamp = { pack: 'builtin/1', digest: '0123456789ab', epoch: 3, deliveredEpoch: 3, state: 'fresh' }
    const reply = { ok: true, tracking: { instructions: 'Fixture tracking instructions' } }
    const http = createServer(async (req, res) => {
      const url = req.url ?? ''
      if (req.method === 'POST' && url.includes('/dispatch-')) {
        let body = ''
        for await (const chunk of req) body += chunk
        requests.push({ url, body: JSON.parse(body) })
        res.setHeader('x-jerico-rules', 'pack=builtin/1;digest=0123456789ab;epoch=3;delivered=3;state=fresh')
      }
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(reply))
    })
    http.listen(0, '127.0.0.1')
    await once(http, 'listening')
    const address = http.address()
    assert(address && typeof address === 'object')
    const client = new Client({ name: 'dispatch-fixture', version: '1' })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve(repoRoot, bundle)],
      env: {
        HTTP_MODE: 'false',
        BRIDGE_SERVER_URL: `http://127.0.0.1:${address.port}`,
        BRIDGE_PANEL_CREDENTIAL: 'fixture-credential',
        BRIDGE_WORKSPACE_ID: 'workspace-fixture',
        BRIDGE_PROJECT_ID: 'project-fixture',
        BRIDGE_PANEL_ID: 'orchestrator-fixture',
      },
      stderr: 'pipe',
    })
    try {
      await client.connect(transport)
      const { tools } = await client.listTools()
      const production = {
        requestId: '11111111-1111-4111-8111-111111111111',
        action: 'production.deploy',
        targetId: 'fixture',
        commitSha: 'a'.repeat(40),
      }
      const agentId = 'worker-fixture'
      const body = { text: 'Deploy the fixture release.', taskSuffix: 'FIXTURE' }
      for (const endpoint of ['dispatch-free-task', 'dispatch-brief']) {
        const name = `bridge_${endpoint.replaceAll('-', '_')}`
        await t.test(name, async () => {
          const schema = tools.find(tool => tool.name === name)?.inputSchema
          assert(schema, `missing ${name}`)
          const toolArguments = { agentId, ...body }
          const before = requests.length
          const rejected = await client.callTool({ name, arguments: { ...toolArguments, production } })
          assert.equal(requests.length, before, `${name} sent HTTP for a retired argument`)
          assert.equal(rejected.isError, true)
          assert.equal(schema.additionalProperties, false)

          const accepted = await client.callTool({ name, arguments: toolArguments })
          assert.equal(accepted.isError, undefined)
          assert.deepEqual(requests.slice(before), [{ url: `/api/workspaces/workspace-fixture/agents/${agentId}/${endpoint}`, body }])
          assert.deepEqual(accepted.content, [{ type: 'text', text: JSON.stringify(reply) }])
          assert.deepEqual(accepted._meta?.['jerico/rules'], stamp)
        })
      }
    } finally {
      await client.close()
      await new Promise<void>((resolve, reject) => http.close(error => error ? reject(error) : resolve()))
    }
  })
}

test('the detector reports a tool a bundle lacks', () => {
  assert.deepEqual(missingFromBundle('server.tool("bridge_a", x)', ['bridge_a', 'bridge_b']), ['bridge_b'])
  assert.deepEqual(missingFromBundle("server.tool('bridge_a', x)", ['bridge_a']), [])
})
