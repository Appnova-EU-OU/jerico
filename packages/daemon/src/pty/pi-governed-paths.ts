import { PI_PROFILE_ACCESS, piToolsForProfile, type PiProfile } from '@jerico/shared'

/** Paths for the supervisor and the model process, in `JERICO_PI_SESSION`. Never a secret. */
export interface PiGovernedSelection {
  /** SDK entry of the checked Pi installation. */
  sdkEntry: string
  /** Directory with the provider login of this workspace. */
  enrollment: string
  /** Private home of this launch. Removed at its end. */
  scratch: string
  /** Canonical working directory. */
  cwd: string
  /** Canonical directories that the file child never reads. */
  denied: string[]
  /** Absolute path of git, when it is installed. */
  git?: string
}

/** Reads through the file child and the supervisor. */
export const PI_READ_TOOLS = ['project_read', 'project_list', 'project_search', 'project_git'] as const
/** Pi's own tools, in the model process. */
export const PI_WRITE_TOOLS = ['read', 'bash', 'edit', 'write'] as const

/** Every tool the model sees. The daemon compares the adapter's `ready` frame with it. */
export function piGovernedTools(profile: PiProfile): string[] {
  return [...piToolsForProfile(profile), ...(PI_PROFILE_ACCESS[profile].files === 'write' ? PI_WRITE_TOOLS : PI_READ_TOOLS)]
}
