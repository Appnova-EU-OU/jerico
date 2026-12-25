import { expect, spyOn, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { CODE_DISCOVERY_MAX_FRAME_BYTES, CODE_DISCOVERY_MAX_JOBS, type CodeSearchTextOptions, type CodeSearchTextRequest } from '@jerico/shared'
import { handleCodeDiscoveryJob } from '../ws/code-discovery-jobs.js'
import { searchCodeText } from './codeTextSearch.js'

const MiB = 1024 * 1024

async function fixture(run: (root: string, bin: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'jerico-search-'))
  try {
    const root = path.join(dir, 'project')
    const bin = path.join(dir, 'bin')
    await Promise.all([fs.mkdir(root), fs.mkdir(bin)])
    const git = spawnSync('git', ['init', '-q'], { cwd: root })
    if (git.status !== 0) throw new Error(git.stderr?.toString() || String(git.error))
    await run(root, bin)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

function search(root: string, query: string, options: Partial<CodeSearchTextOptions> = {}, executablePath?: string) {
  return searchCodeText(root, { query, regex: false, caseSensitive: true, wholeWord: false, ...options },
    new AbortController().signal, { executablePath })
}

function request(cwd: string): CodeSearchTextRequest {
  return {
    type: 'code_search_text', requestId: crypto.randomUUID(), daemonId: 'daemon', projectId: 'project', cwd,
    query: 'match', regex: false, caseSensitive: true, wholeWord: false,
  }
}

test('searches when AbortSignal.any is unavailable', async () => {
  await fixture(async root => {
    await fs.writeFile(path.join(root, 'one'), 'match')
    const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'any')
    Reflect.deleteProperty(AbortSignal, 'any')
    try {
      const result = await search(root, 'match')
      expect(result.error).toBeUndefined()
      expect(result.files).toMatchObject([{ path: 'one', matches: [{ line: 1 }] }])
    } finally {
      if (descriptor) Object.defineProperty(AbortSignal, 'any', descriptor)
    }
  })
})

test('uses fixed strings, Rust regex, case switches and Unicode word boundaries', async () => {
  await fixture(async root => {
    await fs.writeFile(path.join(root, 'words'), 'café\nCAFÉ\npré-café!\nxcafé\ncafé中\n[a]a\naaa\n')
    const lines = async (query: string, options: Partial<CodeSearchTextOptions> = {}) => {
      const result = await search(root, query, options)
      expect(result.truncated).toBe(false)
      expect(result.error).toBeUndefined()
      return result.files.flatMap(file => file.matches.map(match => match.line))
    }
    expect(await lines('[a]')).toEqual([6])
    expect(await lines('a{2,}.$', { regex: true })).toEqual([7])
    expect(await lines('café', { wholeWord: true })).toEqual([1, 3])
    expect(await lines('café', { wholeWord: true, caseSensitive: false })).toEqual([1, 2, 3])
  })
})

test('returns typed pattern and request errors even when the project contains no files', async () => {
  await fixture(async root => {
    for (const query of ['[', '(?=a)', '\\n', 'a{6553600}']) {
      expect(await search(root, query, { regex: true })).toEqual({
        files: [], truncated: false, reasons: [], error: 'invalid_pattern',
      })
    }
    for (const query of ['', 'a\nb', 'a\rb', 'a\0b', 'é'.repeat(129)]) {
      expect((await search(root, query)).error).toBe('invalid_request')
    }
    expect(await search(root, 'a')).toEqual({ files: [], truncated: false, reasons: [] })
  })
})

test('bounds an adversarial backtracking-shaped pattern with the default Rust engine', async () => {
  await fixture(async root => {
    await fs.writeFile(path.join(root, 'linear'), 'a'.repeat(900_000) + '!\n')
    expect(await search(root, '^(a+)+$', { regex: true })).toEqual({ files: [], truncated: false, reasons: [] })
  })
}, 4500)

test('keeps CRLF, CR, empty and unterminated lines mapped to the original file', async () => {
  await fixture(async root => {
    await fs.writeFile(path.join(root, 'a'), 'left\r\n\rhit A\rhit B')
    await fs.writeFile(path.join(root, 'b'), 'right\r\nhit C\n')
    await fs.writeFile(path.join(root, 'c'), '')
    expect(await search(root, '^.*$', { regex: true })).toEqual({
      files: [
        { path: 'a', matches: ['left', '', 'hit A', 'hit B'].map((preview, index) => ({
          line: index + 1, preview, previewTruncated: false,
        })) },
        { path: 'b', matches: ['right', 'hit C'].map((preview, index) => ({
          line: index + 1, preview, previewTruncated: false,
        })) },
      ],
      reasons: [], truncated: false,
    })
  })
})

if (process.platform !== 'win32') test('reuses Git discovery and preserves literal backslashes, newlines and Unicode in paths', async () => {
  await fixture(async root => {
    const dir = 'chapter\\one'
    const file = ' ü\nname '
    await fs.mkdir(path.join(root, dir))
    await fs.writeFile(path.join(root, dir, file), 'match')
    await fs.writeFile(path.join(root, 'tracked.log'), 'match')
    expect(spawnSync('git', ['add', 'tracked.log'], { cwd: root }).status).toBe(0)
    await fs.writeFile(path.join(root, '.gitignore'), '*.log\n')
    await fs.writeFile(path.join(root, 'ignored.log'), 'match')
    const result = await search(root, 'match')
    expect(result.files.map(group => group.path)).toEqual([`${dir}/${file}`, 'tracked.log'])
    expect(result.truncated).toBe(false)
  })
})

test('skips binary, invalid UTF-8 and oversized files with different reasons', async () => {
  await fixture(async root => {
    await fs.writeFile(path.join(root, 'a-nul'), 'match\0')
    await fs.writeFile(path.join(root, 'b-invalid'), Buffer.from([0xff, 0xfd]))
    await fs.writeFile(path.join(root, 'c-too-big'), 'match\n' + 'x'.repeat(MiB))
    await fs.writeFile(path.join(root, 'd-good'), 'match\n' + 'x'.repeat(MiB - 6))
    const result = await search(root, 'match')
    expect(result.files.map(file => file.path)).toEqual(['d-good'])
    expect(result.truncated).toBe(true)
    expect(result.reasons.sort()).toEqual(['file_size_limit', 'files_skipped'])
  })
})

test('charges discarded binary input against the 32 MiB read cap', async () => {
  await fixture(async root => {
    const binary = Buffer.alloc(MiB)
    await Promise.all(Array.from({ length: 32 }, (_, i) =>
      fs.writeFile(path.join(root, `a-${String(i).padStart(2, '0')}`), binary)))
    await fs.writeFile(path.join(root, 'z'), 'match')
    expect(await search(root, 'match')).toEqual({
      files: [], reasons: ['files_skipped', 'byte_limit'], truncated: true,
    })
  })
})

test('only reports the 500-line and 100-file caps after observing an omitted match', async () => {
  await fixture(async root => {
    const first = path.join(root, '000')
    await fs.writeFile(first, 'match\n'.repeat(500))
    const exactLines = await search(root, 'match')
    expect(exactLines.files[0]?.matches).toHaveLength(500)
    expect(exactLines.truncated).toBe(false)
    await fs.appendFile(first, 'match')
    const extraLine = await search(root, 'match')
    expect(extraLine.files[0]?.matches).toHaveLength(500)
    expect(extraLine.reasons).toEqual(['result_limit'])

    await fs.writeFile(first, 'match')
    await Promise.all(Array.from({ length: 99 }, (_, i) =>
      fs.writeFile(path.join(root, String(i + 1).padStart(3, '0')), 'match')))
    const exactFiles = await search(root, 'match')
    expect(exactFiles.files).toHaveLength(100)
    expect(exactFiles.truncated).toBe(false)
    await fs.writeFile(path.join(root, '100'), 'match')
    const extraFile = await search(root, 'match')
    expect(extraFile.files).toHaveLength(100)
    expect(extraFile.reasons).toEqual(['result_limit'])
  })
})

test('previews count Unicode scalar values on a long line', async () => {
  await fixture(async root => {
    const text = '😀'.repeat(25_000)
    await fs.writeFile(path.join(root, 'long'), text + 'match')
    expect((await search(root, 'match')).files[0]?.matches).toEqual([
      { line: 1, preview: '😀'.repeat(240), previewTruncated: true },
    ])
  })
})

test('uses a typed error when system rg is missing', async () => {
  await fixture(async (root, bin) => {
    expect(await search(root, 'anything', {}, bin)).toEqual({
      files: [], reasons: [], truncated: false, error: 'engine_unavailable',
    })
  })
})

if (process.platform !== 'win32') test('accepts plain discovery requests and pins a fresh root identity for each job', async () => {
  await fixture(async (root, other) => {
    const frames: Array<Record<string, unknown>> = []
    const socket = { readyState: 1, bufferedAmount: 0, send: (frame: string) => frames.push(JSON.parse(frame)) }
    await fs.writeFile(path.join(root, 'original'), 'match')
    await handleCodeDiscoveryJob(request(root), socket)
    expect(frames.shift()?.files).toMatchObject([{ path: 'original' }])

    await fs.rename(root, root + '-before')
    await fs.mkdir(root)
    await fs.writeFile(path.join(root, 'replacement'), 'match')
    await handleCodeDiscoveryJob(request(root), socket)
    expect(frames.shift()?.files).toMatchObject([{ path: 'replacement' }])

    await fs.rename(root, root + '-replacement')
    await fs.writeFile(path.join(other, 'unrelated'), 'match')
    await fs.symlink(other, root)
    await handleCodeDiscoveryJob(request(root), socket)
    expect(frames.shift()).toMatchObject({ error: 'io_error', files: [], reasons: [], truncated: false })
  })
})

if (process.platform !== 'win32') test('discards matches if the root is replaced after the file is read', async () => {
  await fixture(async root => {
    const file = path.join(await fs.realpath(root), 'one')
    await fs.writeFile(file, 'match')
    const open = fs.open
    let changed = false
    const hooked = spyOn(fs, 'open').mockImplementation(async (name, ...args) => {
      const handle = await open(name, ...args)
      if (name === file) {
        const close = handle.close.bind(handle)
        handle.close = async () => {
          await close()
          await fs.rename(root, root + '-before')
          await fs.mkdir(root)
          changed = true
        }
      }
      return handle
    })
    try {
      expect(await search(root, 'match')).toEqual({ files: [], reasons: [], truncated: false, error: 'io_error' })
      expect(changed).toBe(true)
    } finally {
      hooked.mockRestore()
    }
  })
})

for (const flag of ['O_NOFOLLOW', 'O_NONBLOCK'] as const) {
  test(`refuses search when ${flag} is unavailable`, async () => {
    await fixture(async root => {
      const descriptor = Object.getOwnPropertyDescriptor(constants, flag)
      Object.defineProperty(constants, flag, { configurable: true, value: undefined })
      try {
        expect(await search(root, 'match')).toEqual({
          files: [], reasons: [], truncated: false, error: 'engine_unavailable',
        })
      } finally {
        if (descriptor) Object.defineProperty(constants, flag, descriptor)
        else Reflect.deleteProperty(constants, flag)
      }
    })
  })
}

for (const replaceParent of [false, true]) {
  if (process.platform !== 'win32') test(`rejects a symlink swap before open (${replaceParent ? 'parent' : 'leaf'})`, async () => {
    await fixture(async (root, outside) => {
      const dir = path.join(await fs.realpath(root), 'dir')
      await fs.mkdir(dir)
      const file = path.join(dir, 'file')
      await fs.writeFile(file, 'initial')
      await fs.writeFile(path.join(outside, 'file'), 'match outside')
      const original = fs.open
      let swapped = false
      const hooked = spyOn(fs, 'open').mockImplementation(async (target, ...args) => {
        if (String(target) === file && !swapped) {
          swapped = true
          const replaced = replaceParent ? dir : file
          await fs.rename(replaced, replaced + '-before')
          await fs.symlink(replaceParent ? outside : path.join(outside, 'file'), replaced)
        }
        return original(target, ...args)
      })
      try {
        const result = await search(root, 'match')
        expect(swapped).toBe(true)
        expect(result).toEqual({ files: [], reasons: ['files_skipped'], truncated: true })
      } finally {
        hooked.mockRestore()
      }
    })
  })
}

if (process.platform !== 'win32') test('a search cancellation kills and reaps rg even if it ignores SIGTERM', async () => {
  await fixture(async (root, bin) => {
    await fs.writeFile(path.join(root, 'one'), 'match')
    await fs.writeFile(path.join(bin, 'rg'), '#!/bin/sh\ntrap "" TERM\necho $$ > pid\nwhile :; do /bin/sleep 1; done\n', { mode: 0o755 })
    const controller = new AbortController()
    const pending = searchCodeText(root, request(root), controller.signal, { executablePath: bin + path.delimiter + process.env.PATH })
    try {
      let pid = 0
      for (let attempt = 0; attempt < 100 && !pid; attempt++) {
        pid = Number(await fs.readFile(path.join(bin, 'pid'), 'utf8').catch(() => '0'))
        if (!pid) await delay(10)
      }
      expect(pid).toBeGreaterThan(0)
      controller.abort()
      expect(await pending).toEqual({ files: [], reasons: [], truncated: false, error: 'cancelled' })
      expect(() => process.kill(pid, 0)).toThrow()
    } finally {
      controller.abort()
      await pending
    }
  })
})

test('socket cancellation frees stalled descriptor opens without sending a late terminal', async () => {
  await fixture(async root => {
    const target = path.join(await fs.realpath(root), 'held')
    await fs.writeFile(target, 'match')
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const handles: Array<Promise<fs.FileHandle>> = []
    const original = fs.open
    const hooked = spyOn(fs, 'open').mockImplementation(async (candidate, ...args) => {
      if (String(candidate) !== target) return original(candidate, ...args)
      const held = release.promise.then(() => original(candidate, ...args))
      handles.push(held)
      if (handles.length === CODE_DISCOVERY_MAX_JOBS) entered.resolve()
      return held
    })
    const frames: string[] = []
    const socket = { readyState: 1, bufferedAmount: 0, send: (frame: string) => frames.push(frame) }
    const requests = Array.from({ length: CODE_DISCOVERY_MAX_JOBS }, () => request(root))
    const pending = requests.map(item => handleCodeDiscoveryJob(item, socket))
    try {
      expect(await Promise.race([entered.promise.then(() => true), delay(2000, false)])).toBe(true)
      await handleCodeDiscoveryJob(request(root), socket)
      expect(JSON.parse(frames.pop()!)).toMatchObject({ type: 'code_search_text_result', error: 'busy' })
      for (const item of requests) await handleCodeDiscoveryJob({ ...item, type: 'code_cancel_request' }, socket)
      expect(await Promise.race([Promise.all(pending).then(() => true), delay(600, false)])).toBe(true)
      expect(frames).toEqual([])
      hooked.mockRestore()
      await handleCodeDiscoveryJob(request(root), socket)
      expect(JSON.parse(frames[0]!)).toMatchObject({
        type: 'code_search_text_result', files: [{ path: 'held', matches: [{ line: 1, preview: 'match', previewTruncated: false }] }],
      })
      expect(Buffer.byteLength(frames[0]!)).toBeLessThanOrEqual(CODE_DISCOVERY_MAX_FRAME_BYTES)
    } finally {
      hooked.mockRestore()
      release.resolve()
      await Promise.allSettled([...pending, ...handles])
    }
  })
})

if (process.platform !== 'win32') test('retains complete matches at both raw stdout caps', async () => {
  await fixture(async (root, bin) => {
    await fs.writeFile(path.join(root, 'one'), 'match')
    await fs.writeFile(path.join(bin, 'rg'), '#!/bin/sh\n/bin/cat >/dev/null\n/bin/cat output\n', { mode: 0o755 })
    const exePath = bin + path.delimiter + process.env.PATH
    const match = JSON.stringify({ type: 'match', data: { line_number: 1, lines: { text: 'match\n' } } }) + '\n'
    const extraLargeRecord = JSON.stringify({ type: 'summary', padding: 'x'.repeat(MiB) }) + '\n'
    const tooManyRecords = (JSON.stringify({ type: 'summary', padding: 'x'.repeat(MiB / 2) }) + '\n').repeat(8)
    for (const output of [extraLargeRecord, tooManyRecords]) {
      await fs.writeFile(path.join(bin, 'output'), match + output)
      expect(await search(root, 'match', {}, exePath)).toEqual({
        files: [{ path: 'one', matches: [{ line: 1, preview: 'match', previewTruncated: false }] }],
        reasons: ['byte_limit'], truncated: true,
      })
    }
    await fs.writeFile(path.join(bin, 'output'), match.trimEnd())
    expect(await search(root, 'match', {}, exePath)).toEqual({
      files: [], reasons: [], truncated: false, error: 'io_error',
    })
  })
})

if (process.platform !== 'win32') test('retains complete matches and reaps the child on the six-second deadline', async () => {
  await fixture(async (root, bin) => {
    await fs.writeFile(path.join(root, 'one'), 'match')
    await fs.writeFile(path.join(bin, 'rg'), String.raw`#!/bin/sh
trap '' TERM
echo $$ > pid
/bin/cat >/dev/null
printf '%s\n' '{"type":"match","data":{"line_number":1,"lines":{"text":"match\n"}}}'
printf '%s' '{"type":"match"'
while :; do /bin/sleep 1; done
`, { mode: 0o755 })
    const result = await search(root, 'match', {}, bin + path.delimiter + process.env.PATH)
    expect(result).toEqual({
      files: [{ path: 'one', matches: [{ line: 1, preview: 'match', previewTruncated: false }] }],
      reasons: ['time_limit'], truncated: true,
    })
    const pid = Number(await fs.readFile(path.join(bin, 'pid'), 'utf8'))
    expect(() => process.kill(pid, 0)).toThrow()
  })
}, 9000)
