/**
 * win-paths.ts — Windows path aliasing at the daemon's WS boundary.
 *
 * The web app and the (Linux) server only understand POSIX absolute paths:
 * the folder picker requires `startsWith('/')`, breadcrumbs split on '/', and
 * server validators use Linux `path.isAbsolute`. A Windows daemon therefore
 * speaks an MSYS-style alias on the wire — `C:\Users\me\project` ⇄ `/c/Users/me/project` —
 * and native paths everywhere else (fs, PTY, git).
 *
 * Only the fields listed below are touched: a generic deep-walk would corrupt
 * base64 payloads, URLs, git refs and free text. Both directions are
 * idempotent (the terminal outbox replays already-sent frames), and the
 * mapping is purely lexical. Encoder output round-trips canonically; uppercase
 * drive aliases and trailing slashes normalize on a round trip.
 *
 * Installed only when process.platform === 'win32' (client.ts); elsewhere the
 * daemon never calls into this module.
 */

import { fromWire, toWire } from '@jerico/shared/host-paths'
export { fromWire, toWire } from '@jerico/shared/host-paths'

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

function mapFields(obj: Rec, fields: readonly string[], fn: (v: unknown) => unknown): void {
  for (const f of fields) if (f in obj) obj[f] = fn(obj[f])
}
function mapEach(list: unknown, fields: readonly string[], fn: (v: unknown) => unknown): void {
  if (Array.isArray(list)) for (const item of list) if (isRec(item)) mapFields(item, fields, fn)
}

// ── Inbound (server → daemon) ────────────────────────────────────────────────
// `path` on file/list/diff messages is usually relative; fromWire leaves
// relative and native values alone, so listing it is safe.
const INBOUND_FIELDS: Readonly<Record<string, readonly string[]>> = {
  duty_quota_probe: ['projectPath'],
  night_launch_quota_probe: ['projectPath'],
  spawn: ['cwd', 'daemonLocalPath'],
  project_tree: ['cwd', 'daemonLocalPath'],
  dir_list: ['path'],
  media_preview: ['cwd', 'path'],
  file_read: ['cwd', 'path'],
  code_list_files: ['cwd'],
  code_search_text: ['cwd'],
  code_cancel_request: ['cwd'],
  report_artifact_exists: ['cwd', 'path'],
  file_write: ['cwd', 'path'],
  list_dir: ['cwd', 'path'],
  git_diff: ['cwd', 'path'],
  image_drop: ['cwd'],
  git_status: ['cwd'],
  claude_sessions_list: ['cwd'],
  claude_session_rename: ['cwd'],
  watch_artifact_check: ['cwd'],
  codegraph_query: ['cwd'],
  inspect_result: ['cwd'],
}

/** Rewrites alias paths in a parsed server message to native, in place. */
export function inboundToNative(msg: unknown): void {
  if (!isRec(msg) || typeof msg['type'] !== 'string') return
  const fields = INBOUND_FIELDS[msg['type']]
  if (fields) mapFields(msg, fields, fromWire)
  if (msg['type'] === 'scheduled_cleanup_remove' && isRec(msg['removal'])) {
    mapFields(msg['removal'], ['projectCwd', 'worktreePath'], fromWire)
  }
}

// ── Outbound (daemon → server) ───────────────────────────────────────────────
const OUTBOUND: Readonly<Record<string, (m: Rec) => void>> = {
  daemon_resync: m => mapEach(m['panels'], ['cwd'], toWire),
  project_git_snapshot: m => mapFields(m, ['localPath'], toWire),
  cwd_fallback: m => mapFields(m, ['requestedCwd', 'actualCwd'], toWire),
  mcp_status: m => mapFields(m, ['effectiveCwd'], toWire),
  agent_spawned: m => mapFields(m, ['cwd'], toWire),
  dir_list_result: m => { mapFields(m, ['path'], toWire); mapEach(m['entries'], ['path'], toWire) },
  list_dir_result: m => { mapFields(m, ['path'], toWire); mapEach(m['entries'], ['path'], toWire) },
  file_read_result: m => mapFields(m, ['path'], toWire),
  file_write_result: m => mapFields(m, ['path'], toWire),
  project_tree_result: m => mapFields(m, ['cwd'], toWire),
  claude_sessions_result: m => { mapFields(m, ['cwd'], toWire); mapEach(m['entries'], ['cwd'], toWire) },
  watch_artifact_check_result: m => mapEach(m['changedEntries'], ['path'], toWire),
  prepare_completion_evidence_result: m => mapFields(m, ['path'], toWire),
  media_preview_result: m => mapFields(m, ['path', 'resolvedPath'], toWire),
  codegraph_status: m => mapEach(m['projects'], ['cwd'], toWire),
  codegraph_adoption: m => mapEach(m['rows'], ['cwd'], toWire),
}

const TYPE_RE = /"type"\s*:\s*"([^"]+)"/

/** Rewrites native paths in an outbound JSON frame to aliases. Frames of
 *  other types (PTY output, base64 media, …) are returned untouched without
 *  being parsed; only the first 256 chars are scanned for the type. */
export function outboundToWire(data: string): string {
  const t = TYPE_RE.exec(data.slice(0, 256))?.[1]
  const map = t ? OUTBOUND[t] : undefined
  if (!map) return data
  let msg: unknown
  try { msg = JSON.parse(data) } catch { return data }
  if (!isRec(msg) || msg['type'] !== t) return data
  map(msg)
  return JSON.stringify(msg)
}

/** Wraps a ws-like object's send so every string frame goes through
 *  outboundToWire. Binary frames (simulator JPEGs) pass through. */
export function installOutboundPathAlias(socket: { send: (...args: any[]) => unknown }): void {
  const original = socket.send.bind(socket)
  socket.send = (data: unknown, ...rest: unknown[]) =>
    original(typeof data === 'string' ? outboundToWire(data) : data, ...rest)
}
