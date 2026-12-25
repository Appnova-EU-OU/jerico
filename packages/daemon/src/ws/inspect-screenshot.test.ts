import { expect, test } from 'bun:test'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { __test_handleMessage } from './client'

async function inspect(panelCwd: string | undefined, requestCwd: string) {
  const writes: string[] = []
  const manager = {
    getLiveAgentIds: () => ['agent-1'],
    getLivePanels: () => [{ agentId: 'agent-1', cwd: panelCwd }],
    getAgentKey: () => 'claude',
    write: (_id: string, encoded: string) => { writes.push(Buffer.from(encoded, 'base64').toString()); return true },
  }
  await __test_handleMessage({ type: 'inspect_result', targetAgentId: 'agent-1', cwd: requestCwd,
    payload: { kind: 'element', tagName: 'div', selector: 'div', screenshotDataUrl: 'data:image/png;base64,aGVsbG8=' } } as any,
    { readyState: 1, send() {} } as any, manager as any, {} as any, {} as any)
  return writes
}

test('inspect persists only under the selected panel root despite a conflicting request cwd', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'inspect-root-'))
  try {
    const panel = path.join(temp, 'panel'); const outside = path.join(temp, 'outside')
    fs.mkdirSync(panel); fs.mkdirSync(outside)
    const writes = await inspect(panel, outside)
    expect(fs.readdirSync(outside)).toEqual([])
    const files = fs.readdirSync(path.join(panel, '.jerico-uploads'))
    expect(files).toHaveLength(1)
    expect(fs.readFileSync(path.join(panel, '.jerico-uploads', files[0]!), 'utf8')).toBe('hello')
    expect(writes[0]).toContain(`.jerico-uploads/${files[0]}`)
  } finally { fs.rmSync(temp, { recursive: true, force: true }) }
})

test('inspect still delivers context without a panel cwd and does not persist', async () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'inspect-no-root-'))
  try {
    const writes = await inspect(undefined, outside)
    expect(fs.readdirSync(outside)).toEqual([])
    expect(writes).toHaveLength(1)
    expect(writes[0]).not.toContain('.jerico-uploads')
  } finally { fs.rmSync(outside, { recursive: true, force: true }) }
})
