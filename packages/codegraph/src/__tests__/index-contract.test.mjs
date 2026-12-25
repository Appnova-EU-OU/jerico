import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const require = createRequire(path.join(pkg, 'package.json'))
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-contract-'))
const project = path.join(scratch, 'project')
fs.mkdirSync(project)
fs.writeFileSync(path.join(project, 'probe.ts'), 'export function probe() { return 1 }\n')
const preload = path.join(scratch, 'preload.cjs')
fs.writeFileSync(preload, `if (process.env.CODEGRAPH_INDEX_CHILD === '1') {
  if (process.env.CONTRACT_MODE === 'error') { console.log(JSON.stringify({ok:false,error:'injected child failure'})); process.exit(0) }
  if (process.env.CONTRACT_MODE === 'delay') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 57000)
}\n`)
const mode = process.argv[2] || 'error'
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(pkg, 'dist/index.cjs')], env: { PATH: process.env.PATH, HOME: scratch, TMPDIR: scratch, CODEGRAPH_ADOPTION_DIR: scratch, CODEGRAPH_PORT: '0', CONTRACT_MODE: mode, NODE_OPTIONS: `--require=${preload}` }, stderr: 'pipe' })
const client = new Client({ name: 'index-contract-test', version: '1' })
try {
  await client.connect(transport)
  const call = async (name, args = {}) => {
    const response = await client.callTool({ name: `bridge_codegraph_${name}`, arguments: { cwd: project, ...args } }, undefined, { timeout: 75000 })
    return { response, payload: JSON.parse(response.content[0].text) }
  }
  if (mode === 'error') {
    const { response, payload } = await call('index', { wait: true })
    assert.equal(response.isError, true, JSON.stringify(payload))
    assert.match(JSON.stringify(payload), /injected child failure/)
    console.log('PASS exit-zero child failure propagates')
  } else {
    const start = Date.now()
    const pending = call('index', { wait: true })
    await new Promise(resolve => setTimeout(resolve, 500))
    assert.equal((await call('status')).payload.indexing, true)
    const { response, payload } = await pending
    assert.notEqual(response.isError, true, JSON.stringify(payload))
    assert.equal(payload.status, 'indexing')
    assert(Date.now() - start <= 56000)
    assert.equal((await call('status')).payload.indexing, true)
    let status
    for (let i = 0; i < 40; i++) {
      await new Promise(resolve => setTimeout(resolve, 500))
      status = (await call('status')).payload
      if (!status.indexing) break
    }
    assert.equal(status.indexing, false)
    assert.equal(status.indexed, 1)
    console.log('PASS bounded wait, indexing status and completion')
  }
} finally {
  await client.close()
  fs.rmSync(scratch, { recursive: true, force: true })
}
