import { readdirSync, type Dirent } from 'node:fs'
import path from 'node:path'

const admitted = new Set<string>()
export function checkProfileAdmission(profile: string | undefined, home: string): string | undefined {
  if (!profile) return profile
  if (!/^[a-zA-Z0-9-]+$/.test(profile)) throw new Error(`[bridge] profile.invalid — BRIDGE_PROFILE "${profile}" contains unsafe characters (allowed: a-z A-Z 0-9 -)`)
  if (process.platform === 'win32') {
    if (profile !== 'dev' && profile.toLowerCase() === 'dev') throw new Error(`[bridge] profile.invalid — BRIDGE_PROFILE "${profile}" differs from reserved profile "dev" only by case. Use exactly "dev" or choose another name.`)
    return profile
  }
  const key = `${home}\0${profile}`
  if (admitted.has(key)) return profile
  const owners = new Set<string>()
  const fold = profile.toLowerCase()
  const scan = (dir: string, patterns: RegExp[]): void => {
    let entries: Dirent[]
    try { entries = readdirSync(dir, { withFileTypes: true }) }
    catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      throw new Error(`[bridge] profile.scan_failed — Could not scan profile artifacts. No files were changed. ${String(err)}`)
    }
    for (const entry of entries) {
      for (const pattern of patterns) {
        const name = pattern.exec(entry.name)?.[1]
        if (name && name.toLowerCase() === fold) owners.add(name)
      }
    }
  }
  const segment = '([a-zA-Z0-9-]+)'
  scan(path.join(home, '.jerico', 'profiles'), [new RegExp(`^${segment}$`)])
  scan(path.join(home, '.bridge'), [
    new RegExp(`^${segment}\\.(?:daemon|codegraph)\\.lock$`),
    new RegExp(`^(?:agent-hook-endpoint|extra-mcp|spawn-manifest)-${segment}\\.json$`),
    new RegExp(`^(?:auth-failed|endpoint-rejected)-${segment}$`),
    new RegExp(`^bridge-agent-wrapper-${segment}\\.sh$`),
  ])
  scan(path.join(home, '.bridge', 'bin'), [new RegExp(`^bridge-mcp-${segment}$`)])
  scan(home, [new RegExp(`^bridge-daemon-${segment}(?:\\.err|\\.lifecycle)?\\.log$`)])
  scan(path.join(home, 'Library', 'LaunchAgents'), [new RegExp(`^com\\.jerico\\.bridge-agent\\.${segment}\\.plist$`)])
  const matches = [...owners].sort()
  if (matches.length > 1) throw new Error(`[bridge] profile.case_ambiguous — Profile "${profile}" has conflicting stored spellings: ${matches.join(', ')}. Stop the affected daemons and resolve the names before retrying. No files were changed.`)
  const owner = matches[0]
  if (fold === 'dev' && profile !== 'dev' && owner !== profile) throw new Error(`[bridge] profile.invalid — BRIDGE_PROFILE "${profile}" differs from reserved profile "dev" only by case. Use exactly "dev" or choose another name.`)
  if (owner && owner !== profile) throw new Error(`[bridge] profile.case_conflict — Profile "${profile}" differs only by letter case from existing profile "${owner}". Use --profile ${owner} or choose a different name. No files were changed.`)
  admitted.add(key)
  return profile
}
