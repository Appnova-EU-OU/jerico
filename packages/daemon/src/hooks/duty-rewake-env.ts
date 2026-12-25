/** Bounded pre-helper contamination policy; never logs keys or values. */
const unsafe=/^(?:BASH_ENV$|ENV$|SHELLOPTS$|BASHOPTS$|PS4$|BASH_XTRACEFD$|BASH_FUNC_|ZDOTDIR$|DYLD_|LD_PRELOAD$|LD_LIBRARY_PATH$|NODE_OPTIONS|NODE_PATH|NODE_DEBUG(?:_|$)|NODE_INSPECT_RESUME_ON_START|NODE_V8_COVERAGE|NODE_EXTRA_CA_CERTS|NODE_COMPILE_CACHE|VSCODE_INSPECTOR_OPTIONS|ELECTRON_RUN_AS_NODE|DEBUG(?:_|$)|CLAUDE_CODE_SHELL$|CLAUDE_CODE_SHELL_PREFIX$|CLAUDE_CODE_DEBUG(?:_|$)|CLAUDE_CODE_LOG_TO_STDERR|CLAUDE_CODE_ENABLE_TELEMETRY|ANTHROPIC_LOG|OTEL_|JERICO_DUTY_)/i
export function unsafeDutyHookKey(key:string):boolean{return unsafe.test(key)}
export function safeDutyHookEnvironment(...envs:Array<NodeJS.ProcessEnv|Record<string,string>|undefined>):boolean {
  return envs.every(env=>Object.entries(env??{}).every(([key,value])=>!value||!unsafeDutyHookKey(key)))
}
