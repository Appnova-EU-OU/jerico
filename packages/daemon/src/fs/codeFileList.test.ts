import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { CODE_DISCOVERY_MAX_FRAME_BYTES, CODE_DISCOVERY_MAX_JOBS, CODE_DISCOVERY_MAX_PATHS, CODE_DISCOVERY_OPERATIONS } from '@jerico/shared'
import { handleCodeDiscoveryJob } from '../ws/code-discovery-jobs.js'
import { listCodeFiles } from './codeFileList.js'
import { resolveCodeRoot } from './codeDiscoveryIO.js'

function git(root: string, ...args: string[]): void {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr || String(result.error))
}

async function fixture(run: (root: string, bin: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'jerico-list-'))
  try {
    const root = join(directory, 'project')
    const bin = join(directory, 'bin')
    await Promise.all([mkdir(root), mkdir(bin)])
    await run(root, bin)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function fakeTool(bin: string, command: 'git' | 'rg', body: string): Promise<void> {
  const executable = join(bin, command)
  await writeFile(executable, `#!/bin/sh\n${body}\n`)
  await chmod(executable, 0o755)
}

const freshSignal = () => new AbortController().signal

if (process.platform === 'darwin') test('rejects a system alias whose allowed target redirects elsewhere', async () => {
  await fixture(async (root, outside) => {
    await mkdir(join(root, 'private'))
    await symlink('private/tmp', join(root, 'tmp'))
    await symlink(outside, join(root, 'private', 'tmp'))
    const originalLstat = fs.lstat
    const originalReadlink = fs.readlink
    const originalRealpath = fs.realpath
    const lstat = spyOn(fs, 'lstat').mockImplementation((name, options) =>
      originalLstat(name === '/tmp' ? join(root, 'tmp') : name === '/outside' ? outside : name, options as never) as never)
    const readlink = spyOn(fs, 'readlink').mockImplementation((name, options) =>
      name === '/tmp' ? Promise.resolve('/private/tmp') as never : originalReadlink(name, options as never) as never)
    const realpath = spyOn(fs, 'realpath').mockImplementation(async (name, options) => {
      if (name === '/tmp' || name === '/private/tmp') {
        const resolved = await originalRealpath(name === '/tmp' ? join(root, 'tmp') : join(root, 'private', 'tmp'))
        return (resolved === await originalRealpath(outside) ? '/outside' : resolved) as never
      }
      return originalRealpath(name, options as never) as never
    })
    try {
      await expect(resolveCodeRoot('/tmp', freshSignal())).rejects.toThrow('Discovery root escapes its bound path')
    } finally {
      realpath.mockRestore()
      readlink.mockRestore()
      lstat.mockRestore()
    }
  })
})

if (process.platform !== 'win32') test('rejects an ancestor moved outside immediately before final root resolution', async () => {
  await fixture(async (root, outside) => {
    const parent = join(root, 'parent')
    const leaf = join(parent, 'leaf')
    const moved = join(outside, 'parent')
    await mkdir(leaf, { recursive: true })
    const original = fs.realpath
    let triggered = false
    const hooked = spyOn(fs, 'realpath').mockImplementation(async (target, options) => {
      if (!triggered && String(target) === leaf) {
        triggered = true
        await fs.rename(parent, moved)
        await symlink(moved, parent)
      }
      return original(target, options as never) as never
    })
    try {
      await expect(resolveCodeRoot(leaf, freshSignal())).rejects.toThrow('Invalid discovery root')
      expect(triggered).toBe(true)
    } finally {
      hooked.mockRestore()
    }
  })
})

if (process.platform !== 'win32') test('lists exact Git names and excludes ignored, deleted, symlink and submodule entries', async () => {
  await fixture(async (root, bin) => {
    git(root, 'init', '-q')
    await writeFile(join(root, 'tracked.log'), 'tracked')
    await writeFile(join(root, 'deleted'), 'deleted')
    git(root, 'add', '--', 'tracked.log', 'deleted')
    await rm(join(root, 'deleted'))

    const name = ' a\nü\\z '
    const bomName = '\uFEFFfile'
    await writeFile(join(root, '.gitignore'), '*.log\n!important.log\n')
    await writeFile(join(root, 'ignored.log'), 'ignored')
    await writeFile(join(root, 'important.log'), 'included')
    await writeFile(join(root, name), 'literal name')
    await writeFile(join(root, bomName), 'BOM name')
    await mkdir(join(root, 'parent\\with\\slashes'))
    await writeFile(join(root, 'parent\\with\\slashes', 'file'), 'literal directory')
    await mkdir(join(root, 'sub'))
    await writeFile(join(root, 'sub', 'file'), 'included')
    await symlink(join(root, 'sub', 'file'), join(root, 'link'))
    await symlink(bin, join(root, 'external'))

    await mkdir(join(root, 'submodule'))
    await writeFile(join(root, 'submodule', 'asset'), 'excluded')
    const commit = '1234567890abcdef1234567890abcdef12345678'
    git(root, 'update-index', '--add', '--cacheinfo', `160000,${commit},submodule`)
    git(root, 'add', '--', 'link', 'external')
    await writeFile(join(root, 'sub', '.gitignore'), '*.txt\n!included.txt\n')
    await writeFile(join(root, 'sub', 'included.txt'), 'included')
    await writeFile(join(root, 'sub', 'excluded.txt'), 'excluded')

    const result = await listCodeFiles(root, freshSignal())
    expect(result).toEqual({
      paths: expect.arrayContaining([
        name, bomName, '.gitignore', 'important.log', 'tracked.log',
        'parent\\with\\slashes/file', 'sub/.gitignore', 'sub/file', 'sub/included.txt',
      ]),
      truncated: false, reasons: [],
    })
    expect(result.paths).toHaveLength(9)
    expect((await listCodeFiles(join(root, 'sub'), freshSignal())).paths.sort())
      .toEqual(['.gitignore', 'file', 'included.txt'])
  })
})

test('lists a case-variant binding only when it names the same directory', async () => {
  await fixture(async root => {
    const stored = join(root, 'SampleDir')
    const variant = join(root, 'sampledir')
    await mkdir(stored)
    git(stored, 'init', '-q')
    await writeFile(join(stored, 'one'), 'match')
    const variantInfo = await fs.stat(variant).catch(() => undefined)
    if (!variantInfo) {
      console.log('Case-insensitive binding check skipped: test volume is case-sensitive')
      await mkdir(variant)
      git(variant, 'init', '-q')
      await writeFile(join(variant, 'other'), '')
      expect((await listCodeFiles(stored, freshSignal())).paths).toEqual(['one'])
      expect((await listCodeFiles(variant, freshSignal())).paths).toEqual(['other'])
      return
    }
    expect(variantInfo.ino).toBe((await fs.stat(stored)).ino)
    expect(await listCodeFiles(variant, freshSignal())).toEqual({ paths: ['one'], reasons: [], truncated: false })
  })
})

if (process.platform !== 'win32') test('allows an interior alias following a case-variant ancestor', async () => {
  await fixture(async root => {
    const stored = join(root, 'SampleDir')
    const variant = join(root, 'sampledir')
    await mkdir(join(stored, 'nested'), { recursive: true })
    await symlink('.', join(stored, 'alias'))
    await writeFile(join(stored, 'nested', 'one'), '')
    git(join(stored, 'nested'), 'init', '-q')
    if (!(await fs.stat(variant).catch(() => undefined))) {
      console.log('Case-variant ancestor check skipped: test volume is case-sensitive')
      return
    }
    expect(await listCodeFiles(join(variant, 'alias', 'nested'), freshSignal()))
      .toEqual({ paths: ['one'], reasons: [], truncated: false })
  })
})

test('lists when AbortSignal.any is unavailable', async () => {
  await fixture(async root => {
    git(root, 'init', '-q')
    await writeFile(join(root, 'one'), 'match')
    const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'any')
    Reflect.deleteProperty(AbortSignal, 'any')
    try {
      expect(await listCodeFiles(root, freshSignal())).toEqual({ paths: ['one'], reasons: [], truncated: false })
    } finally {
      if (descriptor) Object.defineProperty(AbortSignal, 'any', descriptor)
    }
  })
})

if (process.platform !== 'win32') test('uses symlink-free component checks when a tracked parent becomes a symlink', async () => {
  await fixture(async (root, outside) => {
    git(root, 'init', '-q')
    await mkdir(join(root, 'dir'))
    await writeFile(join(root, 'dir', 'other'), 'tracked')
    git(root, 'add', 'dir/other')
    await rm(join(root, 'dir', 'other'))
    await rm(join(root, 'dir'), { recursive: true })
    await writeFile(join(outside, 'other'), 'outside')
    await symlink(outside, join(root, 'dir'))
    expect(await listCodeFiles(root, freshSignal())).toEqual({ paths: [], truncated: false, reasons: [] })
  })
})

if (process.platform !== 'win32') test('refuses a bound directory or its parent when replaced with a sibling link', async () => {
  await fixture(async (root, other) => {
    const nested = join(other, 'nested')
    await mkdir(nested)
    git(nested, 'init', '-q')
    await writeFile(join(nested, 'unrelated'), 'unrelated')
    await fs.rename(root, root + '-before')
    await symlink(other, root)

    for (const cwd of [root, join(root, 'nested'), `${root}/../bin`]) {
      expect(await listCodeFiles(cwd, freshSignal())).toEqual({
        paths: [], reasons: [], truncated: false, error: 'io_error',
      })
    }
  })
})

if (process.platform !== 'win32') test('allows an interior alias to a checked ancestor but refuses it as the bound folder', async () => {
  await fixture(async root => {
    git(root, 'init', '-q')
    const nested = join(root, 'nested')
    const alias = join(root, 'alias')
    await mkdir(nested)
    await writeFile(join(nested, 'one'), '')
    await symlink('.', alias)
    expect(await listCodeFiles(join(alias, 'nested'), freshSignal())).toEqual({
      paths: ['one'], reasons: [], truncated: false,
    })
    expect(await listCodeFiles(alias, freshSignal())).toEqual({
      paths: [], reasons: [], truncated: false, error: 'io_error',
    })
  })
})

if (process.platform === 'darwin') test('supports the standard macOS temporary-directory aliases', async () => {
  for (const base of ['/tmp', '/var/tmp']) {
    const root = await mkdtemp(join(base, 'jerico-list-root-alias-'))
    try {
      git(root, 'init', '-q')
      await writeFile(join(root, 'one'), '')
      expect(await listCodeFiles(root, freshSignal())).toEqual({ paths: ['one'], reasons: [], truncated: false })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
})

if (process.platform !== 'win32') test('checks the root identity again before spawning the inventory engine', async () => {
  await fixture(async (root, bin) => {
    const marker = join(bin, 'spawned')
    await fakeTool(bin, 'git', `printf started > '${marker}'`)
    const access = fs.access
    const hooked = spyOn(fs, 'access').mockImplementation(async (name, mode) => {
      if (name === join(bin, 'git')) {
        await fs.rename(root, root + '-before')
        await mkdir(root)
      }
      return access(name, mode)
    })
    try {
      expect(await listCodeFiles(root, freshSignal(), { executablePath: bin })).toEqual({
        paths: [], reasons: [], truncated: false, error: 'io_error',
      })
    } finally {
      hooked.mockRestore()
    }
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

if (process.platform !== 'win32') test('discards listed paths if the root changed before completion', async () => {
  await fixture(async (root, bin) => {
    const canonical = await fs.realpath(root)
    const file = join(canonical, 'one')
    await writeFile(file, '')
    await fakeTool(bin, 'git', "printf 'one\\000'")
    const lstat = fs.lstat
    let observed = false
    let changed = false
    const hooked = spyOn(fs, 'lstat').mockImplementation(async (name, options) => {
      const info = await lstat(name, options)
      if (name === file) observed = true
      if (name === canonical && observed && !changed) {
        await fs.rename(root, root + '-before')
        await mkdir(root)
        changed = true
      }
      return info
    })
    try {
      expect(await listCodeFiles(root, freshSignal(), { executablePath: bin })).toEqual({
        paths: [], reasons: [], truncated: false, error: 'io_error',
      })
      expect(changed).toBe(true)
    } finally {
      hooked.mockRestore()
    }
  })
})

if (process.platform !== 'win32') test('keeps complete NUL records when UTF-8 and paths span output chunks', async () => {
  await fixture(async (root, bin) => {
    await writeFile(join(root, 'a ü\nfilename '), '')
    await writeFile(join(root, 'ok'), '')
    await fakeTool(bin, 'rg', String.raw`
printf './a \303'
/bin/sleep 0.08
printf '\274\nfilename \000./ok\000\377\000./a \303\274\nfilename \000unterminated'
`)
    const result = await listCodeFiles(root, freshSignal(), { executablePath: bin })
    expect(result).toEqual({ paths: ['a ü\nfilename ', 'ok'], truncated: true, reasons: ['files_skipped'] })
  })
})

if (process.platform !== 'win32') test('uses rg outside Git with nested gitignore and without inspecting .git', async () => {
  await fixture(async root => {
    await mkdir(join(root, 'nested'))
    await writeFile(join(root, '.gitignore'), 'hidden.txt\n')
    await writeFile(join(root, 'hidden.txt'), '')
    await writeFile(join(root, '.dotfile'), '')
    await writeFile(join(root, 'nested', '.gitignore'), '*.log\n!keep.log\n')
    await writeFile(join(root, 'nested', 'skip.log'), '')
    await writeFile(join(root, 'nested', 'keep.log'), '')
    await mkdir(join(root, 'nested', '.git'))
    await writeFile(join(root, 'nested', '.git', 'private'), '')
    const result = await listCodeFiles(root, freshSignal())
    expect(result.error).toBeUndefined()
    expect(result.paths.sort()).toEqual(['.dotfile', '.gitignore', 'nested/.gitignore', 'nested/keep.log'])
  })
})

test('returns engine_unavailable when neither Git nor rg can be resolved', async () => {
  await fixture(async (root, bin) => {
    expect(await listCodeFiles(root, freshSignal(), { executablePath: bin })).toEqual({
      paths: [], truncated: false, reasons: [], error: 'engine_unavailable',
    })
  })
})

if (process.platform !== 'win32') describe('path limit cleanup', () => {
 let controller: AbortController | undefined
 let listing: Promise<void> | undefined
 let timer: ReturnType<typeof spyOn> | undefined
 afterEach(async () => {
  controller?.abort()
  timer?.mockRestore()
  await listing?.catch(() => {})
  timer?.mockRestore()
  controller = undefined; timer = undefined; listing = undefined
 }, 30_000)
 test('enforces the path limit only after observing one more valid unique file', async () => {
  controller = new AbortController()
  listing = fixture(async root => {
    git(root, 'init', '-q')
    for (let offset = 0; offset < CODE_DISCOVERY_MAX_PATHS; offset += 256) {
      await Promise.all(Array.from({ length: Math.min(256, CODE_DISCOVERY_MAX_PATHS - offset) }, (_, n) =>
        writeFile(join(root, `f-${offset + n}`), '')))
    }
    if (controller!.signal.aborted) return
    // This case isolates the path boundary; separate tests exercise the real
    // listing deadline. Keep that deadline from racing slow filesystem IO here.
    const realSetTimeout = globalThis.setTimeout
    timer = spyOn(globalThis, 'setTimeout').mockImplementation(((callback: TimerHandler, ms?: number, ...args: unknown[]) =>
      realSetTimeout(callback, ms === CODE_DISCOVERY_OPERATIONS.code_list_files.daemonTimeoutMs ? 2_147_483_647 : ms, ...args)) as typeof setTimeout)
    try {
      const exact = await listCodeFiles(root, controller!.signal)
      if (controller!.signal.aborted) return
      expect(exact.error).toBeUndefined()
      expect(exact.reasons).toEqual([])
      expect(exact.paths).toHaveLength(CODE_DISCOVERY_MAX_PATHS)
      await writeFile(join(root, 'z-one-more'), '')
      const above = await listCodeFiles(root, controller!.signal)
      if (controller!.signal.aborted) return
      expect(above.paths).toHaveLength(CODE_DISCOVERY_MAX_PATHS)
      expect(above.reasons).toEqual(['path_limit'])
    } finally { timer?.mockRestore() }
  })
  await listing
 }, 30_000)
})

if (process.platform !== 'win32') test('caps JSON-escaped filenames by serialized UTF-8 frame size', async () => {
  await fixture(async root => {
    git(root, 'init', '-q')
    const filePart = '\n'.repeat(180)
    for (let offset = 0; offset < 6000; offset += 200) {
      await Promise.all(Array.from({ length: 200 }, (_, n) => writeFile(join(root, `${filePart}${offset + n}`), '')))
    }
    const result = await listCodeFiles(root, freshSignal())
    expect(result.reasons).toContain('byte_limit')
    expect(result.paths.length).toBeGreaterThan(0)
    expect(Buffer.byteLength(JSON.stringify({
      type: 'code_list_files_result', requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ...result,
    }))).toBeLessThanOrEqual(CODE_DISCOVERY_MAX_FRAME_BYTES)
  })
}, 30_000)

if (process.platform !== 'win32') test('retains a complete partial list on deadline and kills and reaps the hung child', async () => {
  await fixture(async (root, bin) => {
    await writeFile(join(root, 'first'), '')
    await fakeTool(bin, 'git', String.raw`
trap '' TERM
echo $$ > pid
printf 'first\000'
while :; do /bin/sleep 1; done
`)
    const result = await listCodeFiles(root, freshSignal(), { executablePath: bin })
    expect(result).toEqual({ paths: ['first'], truncated: true, reasons: ['time_limit'] })
    const pid = Number(await readFile(join(root, 'pid'), 'utf8'))
    expect(() => process.kill(pid, 0)).toThrow()
  })
}, 6000)

if (process.platform !== 'win32') test('discards partial paths on deadline if the root changed', async () => {
  await fixture(async (root, bin) => {
    const canonical = await fs.realpath(root)
    await writeFile(join(root, 'first'), '')
    await fakeTool(bin, 'git', String.raw`
trap '' TERM
printf 'first\000'
while :; do /bin/sleep 1; done
`)
    const validated = Promise.withResolvers<void>()
    const original = fs.lstat
    let sawCandidate = false
    const hooked = spyOn(fs, 'lstat').mockImplementation(async (name, options) => {
      const info = await original(name, options)
      if (name === join(canonical, 'first')) sawCandidate = true
      if (name === canonical && sawCandidate) validated.resolve()
      return info
    })
    const controller = new AbortController()
    const listing = listCodeFiles(root, controller.signal, { executablePath: bin })
    try {
      await validated.promise
      await fs.rename(root, root + '-before')
      await mkdir(root)
      expect(await listing).toEqual({ paths: [], reasons: [], truncated: false, error: 'io_error' })
    } finally {
      controller.abort()
      await listing
      hooked.mockRestore()
    }
  })
}, 6000)

if (process.platform !== 'win32') test('cancellation discards partial data and waits for the hung child to be reaped', async () => {
  await fixture(async (root, bin) => {
    await fakeTool(bin, 'git', String.raw`
trap '' TERM
echo $$ > pid
while :; do /bin/sleep 1; done
`)
    const controller = new AbortController()
    const pending = listCodeFiles(root, controller.signal, { executablePath: bin })
    try {
      let pid = 0
      const deadline = performance.now() + 4000
      while (!pid && performance.now() < deadline) {
        pid = Number(await readFile(join(root, 'pid'), 'utf8').catch(() => '0'))
        if (!pid) await delay(10)
      }
      if (!pid) throw new Error('fixture git child did not write its PID within 4000ms')
      controller.abort()
      expect(await pending).toEqual({ paths: [], truncated: false, reasons: [], error: 'cancelled' })
      expect(() => process.kill(pid, 0)).toThrow()
    } finally {
      controller.abort()
      await pending
    }
  })
}, 10000)


if (process.platform !== 'win32') test('root metadata stalls release daemon slots on the listing deadline', async () => {
  await fixture(async (root, bin) => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const original = fs.realpath
    const stalled = spyOn(fs, 'realpath').mockImplementation(async (target, options) => {
      if (target === root) {
        entered.resolve()
        await release.promise
      }
      return original(target, options)
    })
    const frames: Array<Record<string, unknown>> = []
    const socket = { readyState: 1, bufferedAmount: 0, send: (frame: string) => frames.push(JSON.parse(frame)) }
    const request = { type: 'code_list_files' as const, cwd: root, daemonId: 'daemon', projectId: 'project' }
    const jobs = Array.from({ length: CODE_DISCOVERY_MAX_JOBS }, () =>
      handleCodeDiscoveryJob({ ...request, requestId: crypto.randomUUID() }, socket))
    try {
      await entered.promise
      const settled = await Promise.race([Promise.all(jobs).then(() => true), delay(3400, false)])
      expect(settled).toBe(true)
      expect(frames).toHaveLength(CODE_DISCOVERY_MAX_JOBS)
      for (const frame of frames) expect(frame).toMatchObject({ paths: [], truncated: true, reasons: ['time_limit'] })
      await handleCodeDiscoveryJob({ ...request, cwd: bin, requestId: crypto.randomUUID() }, socket)
      expect(frames.at(-1)?.error).toBeUndefined()
    } finally {
      release.resolve()
      await Promise.all(jobs)
      stalled.mockRestore()
    }
  })
}, 6000)

if (process.platform !== 'win32') test('cancel settles candidate validation even while its metadata is stalled', async () => {
  await fixture(async (root, bin) => {
    await writeFile(join(root, 'held'), '')
    await fakeTool(bin, 'git', String.raw`printf 'held\000'`)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const original = fs.lstat
    const stalled = spyOn(fs, 'lstat').mockImplementation(async (candidate, options) => {
      if (String(candidate).endsWith('/held')) {
        entered.resolve()
        await release.promise
      }
      return original(candidate, options)
    })
    const controller = new AbortController()
    const listing = listCodeFiles(root, controller.signal, { executablePath: bin })
    try {
      await entered.promise
      controller.abort()
      expect(await Promise.race([listing, delay(400, 'stalled')])).toEqual({
        paths: [], truncated: false, reasons: [], error: 'cancelled',
      })
    } finally {
      release.resolve()
      await listing
      stalled.mockRestore()
    }
  })
})
