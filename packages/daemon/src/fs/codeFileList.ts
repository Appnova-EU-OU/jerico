import { spawn } from 'node:child_process'
import path from 'node:path'
import {
  CODE_DISCOVERY_MAX_FRAME_BYTES, CODE_DISCOVERY_MAX_PATH_BYTES, CODE_DISCOVERY_MAX_PATHS,
  CODE_DISCOVERY_OPERATIONS, type CodeListFilesResult,
} from '@jerico/shared'
import {
  DiscoveryIOBusyError, NULL_DEVICE, WINDOWS, discoveryEnvironment, resolveCodeRoot, resolveDiscoveryExecutable,
  snapshotCodeFile, stopDiscoveryChildOnAbort, verifyCodeRoot, verifyCodeRootAtCompletion,
  waitForDiscoveryIO, type CodeDiscoveryRoot,
} from './codeDiscoveryIO.js'

export type CodeFileInventory = Omit<CodeListFilesResult, 'type' | 'requestId'>

const VALIDATION_BATCH_SIZE = 32
const MAX_RAW_BYTES = 2 * 1024 * 1024
const MAX_STDERR_BYTES = 4096
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

interface ListCodeFilesOptions {
  /** Absolute executable search directories. Defaults to the daemon's PATH. */
  executablePath?: string
  /** A search can pin the root identity across listing and descriptor reads. */
  root?: CodeDiscoveryRoot
}

async function checkCandidate(
  root: CodeDiscoveryRoot, relative: string, signal: AbortSignal,
): Promise<'include' | 'exclude' | 'skipped'> {
  try {
    const snapshot = await snapshotCodeFile(root, relative, signal)
    return typeof snapshot === 'string' ? snapshot : 'include'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'exclude' : 'skipped'
  }
}

interface Enumeration {
  code: number | null
  missing: boolean
  stderr: string
  streamError: boolean
}

async function enumerate(
  command: 'git' | 'rg', args: string[], cwd: string, root: CodeDiscoveryRoot,
  env: NodeJS.ProcessEnv, signal: AbortSignal,
  consume: (record: Buffer) => boolean | Promise<boolean>, flush: () => Promise<boolean>,
  limit: () => void, incomplete: () => void,
): Promise<Enumeration> {
  const executable = await waitForDiscoveryIO(signal, () => resolveDiscoveryExecutable(command, env, signal))
  if (!executable || signal.aborted) return { code: null, missing: !executable, stderr: '', streamError: false }
  await verifyCodeRoot(cwd, root, signal)
  signal.throwIfAborted()
  const child = spawn(executable, args, { cwd: root.name, env, shell: false, windowsHide: true, detached: !WINDOWS, stdio: ['ignore', 'pipe', 'pipe'] })
  const stderr: Buffer[] = []
  let stderrBytes = 0
  let missing = false
  let streamError = false
  let stopping = false
  const stopChild = stopDiscoveryChildOnAbort(child, signal)
  const stop = () => {
    stopping = true
    stopChild()
  }
  const closed = new Promise<number | null>(resolve => {
    child.on('error', (error: NodeJS.ErrnoException) => {
      missing = error.code === 'ENOENT' || error.code === 'EACCES'
      streamError = !missing
    })
    child.once('close', resolve)
  })
  child.stderr.on('data', (chunk: Buffer) => {
    if (stderrBytes >= MAX_STDERR_BYTES) return
    const prefix = chunk.subarray(0, MAX_STDERR_BYTES - stderrBytes)
    stderr.push(prefix)
    stderrBytes += prefix.length
  })

  // Carry only the current NUL-delimited record across chunks. Once an
  // oversized record is seen, discard its bytes through the next delimiter.
  let rawBytes = 0
  let partial = Buffer.alloc(0)
  let oversized = false
  try {
    read: for await (const value of child.stdout) {
      if (signal.aborted) break
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value)
      const prefix = chunk.subarray(0, MAX_RAW_BYTES - rawBytes)
      rawBytes += prefix.length
      for (let offset = 0; offset < prefix.length;) {
        const nul = prefix.indexOf(0, offset)
        const segment = prefix.subarray(offset, nul < 0 ? undefined : nul)
        if (!oversized) {
          if (partial.length + segment.length > CODE_DISCOVERY_MAX_PATH_BYTES) {
            oversized = true
            partial = Buffer.alloc(0)
            incomplete()
          } else {
            partial = partial.length ? Buffer.concat([partial, segment]) : segment
          }
        }
        if (nul < 0) break
        if (!oversized) {
          const keepReading = consume(partial)
          if (!(typeof keepReading === 'boolean' ? keepReading : await keepReading)) {
            stop()
            break read
          }
        }
        partial = Buffer.alloc(0)
        oversized = false
        offset = nul + 1
      }
      if (prefix.length < chunk.length) limit()
      if (!await flush() || prefix.length < chunk.length) { stop(); break }
    }
    if (!stopping && !signal.aborted && (partial.length || oversized)) incomplete()
  } catch (error) {
    streamError = !stopping && !signal.aborted && !missing
    stop()
    if (error instanceof DiscoveryIOBusyError) throw error
  } finally {
    // stdout can finish before the process does. Hold the slot until close
    // (exit plus both pipes drained), including termination escalation.
    await closed
  }
  return { code: await closed, missing, stderr: Buffer.concat(stderr).toString('utf8'), streamError }
}

/** Enumerate regular working-tree files. Paths are exact project-relative wire
 * names with slash separators. The abort signal is owned by the WS request. */
export async function listCodeFiles(cwd: string, signal: AbortSignal, options: ListCodeFilesOptions = {}): Promise<CodeFileInventory> {
  const failure = (error: NonNullable<CodeFileInventory['error']>): CodeFileInventory =>
    ({ paths: [], truncated: false, reasons: [], error })
  if (signal.aborted) return failure('cancelled')
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || cwd.includes('\0')) return failure('io_error')

  const paths: string[] = []
  const reasons = new Set<CodeFileInventory['reasons'][number]>()
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => {
    reasons.add('time_limit')
    abort()
  }, CODE_DISCOVERY_OPERATIONS.code_list_files.daemonTimeoutMs)
  const result = (): CodeFileInventory => signal.aborted
    ? failure('cancelled')
    : { paths, truncated: reasons.size > 0, reasons: [...reasons] }

  let jobRoot: CodeDiscoveryRoot | undefined
  try {
    const root = options.root ?? await waitForDiscoveryIO(controller.signal, () => resolveCodeRoot(cwd, controller.signal))
    jobRoot = root
    controller.signal.throwIfAborted()
    const env = discoveryEnvironment(options.executablePath ?? process.env.PATH ?? '')
    // Reserve the bounded terminal fields as well as JSON-escaped path bytes.
    const terminalBytes = Buffer.byteLength(JSON.stringify({
      type: 'code_list_files_result', requestId: '00000000-0000-0000-0000-000000000000',
      paths: [], truncated: false, reasons: ['files_skipped', 'time_limit', 'path_limit', 'byte_limit'],
    }))
    let serializedBytes = terminalBytes
    const seen = new Set<string>()
    let batch: string[] = []
    const skipped = () => { reasons.add('files_skipped') }
    const byteLimit = () => { reasons.add('byte_limit') }

    async function flush(): Promise<boolean> {
      const candidates = batch
      batch = []
      if (controller.signal.aborted) return false
      if (!candidates.length) return true
      const checks = await waitForDiscoveryIO(controller.signal, () =>
        Promise.all(candidates.map(relative => checkCandidate(root, relative, controller.signal))))
      if (controller.signal.aborted) return false
      for (const [index, check] of checks.entries()) {
        if (check === 'skipped') skipped()
        if (check !== 'include') continue
        const relative = candidates[index]!
        if (seen.has(relative)) continue
        if (paths.length === CODE_DISCOVERY_MAX_PATHS) {
          reasons.add('path_limit')
          return false
        }
        const nextBytes = Buffer.byteLength(JSON.stringify(relative)) + (paths.length ? 1 : 0)
        if (serializedBytes + nextBytes > CODE_DISCOVERY_MAX_FRAME_BYTES) {
          byteLimit()
          return false
        }
        serializedBytes += nextBytes
        seen.add(relative)
        paths.push(relative)
      }
      return true
    }

    const run = async (engine: 'git' | 'rg', args: string[]) => {
      const output = await enumerate(engine, args, cwd, root, env, controller.signal, bytes => {
        if (!bytes.length) { skipped(); return true }
        let relative: string
        try { relative = decoder.decode(bytes) } catch { skipped(); return true }
        if (engine === 'rg') {
          if (WINDOWS) relative = relative.replaceAll('\\', '/')
          if (relative.startsWith('./')) relative = relative.slice(2)
        }
        if (seen.has(relative)) return true
        batch.push(relative)
        return batch.length >= VALIDATION_BATCH_SIZE ? flush() : true
      }, flush, byteLimit, skipped)
      return output
    }

    let output = await run('git', [
      '-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${NULL_DEVICE}`,
      'ls-files', '--cached', '--others', '--exclude-standard', '-z',
    ])
    let usedRg = false
    if (!controller.signal.aborted && (output.missing ||
      (output.code !== 0 && /not a git repository|must be run in a work tree/i.test(output.stderr)))) {
      usedRg = true
      paths.length = 0
      serializedBytes = terminalBytes
      seen.clear()
      reasons.clear()
      output = await run('rg', [
        '--files', '--null', '--hidden', '--no-config', '--no-require-git', '--no-follow',
        '--no-ignore-dot', '--no-ignore-parent', '--no-ignore-global', '--no-ignore-exclude',
        '--glob', '!.git', '.',
      ])
    }
    if (!controller.signal.aborted && !reasons.has('byte_limit') && !reasons.has('path_limit')) {
      if (output.missing) return failure('engine_unavailable')
      if (output.streamError || (output.code !== 0 && !(usedRg && output.code === 1 && !output.stderr && !paths.length))) {
        return failure('io_error')
      }
    }
  } catch (error) {
    if (!controller.signal.aborted) return failure(error instanceof DiscoveryIOBusyError ? 'busy' : 'io_error')
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }

  try {
    if (jobRoot) await verifyCodeRootAtCompletion(cwd, jobRoot, signal)
    return result()
  } catch (error) {
    if (signal.aborted) return failure('cancelled')
    return failure(error instanceof DiscoveryIOBusyError ? 'busy' : 'io_error')
  }
}
