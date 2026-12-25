import {
  CODE_DISCOVERY_MAX_FRAME_BYTES, CODE_DISCOVERY_MAX_JOBS, emptyCodeDiscoveryResult,
  isCodeDiscoveryRequestId, isCodeDiscoveryScopeEqual,
  type CodeDiscoveryRequest, type CodeDiscoveryResult, type CodeDiscoveryStart,
} from '@jerico/shared'
import { listCodeFiles } from '../fs/codeFileList.js'
import { searchCodeText } from '../fs/codeTextSearch.js'

type DiscoverySocket = { readyState: number; bufferedAmount: number; send(data: string): void }
const MAX_BUFFERED_BYTES = 256 * 1024
const jobs = new Map<string, { socket: DiscoverySocket; request: CodeDiscoveryStart; controller: AbortController }>()

function send(socket: DiscoverySocket, request: CodeDiscoveryStart, result: CodeDiscoveryResult): void {
  if (socket.readyState !== 1) return
  const frame = JSON.stringify(result)
  const error = Buffer.byteLength(frame) > CODE_DISCOVERY_MAX_FRAME_BYTES ? 'io_error'
    : socket.bufferedAmount > MAX_BUFFERED_BYTES ? 'busy' : undefined
  socket.send(error ? JSON.stringify(emptyCodeDiscoveryResult(request.type, request.requestId, { error })) : frame)
}

export async function handleCodeDiscoveryJob(request: CodeDiscoveryRequest, socket: DiscoverySocket): Promise<void> {
  if (!isCodeDiscoveryRequestId(request.requestId)) return
  const existing = jobs.get(request.requestId)
  if (request.type === 'code_cancel_request') {
    if (existing?.socket === socket && isCodeDiscoveryScopeEqual(existing.request, request)) existing.controller.abort()
    return
  }
  if (socket.readyState !== 1 || existing) return
  if (jobs.size >= CODE_DISCOVERY_MAX_JOBS) {
    send(socket, request, emptyCodeDiscoveryResult(request.type, request.requestId, { error: 'busy' }))
    return
  }
  const controller = new AbortController()
  jobs.set(request.requestId, { socket, request, controller })
  try {
    const { cwd, requestId } = request
    const result: CodeDiscoveryResult = request.type === 'code_search_text'
      ? { ...await searchCodeText(cwd, request, controller.signal), type: 'code_search_text_result', requestId }
      : { ...await listCodeFiles(cwd, controller.signal), type: 'code_list_files_result', requestId }
    if (!controller.signal.aborted) send(socket, request, result)
  } finally {
    // Both engines wait for their children to close, even on abort.
    jobs.delete(request.requestId)
  }
}

export function abortCodeDiscoveryJobs(socket: DiscoverySocket): void {
  for (const job of jobs.values()) {
    if (job.socket === socket) job.controller.abort()
  }
}
