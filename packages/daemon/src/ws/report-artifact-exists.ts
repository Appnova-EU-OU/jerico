import { lstat, realpath, stat } from 'node:fs/promises'
import path from 'node:path'

/** A bounded metadata observation, not an atomic guarantee against a local racing process. */
export async function reportArtifactExists(root: unknown, artifact: unknown, betweenObservations?: () => Promise<void>): Promise<boolean> {
  if (typeof root !== 'string' || typeof artifact !== 'string' || !path.isAbsolute(root) ||
      !root || !artifact || root.length > 4096 || artifact.length > 1024 ||
      /[\x00-\x1f\x7f]/.test(root + artifact) || artifact.split(/[\\/]/).includes('..')) return false
  const contained = (base: string, candidate: string) => {
    const relative = path.relative(base, candidate)
    return !!relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
  }
  try {
    const canonicalRoot = await realpath(root)
    const rootStat = await stat(canonicalRoot)
    if (!rootStat.isDirectory()) return false
    const lexicalRoot = path.resolve(root)
    const target = path.resolve(lexicalRoot, artifact)
    if (!contained(lexicalRoot, target) && !contained(canonicalRoot, target)) return false
    const canonicalTarget = await realpath(target)
    if (!contained(canonicalRoot, canonicalTarget)) return false
    const first = await stat(canonicalTarget)
    if (!first.isFile()) return false
    await betweenObservations?.()
    const [rootAgain, targetAgain, rootStatAgain, second, link] = await Promise.all([
      realpath(root), realpath(target), stat(canonicalRoot), stat(canonicalTarget), lstat(target),
    ])
    void link // Force a final observation of the named entry, including symlinks.
    return rootAgain === canonicalRoot && targetAgain === canonicalTarget && second.isFile() &&
      rootStat.dev === rootStatAgain.dev && rootStat.ino === rootStatAgain.ino &&
      first.dev === second.dev && first.ino === second.ino
  } catch {
    return false
  }
}
