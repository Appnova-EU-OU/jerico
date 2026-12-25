import path from 'node:path'
import { getAgyHooksDir } from '../profile.js'
import { writeHelperIfDifferent } from './helper-file.js'
import { ensureRulesHookScript, processStopCommand, processStopScriptPath, RULES_HOOK_SCRIPT, rulesHookCommand } from './rules-script.js'

/** Derive only after module initialization: legacy hook modules import each other. */
function processStopScript(): string {
  return RULES_HOOK_SCRIPT
  .replace('--max-time 4', '--max-time 2')
  .replace(/^response=.+\ntrap .+\n/m, '')
  .replace('--output "$response"', '--output /dev/null')
  .replace('&& cat "$response"', '&& :')
  .replace(/\nexit 0\n$/, '\n[ -z "${JERICO_HOOK_STDOUT:-}" ] || printf \'%s\\n\' "$JERICO_HOOK_STDOUT"\nexit 0\n')
}

export function ensureProcessHookScripts(): boolean {
  ensureRulesHookScript()
  return writeHelperIfDifferent(processStopScriptPath(), processStopScript())
}

export function prepareAgyHooks(): boolean {
  const content = JSON.stringify({ jerico: {
    Stop: [{ type: 'command', command: `JERICO_HOOK_STDOUT='{"decision":""}' ${processStopCommand()}`, timeout: 3 }],
    SessionStart: [{ type: 'command', command: rulesHookCommand('SessionStart'), timeout: 5 }],
    PreInvocation: [{ type: 'command', command: rulesHookCommand('PreInvocation'), timeout: 5 }],
  } }, null, 2) + '\n'
  return writeHelperIfDifferent(path.join(getAgyHooksDir(), '.agents', 'hooks.json'), content, 0o600)
}
