import { describe, expect, test } from 'bun:test'
import { fromWire, inboundToNative, installOutboundPathAlias, outboundToWire, toWire } from '../ws/win-paths.js'

describe('fromWire / toWire', () => {
  test('alias → native', () => {
    expect(fromWire('/c/Users/me/x')).toBe('C:\\Users\\me\\x')
    expect(fromWire('/c')).toBe('C:\\')
    expect(fromWire('/d/code')).toBe('D:\\code')
  })

  test('non-alias values pass through', () => {
    for (const v of ['C:\\Users\\me', '~', '~/x', 'src/lib', '/', '/tmp/x', '/cc/x', '.jerico-uploads/a.png', '', undefined, 3]) {
      expect(fromWire(v)).toBe(v)
    }
  })

  test('native → alias', () => {
    expect(toWire('C:\\Users\\me\\x')).toBe('/c/Users/me/x')
    expect(toWire('C:\\')).toBe('/c')
    expect(toWire('c:/Users/me')).toBe('/c/Users/me')
    expect(toWire('src\\lib\\a.ts')).toBe('src/lib/a.ts')
  })

  test('aliases, POSIX and UNC pass through toWire', () => {
    for (const v of ['/c/Users/me', 'src/lib', '~', '\\\\srv\\share', '', null]) expect(toWire(v)).toBe(v)
  })

  test('round trip is exact for stored aliases', () => {
    for (const a of ['/c', '/c/Users/me', '/c/Users/me/Desktop/Samples/jerico', '/d/x y/z']) {
      expect(toWire(fromWire(a))).toBe(a)
    }
  })

  test('both directions are idempotent', () => {
    const n = 'C:\\Users\\me'
    expect(fromWire(fromWire('/c/Users/me'))).toBe(n)
    expect(toWire(toWire(n))).toBe('/c/Users/me')
  })
})

describe('inboundToNative', () => {
  test('rewrites only listed fields of listed types', () => {
    const spawn = { type: 'spawn', cwd: '/c/Users/me/p', daemonLocalPath: '/c/Users/me/p', systemPrompt: 'cd /c/Users/me' }
    inboundToNative(spawn)
    expect(spawn).toEqual({ type: 'spawn', cwd: 'C:\\Users\\me\\p', daemonLocalPath: 'C:\\Users\\me\\p', systemPrompt: 'cd /c/Users/me' })

    const read = { type: 'file_read', cwd: '/c/Users/me/p', path: 'src/x.ts' }
    inboundToNative(read)
    expect(read).toEqual({ type: 'file_read', cwd: 'C:\\Users\\me\\p', path: 'src/x.ts' })

    const input = { type: 'input', data: '/c/Zm9v' }
    inboundToNative(input)
    expect(input.data).toBe('/c/Zm9v')

    const rm = { type: 'scheduled_cleanup_remove', removal: { projectCwd: '/c/p', worktreePath: '/c/p/.jerico/sched/1/a' } }
    inboundToNative(rm)
    expect(rm.removal).toEqual({ projectCwd: 'C:\\p', worktreePath: 'C:\\p\\.jerico\\sched\\1\\a' })
  })

  test('report artifact paths preserve native, relative and escape values while translating aliases', () => {
    for (const [input, expected] of [
      ['/c/work/repo/report.md', 'C:\\work\\repo\\report.md'],
      ['C:\\work\\repo\\report.md', 'C:\\work\\repo\\report.md'],
      ['docs/report.md', 'docs/report.md'],
      ['../outside.md', '../outside.md'],
    ]) {
      const message = { type: 'report_artifact_exists', cwd: '/c/work/repo', path: input }
      inboundToNative(message)
      expect(message.cwd).toBe('C:\\work\\repo')
      expect(message.path).toBe(expected)
    }
  })

  test('translates code discovery cwd and keeps query text literal', () => {
    for (const type of ['code_list_files', 'code_search_text', 'code_cancel_request']) {
      const message = { type, cwd: '/c/project ', query: '/c/literal' }
      inboundToNative(message)
      expect(message).toEqual({ type, cwd: 'C:\\project ', query: '/c/literal' })
    }
  })

  test('dir_list keeps ~ and native paths', () => {
    const a = { type: 'dir_list', path: '~' }; inboundToNative(a); expect(a.path).toBe('~')
    const b = { type: 'dir_list', path: '/c/Users' }; inboundToNative(b); expect(b.path).toBe('C:\\Users')
  })
})

describe('outboundToWire', () => {
  test('dir_list_result paths become aliases', () => {
    const out = JSON.parse(outboundToWire(JSON.stringify({
      type: 'dir_list_result', requestId: 'r', path: 'C:\\Users\\me',
      entries: [{ name: 'apps', path: 'C:\\Users\\me\\apps' }],
    })))
    expect(out.path).toBe('/c/Users/me')
    expect(out.entries[0]).toEqual({ name: 'apps', path: '/c/Users/me/apps' })
  })

  test('relative list_dir entries get forward slashes', () => {
    const out = JSON.parse(outboundToWire(JSON.stringify({ type: 'list_dir_result', path: 'src', entries: [{ path: 'src\\lib' }] })))
    expect(out.entries[0].path).toBe('src/lib')
  })

  test('unlisted types are returned byte-identical without parsing', () => {
    const output = JSON.stringify({ type: 'output', agentId: 'p', data: 'QzpcVXNlcnM=' })
    expect(outboundToWire(output)).toBe(output)
    expect(outboundToWire('not json')).toBe('not json')
  })

  test('replayed frames are unchanged', () => {
    const once = outboundToWire(JSON.stringify({ type: 'agent_spawned', cwd: 'C:\\Users\\me' }))
    expect(outboundToWire(once)).toBe(once)
  })

  test('installOutboundPathAlias rewrites strings and passes binary frames', () => {
    const sent: unknown[] = []
    const sock = { send: (d: unknown, cb?: unknown) => { sent.push(d, cb) } }
    installOutboundPathAlias(sock)
    const cb = () => {}
    sock.send(JSON.stringify({ type: 'agent_spawned', cwd: 'C:\\x' }), cb)
    const buf = Buffer.from([0xff, 0xd8])
    sock.send(buf)
    expect(JSON.parse(sent[0] as string).cwd).toBe('/c/x')
    expect(sent[1]).toBe(cb)
    expect(sent[2]).toBe(buf)
  })
})
