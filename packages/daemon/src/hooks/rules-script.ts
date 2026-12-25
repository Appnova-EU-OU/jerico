import path from 'node:path'
import { getAgyHooksDir, getProcessHooksDir } from '../profile.js'
import { supportsProcessHooks } from './platform-support.js'
import { writeHelperIfDifferent } from './helper-file.js'
import { computeCodexHookHash } from './codex-hash.js'
import { hookScriptPath } from './script.js'
import { DESCRIPTOR_ENV_VAR, DESCRIPTOR_FIELD_URL, EVENT_TOKEN_ENV_VAR, HEADER_AGENT_ID, HEADER_EVENT_NAME, HEADER_EVENT_TOKEN, HEADER_HOOK_SOURCE, HEADER_INSTANCE_ID, HEADER_PROTOCOL, HEADER_PROTOCOL_VERSION, HOOK_PROTOCOL, HOOK_PROTOCOL_VERSION } from './protocol.js'

export function rulesHookScriptPath(): string {
  return path.join(process.env.JERICO_HOOK_SCRIPT_PATH_OVERRIDE ? path.dirname(hookScriptPath()) : getProcessHooksDir(), 'jerico-rules-hook.sh')
}

/** Ownership survives an install-path move, but accepts only our exact command form. */
export function isJericoRulesCommand(command: unknown, event: 'SessionStart' | 'PreInvocation'): boolean {
  if (typeof command !== 'string') return false
  const prefix = `JERICO_HOOK_EVENT_NAME=${event} JERICO_AGENT_HOOK=1 "`
  // path.join yields a backslash before the file name on Windows (a literal `\` is not a POSIX separator).
  const separator = process.platform === 'win32' ? /[\\/]jerico-rules-hook\.sh"$/ : /\/jerico-rules-hook\.sh"$/
  return command.startsWith(prefix) && separator.test(command)
    && !command.slice(prefix.length, -1).includes('"')
}

export function rulesHookCommand(event: 'SessionStart' | 'PreInvocation'): string {
  return `JERICO_HOOK_EVENT_NAME=${event} JERICO_AGENT_HOOK=1 "${rulesHookScriptPath()}"`
}

/** Separate from Stop: successful response bytes are the provider's context. */
export const RULES_HOOK_SCRIPT = `#!/bin/sh
[ -n "\${BRIDGE_PANEL_ID:-}" ] && [ -n "\${BRIDGE_PANEL_INSTANCE_ID:-}" ] && [ -n "\${${EVENT_TOKEN_ENV_VAR}:-}" ] || exit 0
[ -r "\${${DESCRIPTOR_ENV_VAR}:-}" ] || exit 0
url=$(grep -o '"${DESCRIPTOR_FIELD_URL}": *"[^"]*"' "$${DESCRIPTOR_ENV_VAR}" | head -1 | grep -o '"[^"]*"$' | tr -d '"')
[ -n "$url" ] || exit 0
response=$(mktemp "\${TMPDIR:-/tmp}/jerico-rules.XXXXXX") || exit 0
trap 'rm -f "$response"' EXIT
/usr/bin/curl -fsS --connect-timeout 1 --max-time 4 -X POST "$url" \\
  -H "${HEADER_HOOK_SOURCE}: process" \\
  -H "${HEADER_EVENT_TOKEN}: $${EVENT_TOKEN_ENV_VAR}" \\
  -H "${HEADER_PROTOCOL}: ${HOOK_PROTOCOL}" \\
  -H "${HEADER_PROTOCOL_VERSION}: ${HOOK_PROTOCOL_VERSION}" \\
  -H "${HEADER_AGENT_ID}: $BRIDGE_PANEL_ID" \\
  -H "${HEADER_INSTANCE_ID}: $BRIDGE_PANEL_INSTANCE_ID" \\
  -H "${HEADER_EVENT_NAME}: $JERICO_HOOK_EVENT_NAME" \\
  -H 'Content-Type: application/json' --data-binary @- --output "$response" 2>/dev/null && cat "$response"
exit 0
`

export function ensureRulesHookScript(): void {
  const script = rulesHookScriptPath()
  writeHelperIfDifferent(script, RULES_HOOK_SCRIPT)
}

export function codexRulesHandler(): { type: 'command'; command: string; timeout: number; additionalContextLimit: number } {
  return { type: 'command', command: rulesHookCommand('SessionStart'), timeout: 5, additionalContextLimit: 16_384 }
}

/** Codex 0.163.0 identifies command-line hooks with this stable source key. */
export const CODEX_RULES_FLAGS_KEY = '/<session-flags>/config.toml:session_start:0:0'

export const CODEX_STOP_FLAGS_KEY = '/<session-flags>/config.toml:stop:0:0'

export function processStopScriptPath(): string {
  return path.join(getProcessHooksDir(), 'jerico-hook.sh')
}

export function processStopCommand(): string {
  const quoted = `'${processStopScriptPath().replace(/'/g, `'\\''`)}'`
  return `JERICO_HOOK_EVENT_NAME=Stop ${quoted}`
}

export function codexStopHandler() {
  return { type: 'command' as const, command: processStopCommand(), timeout: 3 }
}

/** Provider argv that selects this panel's process hooks; empty where those hooks do not work. */
export function processHookSpawnArgs(agentKey: string, platform: NodeJS.Platform = process.platform): string[] {
  if (!supportsProcessHooks(agentKey, platform)) return []
  if (agentKey === 'codex') return buildCodexRulesArgs()
  if (agentKey === 'agy') return ['--add-dir', getAgyHooksDir()]
  return []
}

export function buildCodexRulesArgs(): string[] {
  const start = codexRulesHandler()
  const stop = codexStopHandler()
  const encode = (handler: typeof stop | typeof start) => `{${Object.entries(handler).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(',')}}`
  // Whole-table syntax is required: Codex ignores a dotted hooks.state key.
  const trust = [[CODEX_RULES_FLAGS_KEY, computeCodexHookHash('SessionStart', undefined, start)],
    [CODEX_STOP_FLAGS_KEY, computeCodexHookHash('Stop', undefined, stop)]]
    .map(([key, hash]) => `${JSON.stringify(key)}={trusted_hash=${JSON.stringify(hash)}}`).join(',')
  return ['-c', `hooks.SessionStart=[{hooks=[${encode(start)}]}]`,
    '-c', `hooks.Stop=[{hooks=[${encode(stop)}]}]`, '-c', `hooks.state={${trust}}`]
}
