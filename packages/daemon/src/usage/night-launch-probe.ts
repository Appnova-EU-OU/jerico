// D7 night free-launch quota probe (versioned variant of duty_quota_probe).
// Same evidence, source mapping and wire bounds as the scheduled probe; the
// launch directory is the live bound project root or an existing child, and
// the sample read never binds or invalidates the scheduled duties' clock.
import type { BridgeConfig } from '../config.js'
import { inspectFreeLaunchQuotaScope } from './launch-scope.js'
import { usageForFreeLaunchAdmission } from './refresher.js'

export interface NightLaunchQuotaProbeV1 {
  type: 'night_launch_quota_probe'
  version: 1
  requestId: string
  attemptId: string
  daemonId: string
  projectId: string
  provider: 'claude' | 'codex'
  model: string | null
  projectPath: string
  launchRelativePath: string
}

const KEYS = 'attemptId,daemonId,launchRelativePath,model,projectId,projectPath,provider,requestId,type,version'

export function isNightLaunchQuotaProbe(value: unknown): value is NightLaunchQuotaProbeV1 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const msg = value as Record<string, unknown>
  return msg.type === 'night_launch_quota_probe' && msg.version === 1 &&
    (msg.provider === 'claude' || msg.provider === 'codex') &&
    [msg.requestId, msg.attemptId, msg.daemonId, msg.projectId].every(v => typeof v === 'string' && v.length > 0 && v.length <= 128) &&
    (msg.model === null || typeof msg.model === 'string' && msg.model.length <= 128) &&
    typeof msg.projectPath === 'string' && msg.projectPath.length <= 4096 &&
    typeof msg.launchRelativePath === 'string' && msg.launchRelativePath.length <= 4096 &&
    Object.keys(msg).sort().join(',') === KEYS
}

export async function buildNightLaunchQuotaResult(msg: NightLaunchQuotaProbeV1, config: BridgeConfig, env?: NodeJS.ProcessEnv) {
  const scope = await inspectFreeLaunchQuotaScope({ provider: msg.provider, projectPath: msg.projectPath, launchRelativePath: msg.launchRelativePath, config, env })
  const commitSha = scope?.commitSha ?? null
  const sample = usageForFreeLaunchAdmission(msg.provider, scope?.fingerprint ?? null)
  return {
    type: 'night_launch_quota_result' as const, version: 1 as const, requestId: msg.requestId, attemptId: msg.attemptId,
    provider: msg.provider, model: msg.model, source: msg.provider === 'claude' ? 'anthropic_usage' as const : 'openai_wham' as const,
    revision: sample.revision, ageMs: sample.ageMs, fault: sample.fault, scopeVerified: commitSha !== null, commitSha,
    complete: sample.evidence?.complete ?? false, windows: sample.evidence?.windows ?? [],
  }
}
