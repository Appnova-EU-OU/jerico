import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
export const SMOKE_EXECUTOR_SOURCES = [
  'packages/shared/src/live-recipe.ts', 'packages/shared/src/live-host-backend.ts', 'packages/shared/src/duty-smoke-protocol.ts',
  'packages/daemon/src/git/duty-smoke-control.ts', 'packages/daemon/src/git/duty-smoke-plan.ts', 'packages/daemon/src/git/duty-smoke-executor.ts',
  'packages/daemon/src/git/duty-smoke-differential.ts', 'packages/daemon/src/git/duty-smoke-controller.ts', 'packages/daemon/src/git/duty-smoke-run-job.ts',
  'packages/daemon/src/git/duty-smoke-job.ts', 'packages/daemon/src/git/duty-smoke-journal.ts', 'packages/daemon/src/git/duty-pr-control.ts', 'packages/daemon/src/git/duty-pr-publisher.ts',
  'packages/daemon/src/git/duty-smoke-runtime.ts', 'packages/daemon/src/git/duty-smoke-executor-digest.ts', 'packages/daemon/src/ws/client.ts',
  'packages/daemon/scripts/build.mjs', 'packages/daemon/scripts/smoke-executor-digest.mjs',
]
/** Reproducible digest of the shipped executor's source inputs. Missing input
 * disables certification; it must never silently claim a partial executor. */
export function smokeExecutorDigest(root, files = SMOKE_EXECUTOR_SOURCES) {
  const hash = createHash('sha256').update('jerico-smoke-executor-v1\0')
  try { for (const file of files) { const bytes = readFileSync(join(root, file)); hash.update(`${file}\0${bytes.length}\0`); hash.update(bytes) } } catch { return null }
  return hash.digest('hex')
}
