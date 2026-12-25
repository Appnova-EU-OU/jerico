// npm installs agent CLIs on Windows as .cmd shims. Since CVE-2024-27980 Node refuses to
// spawn a .cmd/.bat without a shell (EINVAL), and a bare name like `codex` is not resolved
// through PATHEXT without one. Callers that run a fixed argv through execFile/spawn go
// through this so Windows gets a shell and every other platform is left exactly as it was.

export interface ShimSpawn {
  file: string
  args: string[]
  shell: boolean
}

const NATIVE_EXT = /\.(exe|com)$/i
// cmd.exe metacharacters that survive double quoting, plus the quote itself.
const UNSAFE_ARG = /["%^&|<>\r\n]/

/** true when `binary` has to be run through cmd.exe on this platform. */
export function needsWinShell(binary: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'win32') return false
  // CreateProcess runs only .exe/.com directly; .cmd/.bat/.ps1 and bare names need cmd.
  return !NATIVE_EXT.test(binary)
}

function quote(value: string): string {
  return `"${value}"`
}

export function shimSpawn(binary: string, args: readonly string[], platform: NodeJS.Platform = process.platform): ShimSpawn {
  if (!needsWinShell(binary, platform)) return { file: binary, args: [...args], shell: false }
  // cmd would hand a .ps1 to its file association (Notepad) instead of running it.
  if (/\.ps1$/i.test(binary)) throw new Error('powershell scripts cannot be run through a cmd shim')
  if (/["%\r\n]/.test(binary)) throw new Error('unsafe binary path for cmd shim spawn')
  for (const arg of args) {
    if (UNSAFE_ARG.test(arg)) throw new Error('unsafe argument for cmd shim spawn')
  }
  return { file: quote(binary), args: args.map(a => (a === '' || /[\s]/.test(a) ? quote(a) : a)), shell: true }
}
