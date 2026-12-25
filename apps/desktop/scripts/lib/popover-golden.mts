/**
 * Golden proof that the popover presentation is unchanged for every fact combination that existed
 * before the Windows `configerror` / `transientgiveup` phases were added (PR #773 follow-up item 4).
 *
 * The fixture was generated from the UNMODIFIED popover-model.ts. Every combination below omits the
 * new optional `supervisorStop` fact, so macOS (which never sets it) must keep presenting
 * byte-identically; the digests cover darwin, linux and win32 because present() branches on platform.
 */
import { createHash } from 'node:crypto'
import { present, type PopoverFacts } from '../../src/main/utils/popover-model.ts'

export const GOLDEN_PLATFORMS = ['darwin', 'linux', 'win32'] as const

const FILLED = {
  reconnectAttempts: 3,
  uptimeSeconds: 4 * 86400 + 6 * 3600 + 14 * 60,
  lastRttMs: 12,
  lastPongAgoMs: 5000,
  rttHistory: [10, 12, 11, 40, 12],
  stoppedAgoMs: 90_000,
}
const EMPTY = { reconnectAttempts: 0, uptimeSeconds: null, lastRttMs: null, lastPongAgoMs: null, rttHistory: null, stoppedAgoMs: null }

/** Deterministic enumeration; the order is part of the fixture. */
export function goldenFacts(): PopoverFacts[] {
  const out: PopoverFacts[] = []
  for (const filled of [false, true])
    for (const state of ['green', 'yellow', 'red'] as const)
      for (const transition of [null, 'starting', 'stopping'] as const)
        for (const authFailed of [false, true])
          for (const supervisorCrashLoop of [false, true])
            for (const endpointRejected of [false, true])
              for (const foreign of [false, true])
                for (const activePanels of [0, 2])
                  for (const webAvailable of [true, false])
                    out.push({
                      state,
                      transition,
                      authFailed,
                      supervisorCrashLoop,
                      endpointRejectedReason: endpointRejected ? 'endpoint refused' : null,
                      endpointRepairCommand: endpointRejected && filled ? 'bridge-agent auth --daemon-server wss://h/ws/daemon' : null,
                      foreignRegistrationReason: foreign ? 'foreign registration' : null,
                      activePanels,
                      healthPort: 3101,
                      webAvailable,
                      ...(filled ? FILLED : EMPTY),
                    })
  return out
}

function withPlatform<T>(platform: string, run: () => T): T {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...real, value: platform })
  try { return run() } finally { Object.defineProperty(process, 'platform', real) }
}

export function goldenDigests(): Record<string, string[]> {
  const facts = goldenFacts()
  const out: Record<string, string[]> = {}
  for (const platform of GOLDEN_PLATFORMS) {
    out[platform] = withPlatform(platform, () =>
      facts.map((f) => createHash('sha256').update(JSON.stringify(present(f))).digest('hex').slice(0, 16)))
  }
  return out
}
