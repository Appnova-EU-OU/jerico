import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import {
  CODE_DISCOVERY_MAX_FRAME_BYTES, CODE_DISCOVERY_MAX_MATCH_FILES, CODE_DISCOVERY_MAX_MATCH_LINES,
  CODE_DISCOVERY_MAX_PREVIEW_CHARS, CODE_DISCOVERY_MAX_QUERY_BYTES, CODE_DISCOVERY_OPERATIONS, CODE_DISCOVERY_REASONS,
  type CodeDiscoveryError, type CodeDiscoveryReason, type CodeSearchFile, type CodeSearchTextOptions, type CodeSearchTextResult,
} from '@jerico/shared'
import {
  DiscoveryIOBusyError, WINDOWS, discoveryEnvironment, resolveCodeRoot, resolveDiscoveryExecutable,
  sameDiscoveryEntry, snapshotCodeFile, stopDiscoveryChildOnAbort, verifyCodeFileSnapshot, verifyCodeRootAtCompletion,
  waitForDiscoveryIO, type CodeDiscoveryRoot,
} from './codeDiscoveryIO.js'
import { listCodeFiles } from './codeFileList.js'

type SearchResult = Omit<CodeSearchTextResult, 'type' | 'requestId'>
type Match = CodeSearchFile['matches'][number]

const MAX_FILE_BYTES = 1024 * 1024
const MAX_READ_BYTES = 32 * MAX_FILE_BYTES
const MAX_RECORD_BYTES = 1024 * 1024
const MAX_STDOUT_BYTES = 4 * MAX_RECORD_BYTES
const MAX_STDERR_BYTES = 4096
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const EMPTY_FRAME_BYTES = Buffer.byteLength(JSON.stringify({
  type: 'code_search_text_result', requestId: '00000000-0000-0000-0000-000000000000',
  files: [], truncated: false, reasons: CODE_DISCOVERY_REASONS,
}))

interface Source {
  path: string
  firstLine: number
  lastLine: number
}

async function readSearchFile(
  root: CodeDiscoveryRoot, relative: string, budget: { read: number }, openFlags: number, signal: AbortSignal,
): Promise<Buffer | 'files_skipped' | 'file_size_limit' | 'byte_limit'> {
  try {
    const snapshot = await snapshotCodeFile(root, relative, signal)
    if (typeof snapshot === 'string') return 'files_skipped'

    signal.throwIfAborted()
    const handle = await open(snapshot.file.name, openFlags)
    try {
      signal.throwIfAborted()
      const before = await handle.stat({ bigint: true })
      if (!before.isFile() || before.nlink === 0n || !sameDiscoveryEntry(snapshot.file.stat, before)
        || !await verifyCodeFileSnapshot(snapshot.entries, signal)) return 'files_skipped'
      if (before.size > MAX_FILE_BYTES) return 'file_size_limit'
      const size = Number(before.size)
      if (size > MAX_READ_BYTES - budget.read) return 'byte_limit'

      const bytes = Buffer.allocUnsafe(size)
      for (let offset = 0; offset < size;) {
        signal.throwIfAborted()
        const { bytesRead } = await handle.read(bytes, offset, size - offset, offset)
        budget.read += bytesRead
        if (!bytesRead) return 'files_skipped'
        offset += bytesRead
      }
      signal.throwIfAborted()
      const after = await handle.stat({ bigint: true })
      if (after.size > MAX_FILE_BYTES) return 'file_size_limit'
      if (after.nlink === 0n || !sameDiscoveryEntry(before, after) || before.size !== after.size
        || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs
        || !await verifyCodeFileSnapshot(snapshot.entries, signal)) return 'files_skipped'
      return bytes
    } finally {
      // An open that resolves after cancellation still owns a descriptor.
      await handle.close()
    }
  } catch {
    signal.throwIfAborted()
    return 'files_skipped'
  }
}

async function feedSearchInput(
  stdin: Writable, cwd: string, root: CodeDiscoveryRoot, executablePath: string, openFlags: number, sources: Source[],
  reasons: Set<CodeDiscoveryReason>, signal: AbortSignal,
): Promise<CodeDiscoveryError | undefined> {
  try {
    const inventory = await listCodeFiles(cwd, signal, { executablePath, root })
    signal.throwIfAborted()
    if (inventory.error) return inventory.error
    for (const reason of inventory.reasons) reasons.add(reason)

    const budget = { read: 0 }
    let firstLine = 1
    for (const relative of inventory.paths) {
      const bytes = await waitForDiscoveryIO(signal, () => readSearchFile(root, relative, budget, openFlags, signal))
      if (typeof bytes === 'string') {
        reasons.add(bytes)
        if (bytes === 'byte_limit') break
        continue
      }
      if (!bytes.length) continue
      let text: string
      try {
        if (bytes.includes(0)) { reasons.add('files_skipped'); continue }
        text = decoder.decode(bytes).replace(/\r\n?/g, '\n')
      } catch {
        reasons.add('files_skipped')
        continue
      }
      if (!text.endsWith('\n')) text += '\n'
      let lines = 0
      for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) lines++
      // Publish the mapping before writing: rg may respond before the write callback.
      sources.push({ path: relative, firstLine, lastLine: firstLine + lines - 1 })
      firstLine += lines
      signal.throwIfAborted()
      await new Promise<void>((resolve, reject) => stdin.write(text, error => error ? reject(error) : resolve()))
    }
  } catch (error) {
    if (signal.aborted) return 'cancelled'
    return error instanceof DiscoveryIOBusyError ? 'busy' : 'io_error'
  } finally {
    if (!signal.aborted && !stdin.destroyed) stdin.end()
  }
}

function previewMatch(line: number, text: string): Match {
  if (text.endsWith('\n')) text = text.slice(0, -1)
  let characters = 0
  let end = 0
  for (const character of text) {
    if (characters === CODE_DISCOVERY_MAX_PREVIEW_CHARS) break
    characters++
    end += character.length
  }
  return { line, preview: text.slice(0, end), previewTruncated: end < text.length }
}

async function collectSearchOutput(
  stdout: Readable, sources: Source[], files: CodeSearchFile[], signal: AbortSignal,
): Promise<'byte_limit' | 'result_limit' | undefined> {
  const record = Buffer.allocUnsafe(MAX_RECORD_BYTES)
  let recordLength = 0
  let stdoutBytes = 0
  let frameBytes = EMPTY_FRAME_BYTES
  let matchCount = 0
  let sourceIndex = 0
  let previousLine = 0

  for await (const chunk of stdout as AsyncIterable<Buffer>) {
    if (signal.aborted) return
    const len = Math.min(chunk.length, MAX_STDOUT_BYTES - stdoutBytes)
    stdoutBytes += len
    const prefix = chunk.subarray(0, len)
    for (let offset = 0; offset < len;) {
      const newline = prefix.indexOf(10, offset)
      const end = newline < 0 ? len : newline
      if (recordLength + end - offset > MAX_RECORD_BYTES) return 'byte_limit'
      prefix.copy(record, recordLength, offset, end)
      recordLength += end - offset
      if (newline < 0) break

      const parsed = JSON.parse(decoder.decode(record.subarray(0, recordLength)))
      recordLength = 0
      offset = newline + 1
      if (parsed?.type === 'begin' || parsed?.type === 'end' || parsed?.type === 'summary') continue
      const line = parsed?.data?.line_number
      const text = parsed?.data?.lines?.text
      if (parsed?.type !== 'match' || !Number.isSafeInteger(line) || line <= previousLine || typeof text !== 'string') {
        throw new Error('Invalid ripgrep JSON record')
      }
      previousLine = line
      while (sources[sourceIndex] && line > sources[sourceIndex]!.lastLine) sourceIndex++
      const source = sources[sourceIndex]
      if (!source || line < source.firstLine) throw new Error('Unmapped ripgrep line')

      const lastFile = files.at(-1)
      const newFile = lastFile?.path !== source.path
      if (matchCount === CODE_DISCOVERY_MAX_MATCH_LINES || (newFile && files.length === CODE_DISCOVERY_MAX_MATCH_FILES)) {
        return 'result_limit'
      }
      const match = previewMatch(line - source.firstLine + 1, text)
      frameBytes += Buffer.byteLength(JSON.stringify(match))
      frameBytes += newFile
        ? Buffer.byteLength(JSON.stringify({ path: source.path, matches: [] })) + Number(files.length > 0)
        : 1
      if (frameBytes > CODE_DISCOVERY_MAX_FRAME_BYTES) return 'byte_limit'
      if (newFile) files.push({ path: source.path, matches: [match] })
      else lastFile.matches.push(match)
      matchCount++
    }
    if (len < chunk.length) return 'byte_limit'
  }
  if (recordLength && !signal.aborted) throw new Error('Incomplete ripgrep JSON record')
}

function searchArgs(options: CodeSearchTextOptions): string[] {
  const args = ['--no-config', '--engine', 'default', '--json', '--line-buffered', '--encoding', 'none']
  if (!options.regex) args.push('--fixed-strings')
  if (!options.caseSensitive) args.push('--ignore-case')
  if (options.wholeWord) args.push('--word-regexp')
  return [...args, '-e', options.query, '--', '-']
}

async function runSearchEngine(
  executable: string, env: NodeJS.ProcessEnv, cwd: string, root: CodeDiscoveryRoot, openFlags: number,
  options: CodeSearchTextOptions,
  files: CodeSearchFile[], reasons: Set<CodeDiscoveryReason>, signal: AbortSignal,
): Promise<CodeDiscoveryError | undefined> {
  const child = spawn(executable, searchArgs(options), {
    cwd: path.dirname(executable), env, shell: false, windowsHide: true, detached: !WINDOWS, stdio: ['pipe', 'pipe', 'pipe'],
  })
  const stopChild = stopDiscoveryChildOnAbort(child, signal)
  const feedStop = new AbortController()
  const stopFeeding = () => feedStop.abort()
  signal.addEventListener('abort', stopFeeding, { once: true })
  if (signal.aborted) stopFeeding()
  const sources: Source[] = []
  let spawnError: NodeJS.ErrnoException | undefined
  let outputError = false
  let limited = false
  const stderr = Buffer.allocUnsafe(MAX_STDERR_BYTES)
  let stderrBytes = 0

  child.on('error', (error: NodeJS.ErrnoException) => { spawnError = error })
  child.stdin.on('error', () => { /* The write callback handles EPIPE. */ })
  child.stderr.on('data', (chunk: Buffer) => {
    if (stderrBytes === MAX_STDERR_BYTES) return
    stderrBytes += chunk.copy(stderr, stderrBytes, 0, Math.min(chunk.length, MAX_STDERR_BYTES - stderrBytes))
  })
  const closed = new Promise<number | null>(resolve => child.once('close', code => {
    signal.removeEventListener('abort', stopFeeding)
    stopFeeding()
    resolve(code)
  }))
  const output = collectSearchOutput(child.stdout, sources, files, signal).then(limit => {
    if (!limit) return
    limited = true
    reasons.add(limit)
    stopFeeding()
    stopChild()
  }).catch(() => {
    if (signal.aborted) return
    outputError = true
    stopFeeding()
    stopChild()
  })
  const input = feedSearchInput(child.stdin, cwd, root, env.PATH ?? '', openFlags, sources, reasons, feedStop.signal)
  // Retain the job slot until rg (and any inventory child) have closed.
  const [code, inputError] = await Promise.all([closed, input, output])
  if (signal.aborted || limited) return
  if (spawnError) {
    return ['ENOENT', 'EACCES', 'ENOEXEC', 'EPERM'].includes(spawnError.code ?? '') ? 'engine_unavailable' : 'io_error'
  }
  if (code === 2) {
    const diagnostic = stderr.toString('utf8', 0, stderrBytes)
    if (/^rg: (?:regex parse error:|compiled regex exceeds size limit|the literal .* is not allowed in a regex)/.test(diagnostic)) {
      return 'invalid_pattern'
    }
  }
  if (outputError || (code !== 0 && code !== 1)) return 'io_error'
  return inputError === 'cancelled' ? 'io_error' : inputError
}

/** Search the bound project using the daemon's system ripgrep and verified stdin. */
export async function searchCodeText(
  cwd: string, options: CodeSearchTextOptions, signal: AbortSignal, runtime: { executablePath?: string } = {},
): Promise<SearchResult> {
  const failure = (error: CodeDiscoveryError): SearchResult => ({ files: [], truncated: false, reasons: [], error })
  if (signal.aborted) return failure('cancelled')
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || cwd.includes('\0')) return failure('io_error')
  const { query, regex, caseSensitive, wholeWord } = options
  if (typeof query !== 'string' || !query || /[\0\r\n\p{Surrogate}]/u.test(query)
    || Buffer.byteLength(query) > CODE_DISCOVERY_MAX_QUERY_BYTES
    || typeof regex !== 'boolean' || typeof caseSensitive !== 'boolean' || typeof wholeWord !== 'boolean') {
    return failure('invalid_request')
  }
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants
  if (!O_NOFOLLOW || !O_NONBLOCK) return failure('engine_unavailable')
  const openFlags = O_RDONLY | O_NOFOLLOW | O_NONBLOCK

  const files: CodeSearchFile[] = []
  const reasons = new Set<CodeDiscoveryReason>()
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => {
    reasons.add('time_limit')
    abort()
  }, CODE_DISCOVERY_OPERATIONS.code_search_text.daemonTimeoutMs)
  const result = (): SearchResult => ({ files, truncated: reasons.size > 0, reasons: [...reasons] })
  let root: CodeDiscoveryRoot | undefined
  try {
    root = await waitForDiscoveryIO(controller.signal, () => resolveCodeRoot(cwd, controller.signal))
    const env = discoveryEnvironment(runtime.executablePath ?? process.env.PATH ?? '')
    const executable = await waitForDiscoveryIO(controller.signal, () => resolveDiscoveryExecutable('rg', env, controller.signal))
    controller.signal.throwIfAborted()
    if (!executable) return failure('engine_unavailable')
    const error = await runSearchEngine(executable, env, cwd, root, openFlags, options, files, reasons, controller.signal)
    if (signal.aborted) return failure('cancelled')
    if (error) return failure(error)
  } catch (error) {
    if (signal.aborted) return failure('cancelled')
    if (!controller.signal.aborted) return failure(error instanceof DiscoveryIOBusyError ? 'busy' : 'io_error')
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }

  try {
    if (root) await verifyCodeRootAtCompletion(cwd, root, signal)
    return signal.aborted ? failure('cancelled') : result()
  } catch (error) {
    if (signal.aborted) return failure('cancelled')
    return failure(error instanceof DiscoveryIOBusyError ? 'busy' : 'io_error')
  }
}
