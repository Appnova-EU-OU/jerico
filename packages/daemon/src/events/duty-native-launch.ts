import { randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, mkdtempSync, openSync, closeSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import path from 'node:path'
import type { BridgeConfig } from '../config.js'
import { PtyManager, type PtyGenerationReservation } from '../pty/manager.js'
import { UUID_RE } from '../pty/sessions/session-utils.js'
import type { SpawnAttemptId } from '../shared/types.js'
import { DutyChannelLeases, type NativeBinding } from './duty-channel.js'

type LaunchContext = Readonly<{ agentKey: string; role?: string; workspaceId?: string; projectId?: string; agentId: string; daemonId: string; spawnAttemptId: SpawnAttemptId; sessionId?: string; panelCredential?: string }>
type JsonObject = Record<string, unknown>
export type PreparedNativeLaunch = Readonly<{ reservation: PtyGenerationReservation; binding: NativeBinding; args: readonly string[]; configPath: string; verifyExecution(finalArgs: readonly string[], effectiveEnv: Record<string, string>): boolean; commit(): boolean; abort(): boolean; retire(): boolean }>
const safe = (x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(x)
const object = (x: unknown): x is JsonObject => !!x && typeof x === 'object' && !Array.isArray(x)
/** Parse trusted server-origin metadata; this is not MAC verification or an authentication grant. */
function ownerFromLaunchCredential(token: string, launch: LaunchContext): string | null {
  if (token.length > 4096) return null
  const match = /^jpc1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(token)
  if (!match) return null
  try {
    const payload = Buffer.from(match[1]!, 'base64url'); const mac = Buffer.from(match[2]!, 'base64url')
    if (payload.toString('base64url') !== match[1] || mac.length !== 32 || mac.toString('base64url') !== match[2]) return null
    const claims: unknown = JSON.parse(payload.toString('utf8'))
    if (!Array.isArray(claims) || claims.length !== 4 || !claims.every(safe)) return null
    const [owner, daemon, agent, attempt] = claims
    return daemon === launch.daemonId && agent === launch.agentId && attempt === launch.spawnAttemptId ? owner as string : null
  } catch { return null }
}
/** Conservative refusal of raw protocol tracing or non-interactive/SDK mode. */
function safeInvocation(args: readonly string[], envs: Array<NodeJS.ProcessEnv | Record<string, string> | undefined>): boolean {
  for (const arg of args) {
    if (/^(?:-p|--print(?:$|=)|--input-format(?:$|=)|--output-format(?:$|=)|--sdk-url(?:$|=)|--debug(?:$|=|-)|-d|--verbose(?:$|=)|--dangerously-load-development-channels(?:$|=)|--mcp-config(?:$|=)|--strict-mcp-config$)/i.test(arg)) return false
  }
  for (const env of envs) for (const [key, value] of Object.entries(env ?? {})) {
    if (value && /^(?:JERICO_DUTY_|DEBUG(?:_|$)|NODE_DEBUG(?:_|$)|MCP_DEBUG(?:_|$)|CLAUDE_CODE_DEBUG(?:_|$)|CLAUDE_CODE_LOG_TO_STDERR$|CLAUDE_CODE_ENABLE_TELEMETRY$|ANTHROPIC_LOG$|NODE_OPTIONS$)/i.test(key)) return false
  }
  return true
}
/** Creates only local launch material; production WS invocation is a later integration. */
export async function prepareDutyNativeLaunch(input: {
  config: BridgeConfig; launch: LaunchContext; manager: PtyManager; leases: DutyChannelLeases;
  args: readonly string[]; mcpConfig: JsonObject; adapterPath: string;
  projectEnv?: Record<string, string>; agentEnv?: Record<string, string>;
  onReserved?: (binding: NativeBinding, reservation: PtyGenerationReservation) => void;
  onRelease?: (binding: NativeBinding, reservation: PtyGenerationReservation) => void;
}): Promise<PreparedNativeLaunch | null> {
  const { config, launch, manager, leases } = input
  const argsSnapshot = Object.freeze([...input.args]); const adapterPath = input.adapterPath
  if (config.dutyNativeChannel !== 'development' || launch.agentKey !== 'claude' || launch.role !== 'orchestrator' || !safe(launch.workspaceId) || !safe(launch.projectId) || !safe(launch.sessionId) || !UUID_RE.test(launch.sessionId) || !safe(launch.agentId) || !safe(launch.daemonId) || !launch.panelCredential || !safeInvocation(argsSnapshot, [process.env, input.projectEnv, input.agentEnv])) return null
  const owner = ownerFromLaunchCredential(launch.panelCredential, launch)
  if (!owner || !object(input.mcpConfig) || !object(input.mcpConfig['mcpServers']) || !object(input.mcpConfig['mcpServers']['bridge'])) return null
  let mcpSnapshot: JsonObject
  try { const raw = JSON.stringify(input.mcpConfig); if (Buffer.byteLength(raw) > 65536) return null; mcpSnapshot = JSON.parse(raw) as JsonObject; if (!object(mcpSnapshot) || !object(mcpSnapshot['mcpServers']) || !object(mcpSnapshot['mcpServers']['bridge'])) return null; const stat = lstatSync(adapterPath); if (!path.isAbsolute(adapterPath) || path.basename(adapterPath) !== 'duty-channel.cjs' || !stat.isFile() || stat.isSymbolicLink()) return null } catch { return null }
  const reservation = manager.reserveGeneration(launch.agentId, launch.spawnAttemptId)
  if (!reservation) return null
  const binding: NativeBinding = Object.freeze({ ownerId: owner, workspaceId: launch.workspaceId, projectId: launch.projectId, agentId: launch.agentId, panelInstanceId: reservation.instanceId, spawnAttemptId: launch.spawnAttemptId, sessionId: launch.sessionId, adapterGeneration: randomUUID() })
  let directory: string | undefined; let configPath: string | undefined; let committed = false; let retired = false
  const removeConfig = () => { if (configPath) { try { unlinkSync(configPath) } catch {} }; if (directory) { try { rmdirSync(directory) } catch {} } }
  const cleanup = (): boolean => {
    if (retired || manager.isGenerationExecuting(reservation) || manager.isGenerationLive(reservation)) return false
    manager.releaseGeneration(reservation)
    leases.retire(binding)
    removeConfig(); retired = true; input.onRelease?.(binding, reservation); return true
  }
  try {
    input.onReserved?.(binding, reservation)
    const lease = await leases.create(binding)
    if (!manager.isGenerationPending(reservation) || !safeInvocation(argsSnapshot, [process.env, input.projectEnv, input.agentEnv])) { cleanup(); return null }
    directory = mkdtempSync('/tmp/jc-'); chmodSync(directory, 0o700)
    const dirStat = lstatSync(directory)
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || (typeof process.getuid === 'function' && dirStat.uid !== process.getuid())) throw new Error('unsafe_config_directory')
    configPath = path.join(directory, 'mcp.json')
    const servers = { ...mcpSnapshot['mcpServers'] as JsonObject }
    delete servers['jerico_duty']
    servers['jerico_duty'] = { alwaysLoad: true, command: process.execPath, args: [adapterPath], env: { JERICO_DUTY_SOCKET: lease.socketPath, JERICO_DUTY_CREDENTIAL: lease.credential, JERICO_DUTY_AGENT_ID: binding.agentId, JERICO_DUTY_INSTANCE_ID: String(binding.panelInstanceId), JERICO_DUTY_SPAWN_ATTEMPT_ID: binding.spawnAttemptId } }
    const data = JSON.stringify({ ...mcpSnapshot, mcpServers: servers }) + '\n'
    if (Buffer.byteLength(data) > 65536) throw new Error('config_too_large')
    const fd = openSync(configPath, 'wx', 0o600)
    try { writeFileSync(fd, data, 'utf8') } finally { closeSync(fd) }
    if (!manager.isGenerationPending(reservation) || !safeInvocation(argsSnapshot, [process.env, input.projectEnv, input.agentEnv])) { cleanup(); return null }
    const args = Object.freeze([...argsSnapshot, '--mcp-config', configPath, '--strict-mcp-config', '--dangerously-load-development-channels', 'server:jerico_duty'])
    return Object.freeze({ reservation, binding, args, configPath, verifyExecution: (finalArgs: readonly string[], effectiveEnv: Record<string, string>) => !retired && (manager.isGenerationPending(reservation) || manager.isGenerationExecuting(reservation) || manager.isGenerationLive(reservation)) && finalArgs.length >= args.length && args.every((arg, i) => finalArgs[i] === arg) && safeInvocation([...argsSnapshot, ...finalArgs.slice(args.length)], [effectiveEnv]), commit: () => { if (retired || !manager.isGenerationLive(reservation)) return false; committed = true; return true }, abort: () => { if (committed) return false; return cleanup() }, retire: () => { if (!committed) return false; return cleanup() } })
  } catch { cleanup(); return null }
}
