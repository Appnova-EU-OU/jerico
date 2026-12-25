import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import cp from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const require = createRequire(path.join(pkg, 'package.json'))
if (!process.env.CODEGRAPH_TREE_TEST_CHILD) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-tree-'))
  try {
    fs.symlinkSync(path.join(pkg, 'node_modules'), path.join(scratch, 'node_modules'))
    fs.symlinkSync(path.join(pkg, 'dist/wasm'), path.join(scratch, 'wasm'))
    require('esbuild').buildSync({ entryPoints: [path.join(pkg, 'src/engine.ts')], bundle: true, platform: 'node', format: 'cjs', packages: 'external', outfile: path.join(scratch, 'engine.cjs') })
    for (const mode of process.argv.slice(2).length ? process.argv.slice(2) : ['release', 'poison', 'ordinary-error']) {
      const result = cp.spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, HOME: scratch, CODEGRAPH_TREE_TEST_CHILD: scratch, CODEGRAPH_TREE_TEST_MODE: mode }, encoding: 'utf8', timeout: 60000 })
      if (mode === 'release' || mode === 'ordinary-error') {
        assert.equal(result.status, 0, `${mode} regression: ${result.stdout}\n${result.stderr}`)
        console.log(result.stdout.trim())
      } else {
        assert.equal(result.status, 1, `poison should terminate with status 1: ${result.stdout}\n${result.stderr}`)
        assert.match(result.stderr, /function signature mismatch/)
        assert.match(result.stderr, /poison/i)
        console.log('PASS poisoned parser exits nonzero with context')
      }
    }
  } finally { fs.rmSync(scratch, { recursive: true, force: true }) }
} else {
  const scratch = process.env.CODEGRAPH_TREE_TEST_CHILD
  const { Engine } = require(path.join(scratch, 'engine.cjs'))
  const engine = new Engine()
  const dir = path.join(scratch, `project-${process.env.CODEGRAPH_TREE_TEST_MODE}`)
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'a.ts'), 'export function alpha() {}')
  fs.writeFileSync(path.join(dir, 'b.svelte'), '<script lang="ts">\nexport function beta() {}\n</script>')
  const project = await engine.getProject(dir)
  const parser = engine.parser
  if (process.env.CODEGRAPH_TREE_TEST_MODE === 'poison') {
    parser.parse = () => { throw new WebAssembly.RuntimeError('function signature mismatch') }
    try { project.index(true) } catch (error) { console.error('uncaught trap:', error.message); process.exit(42) }
    process.exit(43)
  }
  if (process.env.CODEGRAPH_TREE_TEST_MODE === 'ordinary-error') {
    parser.parse = () => { throw new Error('ENOENT /tmp/unreachable/x') }
    assert.throws(() => project.index(true), /ENOENT \/tmp\/unreachable\/x/)
    console.log('PASS ordinary error propagates without exiting')
    for (const p of engine.projects.values()) p.close()
    process.exit(0)
  }
  let parsed = 0
  let deleted = 0
  const parse = parser.parse.bind(parser)
  parser.parse = (...args) => {
    const tree = parse(...args)
    if (tree) {
      parsed++
      const remove = tree.delete.bind(tree)
      tree.delete = () => { deleted++; return remove() }
    }
    return tree
  }
  for (let i = 0; i < 10; i++) project.index(true)
  assert.equal(parsed, 20)
  assert.equal(deleted, parsed, 'every TypeScript and Svelte tree is released')
  console.log(`PASS released ${deleted}/${parsed} trees`)
  for (const p of engine.projects.values()) p.close()
}
