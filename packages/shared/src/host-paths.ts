/** Pure lexical Windows drive aliases; UNC paths are not mapped. Round trips are canonical for encoder output (uppercase aliases and trailing slashes normalize). */
const ALIAS_RE = /^\/([A-Za-z])(?=\/|$)/
const DRIVE_RE = /^([A-Za-z]):(?:[\\/]|$)/

/** Wire alias → native. `/c/Users/me` → `C:\Users\me`, `/c` → `C:\`.
 *  Anything else (native, `~`, relative, `/`, non-string) is returned as is. */
export function fromWire<T>(value: T): T {
  if (typeof value !== 'string') return value
  const m = ALIAS_RE.exec(value)
  if (!m) return value
  const rest = value.slice(2).replace(/\//g, '\\')
  return `${m[1]!.toUpperCase()}:${rest || '\\'}` as T
}

/** Native → wire alias. `C:\Users\me` → `/c/Users/me`. A relative native path
 *  only has its separators flipped (`src\lib` → `src/lib`); Windows file names
 *  cannot contain `\`, so this never rewrites a name. Aliases pass through. */
export function toWire<T>(value: T): T {
  if (typeof value !== 'string') return value
  const m = DRIVE_RE.exec(value)
  if (m) {
    const rest = value.slice(2).replace(/\\/g, '/').replace(/\/+$/, '')
    return `/${m[1]!.toLowerCase()}${rest}` as T
  }
  if (value.startsWith('\\\\')) return value as T // UNC: no alias form yet
  return (value.includes('\\') ? value.replace(/\\/g, '/') : value) as T
}
