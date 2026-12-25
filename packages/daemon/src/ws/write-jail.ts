import * as fs from 'node:fs'
import * as path from 'node:path'

export function containsWritePath(root: string, target: string, separator = path.sep): boolean {
  if (separator === path.win32.sep) {
    // NTFS is case-insensitive. A root that already ends in a separator (a drive root `C:\`
    // or a UNC share root `\\server\share\`) must not get a second one appended.
    const r = root.toLowerCase(), t = target.toLowerCase()
    const prefix = r.endsWith(separator) ? r : r + separator
    return t === r || t === prefix || t.startsWith(prefix)
  }
  return target.startsWith(root + separator) || target === root
}

const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

/**
 * Windows treats these path components specially even under an allowed directory:
 * device names (`CON`, `NUL.txt`), `:` (an NTFS alternate data stream) and a trailing
 * dot or space (silently stripped, so the written name differs from the checked one).
 */
export function hasWindowsUnsafeComponent(relativePath: string, separator = path.win32.sep): boolean {
  return relativePath.split(separator).filter(Boolean).some(component =>
    component.includes(':') || /[. ]$/.test(component) || WINDOWS_RESERVED_NAME.test(component))
}

// Shared by file_write and image_drop: realpath-jail a client-supplied relative
// path under the panel's resolved cwd (symlink-safe containment check).
export function resolveWriteTarget(cwd: string, relPath: string): { target: string; root: string } | { error: string } {
  if (!cwd || !path.isAbsolute(cwd)) {
    return { error: 'invalid_cwd' }
  }
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    return { error: 'cwd is not an existing directory' }
  }
  const root = fs.realpathSync(cwd)
  const target = path.resolve(root, relPath)
  const contained = (t: string): boolean => containsWritePath(root, t)
  if (!contained(target)) return { error: 'path_denied' }
  if (process.platform === 'win32' && hasWindowsUnsafeComponent(path.relative(root, target))) return { error: 'path_denied' }
  // Check every existing component, including dangling symlinks (existsSync
  // follows links and reports those as absent). Stop at the first missing path.
  let current = root
  for (const component of path.relative(root, target).split(path.sep).filter(Boolean)) {
    current = path.join(current, component)
    try {
      fs.lstatSync(current)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') break
      throw err
    }
    try {
      if (!contained(fs.realpathSync(current))) return { error: 'path_denied' }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { error: 'path_denied' }
      throw err
    }
  }
  return { target, root }
}

