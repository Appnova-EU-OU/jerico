/** Codex 0.163.0's blocking modal, plus older explicit trust failures. */
export const CODEX_HOOK_UNTRUSTED = /Hooks\s*need\s*review|hooks\s*won['’]t\s*run|hook[^\n]*(?:untrusted|not trusted|trust required)|session-flags[^\n]*ignored/i
