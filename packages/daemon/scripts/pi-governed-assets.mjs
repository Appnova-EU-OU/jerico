import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

/** The processes of a governed Pi panel. A separate Node runs them, outside the daemon bundle. */
export const piGovernedEntries = [
  { name: 'pi-governed-supervisor.cjs', entry: 'pi-governed-supervisor.ts' },
  { name: 'pi-governed-session.cjs', entry: 'pi-governed-session-child.ts' },
  { name: 'pi-governed-files.cjs', entry: 'pi-governed-files-child.ts' },
]

export const piGovernedBuildOptions = /** @type {const} */ ({ bundle: true, platform: 'node', format: 'cjs', target: 'node22' })

/** Hashes that the daemon bundle carries. Call it after all of these files were built. */
export function piGovernedAssetHashes(distDir) {
  return Object.fromEntries([...piGovernedEntries.map(({ name }) => name), 'bridge-mcp.cjs']
    .map(name => [name, createHash('sha256').update(readFileSync(path.join(distDir, name))).digest('hex')]))
}
