import type { PiManualLaunch } from './pi-manual.js'
import type { PiGovernedControl } from './pi-governed-control.js'
import { expectCodexHook, forgetCodexHookLiveness, noteCodexHookOutput, noteCodexTurnSubmitted } from '../hooks/codex-hook-liveness.js'
import { processHookSpawnArgs } from '../hooks/rules-script.js'
import { RULES_HOOK_PROVIDERS, supportsProcessHooks } from '../hooks/platform-support.js'
import { nativeInputEvidenceEnabled, newNativeInputCounters, addNativeInputCounter, type NativeInputCounters } from './native-input-evidence.js'
import { CleanupRetirements } from './cleanup-retirements.js'
import { FileTimeCaptureQueue, type FileTimeJob } from './filetime-capture.js'
import { ScheduledProcessGroupLedger, type ScheduledProcessGroupReport } from './scheduled-process-groups.js'
import { ScheduledRemovalReservations } from './scheduled-removal.js'
import { getScheduledRemovalJournalPath } from '../profile.js'
import * as pty from 'node-pty'
import { writeFileSync, mkdirSync, readFileSync, renameSync, existsSync } from 'node:fs'
import path from 'node:path'
import WebSocket from 'ws'
import { AGENT_SPECS, CLAUDE_FLAG_SETTINGS, buildClaudeDeliverySettings, isTuiStartupMonitored } from './agents.js'
import { getHealthPort } from '../profile.js'
import { filterEnv } from './env-filter.js'
import { isSpawnAttemptId, type WorkspaceId, type ProjectId, type AgentId, type PanelMeta, type SpawnAttemptId } from '../shared/types.js'
import { getSpawnManifestPath } from '../profile.js'
import { randomBytes } from 'node:crypto'
import { getHookEnvPairs, EVENT_TOKEN_ENV_VAR, HOOK_ROUTE_PATH } from '../hooks/protocol.js'
import { forgetClaudeDeliveryPanel, noteClaudeForeignWrite, getClaudeDeliveryFrozenReason } from '../hooks/claude-delivery.js'
import { applyHookTargetSpawnEnv } from '../hooks/targets.js'
import { logLifecycle } from '../lifecycle-log.js'
import { getHookConfig, getHookInstallRefusal } from '../hooks/state.js'
import { codegraphPort } from '../codegraph/client.js'

/**
 * How long a panel gets to honour SIGTERM before SIGKILL follows on the ordinary
 * (non-force) path. Deliberately LONGER than the force path's 2s: force means the
 * caller wants it gone, graceful means the agent should get a fair chance to flush
 * its session state first. An agent that has not exited after this has stopped
 * responding to SIGTERM, and leaving it alive only leaks its pty — nothing can
 * kill it later because the handle is already gone.
 */
export const GRACEFUL_KILL_GRACE_MS = 5000

/**
 * Close a pty's master fd.
 *
 * node-pty releases the master only from its own `onexit` path. `kill()` bypasses
 * that path on purpose — it signals the process group directly and sets
 * `handle.killed` so our own onExit/onData callbacks are short-circuited — so the
 * fd would otherwise stay open until the daemon process dies. Over a long-lived
 * daemon this is what exhausts the pty/fd budget and turns every later spawn into
 * node-pty's opaque `posix_spawnp failed`.
 *
 * `destroy()` exists on node-pty's UnixTerminal at runtime but is absent from the
 * public `IPty` typing, hence the cast. It is a no-op on an already-torn-down
 * terminal and must never take the daemon down, so every failure is swallowed.
 *
 * Known residual: node-pty 1.1.0's native fork() leaves ONE extra /dev/ptmx fd open
 * that JavaScript never receives a handle to (the master it reports is a different
 * descriptor). That one cannot be closed from here — closing a raw fd number we do
 * not own would be worse than leaking it. Measured 1 leaked fd per pty even for a
 * panel that exits naturally with no teardown at all. Fixing it needs a node-pty
 * upgrade or patch; this function removes the second, avoidable leak.
 */
/**
 * Windows has no process groups, and until ConPTY connects node-pty reports
 * pid 0 — which libuv reads as THIS process, so `process.kill(-pid)` on a fresh
 * panel signalled the daemon itself. There node-pty's own kill()/destroy() is
 * the only correct target: it ends everything attached to the pseudoconsole.
 */

function disposePty(proc: pty.IPty, agentId: string): void {
  try {
    const disposable = proc as pty.IPty & { destroy?: () => void }
    if (typeof disposable.destroy === 'function') disposable.destroy()
  } catch (err) {
    console.warn('[daemon] pty.dispose.failed', { agentId, error: String(err) })
  }
}

export interface SpawnContext {
  serverUrl:   string
  /** The machine-wide daemon token. A panel sees it only when it has no panelCredential. */
  token:       string
  /**
   * The server-issued per-panel credential (panelCredentialV1). When present
   * it replaces the daemon token everywhere the panel can read: its PTY env
   * and every MCP config written for it.
   */
  panelCredential?: string
  workspaceId: WorkspaceId
  projectId?:  ProjectId
  agentId:     AgentId
  spawnAttemptId?: string
  personaId?:  string
  cwd?:        string
  /** Extra env vars from .jerico/settings.json — merged over process.env */
  projectEnv?: Record<string, string>
  /** Per-agent env vars injected after spec.env but before BRIDGE_ identity */
  agentEnv?:   Record<string, string>
  /** Internal coordinator guard, never populated from a server message. */
  nativeSpawnValidator?: (args: readonly string[], env: Record<string, string>) => boolean
  /** Internal selected launch only; never accepted from a server frame. */
  dutyHookLaunch?: { reservation: PtyGenerationReservation; sessionId: string; runtimePath: string; helperPath: string; cwd: string; verifyExecution(args: readonly string[], env: Record<string, string>): boolean; abort(): void }
}

/** Single entry in the spawn manifest (persisted to ~/.bridge/). */
export interface ManifestEntry {
  agentId: string
  agentKey: string
  pid: number
  pgid: number
  startedAt: number
  daemonPid: number
  /**
   * win32 only: the exact process creation FILETIME (decimal string), captured asynchronously after the
   * pid is known. The orphan reaper kills only an entry that carries it; others fail closed.
   */
  createdAtFileTime?: string
}

interface PtyHandle {
  agentId:  string
  spawnAttemptId: SpawnAttemptId
  agentKey: string
  processHooks?: boolean
  process:  pty.IPty
  pid:      number
  killed:   boolean
  instanceId: number
  cwd?:     string
  usagePct?: number
  startupGate?: import('@jerico/shared').PanelStartupGateState
  /** Exact environment passed to node-pty. Kept private to the daemon and
   * exposed only as a defensive clone for same-env provider preflights. */
  spawnEnv: Record<string, string>
  reservation?: PtyGenerationReservation
  /** Set once, from the launch. The role never decides the mode of a running process. */
  pi?: { mode: 'manual' } | { mode: 'governed'; control: PiGovernedControl }
  inputEvidence?: NativeInputCounters
  /** Exact single new-session argument observed in the actual spawn argv. */
  controlledSessionId?: string
  dutyInput: DutyInputState
  reissueTimer?: ReturnType<typeof setTimeout> | null
  onExit:   (exitCode: number | null, signal: string | null) => void
}

/** Runtime object identity is the authority; fields alone cannot forge ownership. */
export type DutyInputPurpose = Readonly<{ agentId: string; panelInstanceId: number; spawnAttemptId: string; workspaceId: string; projectId: string; consumerEpoch: string; socket: object; offerId: string; fingerprint: string }>
type DutyInputState = { version: number; valid: boolean; frozen: boolean; purpose: DutyInputPurpose | null; payloadWritten: boolean; evidence: DutyInputEvidence[] }
type DutyInputEvidence = { agentId: string; panelInstanceId: number; spawnAttemptId: string; workspaceId: string; projectId: string; consumerEpoch: string; offerId: string; fingerprint: string; purpose: 'payload' | 'submit'; mutationVersion: number; bytes: number; outcome: 'success' | 'unknown' }

/** Opaque by runtime object identity: only the allocating manager can consume it. */
export type PtyGenerationReservation = Readonly<{ agentId: string; spawnAttemptId: SpawnAttemptId; instanceId: number }>
type PendingGeneration = { reservation: PtyGenerationReservation; prior: PtyHandle | undefined }

function tracksCleanupRetirement(agentId: string): boolean {
  return agentId.startsWith('sched-') || agentId.startsWith('pipeline-')
}

export class PtyManager {
  scheduledRemovals = new ScheduledRemovalReservations(getScheduledRemovalJournalPath)
  private pendingScheduledRosterSpawns = new Map<string, number>()
  trackPendingCleanupSpawn(agentId: string): void {
    this.pendingScheduledRosterSpawns.set(agentId, (this.pendingScheduledRosterSpawns.get(agentId) ?? 0) + 1)
  }
  finishPendingCleanupSpawn(agentId: string): void {
    const count = (this.pendingScheduledRosterSpawns.get(agentId) ?? 1) - 1
    if (count) this.pendingScheduledRosterSpawns.set(agentId, count)
    else this.pendingScheduledRosterSpawns.delete(agentId)
  }
  private handles = new Map<string, PtyHandle>()
  private readonly inputEvidenceEnabled = nativeInputEvidenceEnabled()

  /** A version is never, by itself, proof that a composer is empty. */
  getDutyInputState(agentId: string): Readonly<{ panelInstanceId: number; spawnAttemptId: string; mutationVersion: number; valid: boolean; frozen: boolean }> | undefined {
    const h = this.handles.get(agentId)
    if (!h || h.killed) return undefined
    return { panelInstanceId: h.instanceId, spawnAttemptId: h.spawnAttemptId, mutationVersion: h.dutyInput.version, valid: h.dutyInput.valid, frozen: h.dutyInput.frozen }
  }

  /** Called only after the caller has independently recognized a current frame. */
  confirmDutyInputObservation(agentId: string, instanceId: number, spawnAttemptId: string, version: number): boolean {
    const h = this.handles.get(agentId)
    if (!h || h.killed || h.instanceId !== instanceId || h.spawnAttemptId !== spawnAttemptId || h.dutyInput.version !== version || h.dutyInput.frozen) return false
    h.dutyInput.valid = true
    return true
  }

  beginDutyInput(context: DutyInputPurpose, version: number): DutyInputPurpose | null {
    const h = this.handles.get(context.agentId); const s = h?.dutyInput
    if (!h || h.killed || !s || !Number.isSafeInteger(h.instanceId) || h.instanceId !== context.panelInstanceId || h.spawnAttemptId !== context.spawnAttemptId || s.version !== version || !s.valid || s.frozen || s.purpose || ![context.workspaceId, context.projectId, context.consumerEpoch, context.offerId].every(v => /^[a-zA-Z0-9_-]{1,128}$/.test(v)) || !context.socket || typeof context.socket !== 'object' || !/^[a-f0-9]{64}$/.test(context.fingerprint)) return null
    const purpose = Object.freeze({ agentId: context.agentId, panelInstanceId: context.panelInstanceId, spawnAttemptId: context.spawnAttemptId, workspaceId: context.workspaceId, projectId: context.projectId, consumerEpoch: context.consumerEpoch, socket: context.socket, offerId: context.offerId, fingerprint: context.fingerprint }); s.purpose = purpose; s.payloadWritten = false
    return purpose
  }

  cancelDutyInput(purpose: DutyInputPurpose): boolean {
    const h = this.handles.get(purpose.agentId); const s = h?.dutyInput
    if (!h || h.killed || !s || s.purpose !== purpose) return false
    if (s.payloadWritten) s.frozen = true
    s.purpose = null; s.valid = false
    return true
  }

  private invalidateDutyInput(h: PtyHandle): void {
    const s = h.dutyInput
    if (s.purpose && s.payloadWritten) s.frozen = true
    s.purpose = null; s.valid = false
    if (Number.isSafeInteger(s.version + 1)) s.version++
    else s.frozen = true
  }

  getDutyInputEvidence(): readonly DutyInputEvidence[] | undefined {
    if (!this.inputEvidenceEnabled || !nativeInputEvidenceEnabled()) return undefined
    return [...this.handles.values()].filter(h => !h.killed).flatMap(h => h.dutyInput.evidence.map(e => ({ ...e })))
  }

  /** Separate internal entrypoint: never inferred from source or deliveryOwned. */
  writeDutyInput(purpose: DutyInputPurpose, kind: 'payload' | 'submit', data: string): boolean {
    const h = this.handles.get(purpose.agentId); const s = h?.dutyInput
    if (!h || h.killed || !s || s.purpose !== purpose || s.frozen || (kind === 'payload' ? s.payloadWritten : !s.payloadWritten || data !== '\r')) return false
    const bytes = Buffer.byteLength(data, 'utf8')
    if (!bytes || (kind === 'payload' && bytes > 512)) return false
    const record = (outcome: DutyInputEvidence['outcome']) => {
      if (this.inputEvidenceEnabled && nativeInputEvidenceEnabled()) {
        if (s.evidence.length >= 64) s.evidence.shift()
        const { agentId, panelInstanceId, spawnAttemptId, workspaceId, projectId, consumerEpoch, offerId, fingerprint } = purpose
        s.evidence.push({ agentId, panelInstanceId, spawnAttemptId, workspaceId, projectId, consumerEpoch, offerId, fingerprint, purpose: kind, mutationVersion: s.version, bytes, outcome })
      }
    }
    try {
      // Mark the extent uncertain before entering the physical seam, including
      // reentrant callbacks from a PTY implementation.
      if (kind === 'payload') s.payloadWritten = true
      // write() handles existing native counters and the real physical seam.
      const written = this.writeInternal(purpose.agentId, Buffer.from(data).toString('base64'), 'orchestrator', { raw: true, dutyPurpose: purpose })
      if (!written) { if (kind === 'payload' && s.purpose === purpose) s.payloadWritten = false; return false }
      record('success')
      if (kind === 'payload') { s.valid = false }
      else { s.purpose = null; s.payloadWritten = false }
      return true
    } catch (error) {
      record('unknown'); s.frozen = true; s.purpose = null; s.valid = false
      throw error
    }
  }

  getNativeInputEvidence(): { version: 1; panels: Array<NativeInputCounters & { agentId: string; panelInstanceId: number; spawnAttemptId: string; pid?: number }> } | undefined {
    if (!this.inputEvidenceEnabled || !nativeInputEvidenceEnabled()) return undefined
    return { version: 1, panels: [...this.handles.values()].filter(h => !h.killed && h.inputEvidence).map(h => {
      const validPid = Number.isSafeInteger(h.pid) && h.pid > 0
      return { agentId: h.agentId, panelInstanceId: h.instanceId, spawnAttemptId: h.spawnAttemptId, ...h.inputEvidence!, ...(validPid ? { pid: h.pid } : {}), available: h.inputEvidence!.available && Number.isSafeInteger(h.instanceId) && validPid }
    }) }
  }
  private cleanupRetirements = new CleanupRetirements()
  /** Every sched-* PTY group this daemon spawned, for the harness-gated
   * descendant proof. Never evicted: a killed group must still be proven gone. */
  private scheduledGroups = new ScheduledProcessGroupLedger()

  getScheduledProcessGroups(): ScheduledProcessGroupReport {
    return this.scheduledGroups.report(entry => {
      const handle = this.handles.get(entry.agentId)
      return !!handle && !handle.killed && handle.pid === entry.pid
    })
  }

  /** Complete handle/retirement roster, including handles without PanelMeta. */
  getScheduledCleanupRoster(): Array<{ agentId: string }> {
    return [...new Set([...this.handles.keys(), ...this.panelMetaMap.keys(),
      ...this.pendingScheduledRosterSpawns.keys(), ...this.pendingGenerations.keys(), ...this.cleanupRetirements.present()])]
      .map(agentId => ({ agentId }))
  }
  private panelMetaMap = new Map<string, PanelMeta>()
  private nextInstanceId = 1
  private readonly pendingGenerations = new Map<string, PendingGeneration>()
  private readonly executingGenerations = new WeakSet<PtyGenerationReservation>()
  private readonly generationReservationLimit: number
  private readonly isWin: boolean
  /** win32 only: reads each agent's exact creation FILETIME off the spawn path, one PowerShell per burst. */
  private readonly fileTimes: FileTimeCaptureQueue | null
  constructor(options: {
    generationReservationLimit?: number
    platform?: NodeJS.Platform
    /** Tests inject this; production leaves it unset and uses the .NET batch reader on win32. */
    fileTimeProvider?: (pids: number[]) => Promise<Map<number, string>>
    fileTimeDelayMs?: number
  } = {}) {
    this.isWin = (options.platform ?? process.platform) === 'win32'
    // An explicit `platform` without a provider is a test fixture: never spawn PowerShell for it.
    const run = options.fileTimeProvider
      ?? (this.isWin && options.platform === undefined
        ? (pids: number[]) => import('../commands/win-lifecycle.js').then(m => m.winFileTimesAsync(pids))
        : null)
    this.fileTimes = this.isWin && run
      ? new FileTimeCaptureQueue({ run, apply: (job, creation) => this.stampFileTime(job, creation), isLive: job => this.isFileTimeJobLive(job), delayMs: options.fileTimeDelayMs })
      : null
    const limit = options.generationReservationLimit ?? 10_000
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10_000) throw new Error('invalid_generation_reservation_limit')
    this.generationReservationLimit = limit
  }

  /** Allocate, but do not publish or replace a live handle. */
  reserveGeneration(agentId: string, spawnAttemptId: SpawnAttemptId): PtyGenerationReservation | null {
    if (!agentId || !agentId.trim() || agentId.length > 256 || /[\x00-\x1f\x7f]/.test(agentId)
      || !isSpawnAttemptId(spawnAttemptId) || this.isSpawnAttemptCancelled(agentId, spawnAttemptId)
      || this.scheduledRemovals.blocked(agentId) || this.pendingGenerations.has(agentId)
      || this.pendingGenerations.size >= this.generationReservationLimit) return null
    const prior = this.handles.get(agentId)
    if (prior?.spawnAttemptId === spawnAttemptId) return null
    const reservation = Object.freeze({ agentId, spawnAttemptId, instanceId: this.nextInstanceId++ })
    this.pendingGenerations.set(agentId, { reservation, prior })
    return reservation
  }

  isGenerationPending(reservation: PtyGenerationReservation): boolean {
    const pending = reservation && this.pendingGenerations.get(reservation.agentId)
    return !!pending && pending.reservation === reservation && this.handles.get(reservation.agentId) === pending.prior
      && !this.isSpawnAttemptCancelled(reservation.agentId, reservation.spawnAttemptId)
      && !this.scheduledRemovals.blocked(reservation.agentId)
  }

  isGenerationExecuting(reservation: PtyGenerationReservation): boolean { return !!reservation && this.executingGenerations.has(reservation) }

  isGenerationLive(reservation: PtyGenerationReservation): boolean {
    const handle = reservation && this.handles.get(reservation.agentId)
    return !!handle && !handle.killed && handle.instanceId === reservation.instanceId
      && handle.spawnAttemptId === reservation.spawnAttemptId && handle.reservation === reservation
  }

  releaseGeneration(reservation: PtyGenerationReservation): boolean {
    const pending = reservation && this.pendingGenerations.get(reservation.agentId)
    if (!pending || pending.reservation !== reservation) return false
    this.pendingGenerations.delete(reservation.agentId)
    return true
  }

  private lastErrors = new Map<string, string>()
  private livenessTimer: NodeJS.Timeout | null = null
  /** Mutable WS reference — updated on each daemon reconnect.
   *  PTY callbacks read this instead of capturing a stale WS closure. */
  private currentWs: WebSocket | null = null
  /** Recently-killed agentIds — suppresses repetitive pty.write.no_handle warns for them. */
  private tombstone = new Set<string>()
  private cancelledSpawnAttempts = new Map<string, number>()
  private static readonly SPAWN_CANCEL_TTL_MS = 30 * 60_000
  private static readonly MAX_SPAWN_CANCEL_TOMBSTONES = 2048
  /** Count of write() calls rejected because agentId is tombstoned. */
  public tombstoneRejected = 0
  /** sessionId → agentId map for lock-guard (kill stale resume processes). */
  private sessionIdToAgentId = new Map<string, string>()
  /** Pending resize dimensions received before spawn completes (e.g. during async hook assertion). */
  private pendingResizes = new Map<string, { cols: number; rows: number }>()
  /** Per-panel event-stream token: one random secret per PTY generation, bound
   *  to the panel's stream so a sibling cannot read/ACK another panel's events
   *  even though they share the daemon-wide hook token (Fix 2). */
  private panelEventTokens = new Map<string, string>()
  /** Composition-root hook for releasing state owned by an exact PTY generation. */
  public onGenerationRetired?: (agentId: string, instanceId: number, reason: string) => void
  public onPanelMetaChanged?: (agentId: string) => void
  public onNativeGenerationRetired?: (agentId: string, instanceId: number) => void

  setCurrentWs(ws: WebSocket): void { this.currentWs = ws }
  getCurrentWs(): WebSocket | null { return this.currentWs }

  /** Start periodic PTY liveness check (default 60s). Catches dead processes
   *  that exited without firing node-pty onExit (e.g. SIGKILL from outside). */
  startLivenessCheck(intervalMs = 60_000): void {
    if (this.livenessTimer) return
    this.livenessTimer = setInterval(() => {
      for (const [agentId, handle] of this.handles.entries()) {
        if (handle.killed) continue
        // win32: pid is 0 until ConPTY connects, and kill(0, 0) probes the daemon.
        if (this.isWin && !(handle.pid > 0)) continue
        let alive = false
        try {
          alive = process.kill(handle.pid, 0)
        } catch {
          alive = false
        }
        if (!alive) {
          console.warn('[daemon] pty.liveness.dead', { agentId, pid: handle.pid })
          if (!this.retireGeneration(handle, 'liveness')) continue
          handle.onExit(137, 'SIGKILL')
        }
      }
    }, intervalMs)
    console.log('[daemon] pty.liveness.started', { intervalMs })
  }

  stopLivenessCheck(): void {
    if (this.livenessTimer) {
      clearInterval(this.livenessTimer)
      this.livenessTimer = null
      console.log('[daemon] pty.liveness.stopped')
    }
  }

  spawn(
    agentId:  string,
    agentKey: string,
    binary:   string,
    args:     string[],
    cols:     number,
    rows:     number,
    onData:   (data: string) => void,
    onExit:   (exitCode: number | null, signal: string | null) => void,
    ctx?:     SpawnContext,
    spawnAttemptId?: SpawnAttemptId,
    reservation?: PtyGenerationReservation,
    /** Daemon-built provider env for this launch, with or without a SpawnContext. Applied over
     * spec.env and ctx.agentEnv, before registry and identity env. */
    providerEnv?: Record<string, string>,
    piLaunch?: PiManualLaunch & { governed?: PiGovernedControl },
  ): boolean {
    if ((agentKey === 'pi') !== !!piLaunch) return false
    let reservedInstance: number | undefined
    if (reservation !== undefined) {
      const pending = this.pendingGenerations.get(agentId)
      if (!pending || pending.reservation !== reservation || reservation.agentId !== agentId || reservation.spawnAttemptId !== spawnAttemptId) return false
      const valid = this.isGenerationPending(reservation)
      this.pendingGenerations.delete(agentId)
      if (!valid) return false
      reservedInstance = reservation.instanceId
      this.executingGenerations.add(reservation)
    }
    try {
    if (this.scheduledRemovals.blocked(agentId)) return false
    if (!agentId || agentId.trim().length === 0 || agentId.length > 256 || /[\x00-\x1F\x7F]/.test(agentId)) {
      console.error('[daemon] pty.spawn.invalid_agent_id', { agentId, agentKey })
      return false
    }
    if (!isSpawnAttemptId(spawnAttemptId) || this.isSpawnAttemptCancelled(agentId, spawnAttemptId)) {
      console.warn('[daemon] pty.spawn.cancelled_or_legacy', { agentId, hasAttempt: isSpawnAttemptId(spawnAttemptId) })
      return false
    }

    const instanceId = reservedInstance ?? this.nextInstanceId++

    // Same logical panel may be re-spawned after reconnect/remount while the old PTY
    // is still registered locally. This happens when a new spawn is processed before
    // a prior kill message reaches the daemon. Replace the old handle in-process
    // instead of surfacing SPAWN_DUPLICATE back to the server.
    const existing = this.handles.get(agentId)
    if (existing && existing.spawnAttemptId === spawnAttemptId) {
      console.warn('[daemon] pty.spawn.exact_generation_conflict', {
        agentId,
        currentSpawnAttemptId: existing.spawnAttemptId,
        requestedSpawnAttemptId: spawnAttemptId,
      })
      return false
    }
    if (existing && !reservation) {
      // A different generation for the same panel. The daemon has no way to order
      // two spawnAttemptIds on its own — they are UUIDs, and arrival order is the
      // only ordering that exists here; the server is the authority on which
      // generation is current. An incoming attempt that the server already
      // cancelled is refused above, so reaching this point means the server still
      // considers this attempt live. Replace, and tombstone the generation we are
      // retiring so a straggler for it can never come back and clobber the
      // replacement.
      console.warn('[daemon] pty.spawn.replace_existing', {
        agentId,
        oldPid: existing.pid,
        retiredSpawnAttemptId: existing.spawnAttemptId,
        requestedSpawnAttemptId: spawnAttemptId,
        newAgentKey: agentKey,
      })
      const retired = existing.spawnAttemptId
      this.kill(agentId, true)
      this.cancelledSpawnAttempts.set(this.spawnCancelKey(agentId, retired), Date.now() + PtyManager.SPAWN_CANCEL_TTL_MS)
    }

    const pending = this.pendingResizes.get(agentId)
    const effectiveCols = pending !== undefined ? pending.cols : cols
    const effectiveRows = pending !== undefined ? pending.rows : rows
    this.pendingResizes.delete(agentId)

    const clampedCols = Math.max(1, Math.min(500, effectiveCols))
    const clampedRows = Math.max(1, Math.min(500, effectiveRows))

    const cwd = piLaunch?.cwd ?? ctx?.cwd
    let env: Record<string, string>
    let processHooks = false
    let trustedSettingsRewrite: { index: number; actual: string } | undefined
    if (piLaunch) {
      // This launch has a complete environment. Do not merge inherited,
      // project, Bridge identity, hook or MCP variables into it.
      binary = piLaunch.binary
      args = piLaunch.args
      env = piLaunch.env
    } else {
      // ── Env scoping (feature toggle BRIDGE_ENV_WHITELIST) ──
      // Default ON: filter unless explicitly opted out with BRIDGE_ENV_WHITELIST=0.
      const scopingOn = process.env['BRIDGE_ENV_WHITELIST'] !== '0'
      let base: Record<string, string>
      let dropped: string[] = []

      if (scopingOn) {
        const r = filterEnv(process.env, agentKey)
        base = r.env
        dropped = r.dropped
        if (dropped.length) {
          console.debug('[daemon] env.filter', { agentId, droppedCount: dropped.length, dropped })
        }
        if (base.HOME === undefined) {
          console.warn('[daemon] env.filter.no_home', { agentId })
        }
      } else {
        // Shadow mode: compute what WOULD drop, log it, but pass through unfiltered.
        const r = filterEnv(process.env, agentKey)
        if (r.dropped.length) {
          console.debug('[daemon] env.filter.shadow', { agentId, wouldDrop: r.dropped })
        }
        base = { ...(process.env as Record<string, string>) }
      }

      env = {
        ...base,
        TERM:      'xterm-256color',
        COLORTERM: 'truecolor',
      }

      // User/project escape hatch first (adds tooling vars; must NOT win over identity).
      if (ctx?.projectEnv) Object.assign(env, ctx.projectEnv)

      // Merge agent-specific env vars from AgentSpec (e.g. opencode OPENCODE_CONFIG_CONTENT)
      const spec = AGENT_SPECS.find(s => s.key === agentKey)
      if (spec?.env) Object.assign(env, spec.env)

      // Per-agent env from SpawnContext (e.g. Kimi KIMI_CODE_HOME). Applied after spec.env
      // but before BRIDGE_ identity — agent env must not clobber the daemon's identity.
      if (ctx?.agentEnv) Object.assign(env, ctx.agentEnv)
      if (providerEnv) Object.assign(env, providerEnv)

      // Registry-owned provider configuration is applied after all inherited and
      // caller-provided env so it is both authoritative and target-isolated.
      // OpenCode v2 (--standalone): OPENCODE_CONFIG_DIR would replace the user's ~/.config/opencode,
      // and the plugin it points at cannot load there.
      applyHookTargetSpawnEnv(agentKey, env, { inject: !(agentKey === 'opencode' && args.includes('--standalone')) })

      // ── BRIDGE_ identity asserted LAST: nothing can clobber it. ──
      if (ctx) {
        env['BRIDGE_SERVER_URL']   = ctx.serverUrl
        // A panel launched with its own credential never sees the machine-wide
        // token: it can then only ever authenticate as itself.
        if (ctx.panelCredential) {
          env['BRIDGE_PANEL_CREDENTIAL'] = ctx.panelCredential
          delete env['BRIDGE_TOKEN']
        } else {
          env['BRIDGE_TOKEN']        = ctx.token
          delete env['BRIDGE_PANEL_CREDENTIAL']
        }
        env['BRIDGE_WORKSPACE_ID'] = ctx.workspaceId
        // Workspace-scoped panels have no project UUID. Use the same non-empty
        // sentinel all MCP config builders use, because agy's shared stdio
        // config inherits this PTY environment.
        env['BRIDGE_PROJECT_ID']   = ctx.projectId || 'workspace'
        env['BRIDGE_PERSONA_ID']   = ctx.personaId || ''
        // MCP stdio children inherit this per-panel value; the agy shared
        // config cannot carry a port when prod and dev profiles run together.
        env['CODEGRAPH_PORT']      = codegraphPort()
      }
      Object.assign(env, getHookEnvPairs(agentId, instanceId))
      if (spawnAttemptId) env['BRIDGE_SPAWN_ATTEMPT_ID'] = spawnAttemptId
      // Fix 2: per-panel event token — one random secret per PTY generation so a
      // sibling cannot poll/ACK another panel's stream with the shared hook token.
      const eventToken = randomBytes(32).toString('hex')
      this.panelEventTokens.set(`${encodeURIComponent(agentId)}#${instanceId}`, eventToken)
      env[EVENT_TOKEN_ENV_VAR] = eventToken
      delete env['BRIDGE_DUTY_HOOK_SESSION_ID']
      const candidateHook = ctx?.dutyHookLaunch
      let selectedHook: typeof candidateHook
      if (candidateHook && candidateHook.reservation === reservation && agentKey === 'claude') {
        try { if (candidateHook.cwd === (ctx?.cwd??process.cwd()) && candidateHook.verifyExecution(args, env)) selectedHook = candidateHook } catch { /* fail closed */ }
        if (selectedHook) env['BRIDGE_DUTY_HOOK_SESSION_ID'] = selectedHook.sessionId
        else candidateHook.abort()
      }
      // Claude delivery hooks are bound to this exact PTY generation: its
      // instance id and its own event token. Only the daemon's own flag settings
      // are replaced, never a caller-supplied --settings value.
      processHooks = (RULES_HOOK_PROVIDERS as readonly string[]).includes(agentKey) && supportsProcessHooks(agentKey)
      if (agentKey === 'claude') {
        const settingsAt = args.lastIndexOf('--settings')
        if (settingsAt >= 0 && args[settingsAt + 1] === CLAUDE_FLAG_SETTINGS) {
          processHooks = true
          args = [...args]
          args[settingsAt + 1] = buildClaudeDeliverySettings({
            url: `http://127.0.0.1:${getHealthPort()}${HOOK_ROUTE_PATH}`, agentId, instanceId, eventToken,
            ...(selectedHook ? { rewake: { runtimePath: selectedHook.runtimePath, helperPath: selectedHook.helperPath } } : {}),
          })
          trustedSettingsRewrite = { index: settingsAt + 1, actual: args[settingsAt + 1]! }
        }
      }
      args = [...args, ...processHookSpawnArgs(agentKey)]
      // BRIDGE_MCP_URL — deterministic; projectEnv cannot define or override it.
      const bridgeMcpUrl = process.env['BRIDGE_MCP_URL']
      if (bridgeMcpUrl) {
        env['BRIDGE_MCP_URL'] = bridgeMcpUrl
      } else {
        delete env['BRIDGE_MCP_URL']
      }
    }

    const spawnOpts = {
      name: 'xterm-256color',
      cols: clampedCols,
      rows: clampedRows,
      cwd,
      env,
    }

    if (ctx?.nativeSpawnValidator) {
      const checkedArgs = [...args]
      if (trustedSettingsRewrite && checkedArgs[trustedSettingsRewrite.index] === trustedSettingsRewrite.actual) checkedArgs[trustedSettingsRewrite.index] = CLAUDE_FLAG_SETTINGS
      let valid = false
      try { valid = ctx.nativeSpawnValidator(checkedArgs, env) } catch { valid = false }
      if (!valid) { this.panelEventTokens.delete(`${encodeURIComponent(agentId)}#${instanceId}`); this.lastErrors.set(agentId, 'native_spawn_validation_failed'); return false }
    }

    const sessionIndices = args.flatMap((arg,index) => arg === '--session-id' ? [index] : [])
    const requestedSession = sessionIndices.length === 1 && !args.some(arg => arg === '-r' || arg === '--resume' || arg.startsWith('--resume=') || arg.startsWith('--resume-session-at') || arg === '--continue' || arg.startsWith('--continue=') || arg === '-c' || arg.startsWith('--session-id=')) ? args[sessionIndices[0]!+1] : undefined
    const controlledSessionId = agentKey === 'claude' && typeof requestedSession === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(requestedSession) ? requestedSession : undefined
    let proc: pty.IPty
    // Final synchronous compare immediately before handle creation. No await
    // exists between this check, pty.spawn, and publishing the handle.
    if (this.isSpawnAttemptCancelled(agentId, spawnAttemptId)) { this.panelEventTokens.delete(`${encodeURIComponent(agentId)}#${instanceId}`); return false }
    try {
      proc = pty.spawn(binary, args, spawnOpts)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.panelEventTokens.delete(`${encodeURIComponent(agentId)}#${instanceId}`)
      this.lastErrors.set(agentId, msg)
      console.error('[daemon] pty.spawn.failed', { agentId, agentKey, error: msg })
      return false
    }

    // A synchronous spawn/retirement callback can cancel or replace the target
    // even though there is no await. Never publish that stale reserved child.
    const discardReservedChild = (): boolean => {
      this.panelEventTokens.delete(`${encodeURIComponent(agentId)}#${instanceId}`)
      try { proc.kill() } catch { /* already exited */ }
      disposePty(proc, agentId)
      return false
    }
    if (reservation && (this.isSpawnAttemptCancelled(agentId, spawnAttemptId) || this.handles.get(agentId) !== existing)) return discardReservedChild()
    // Reserved replacement: keep the prior process until the fork succeeds.
    if (existing && reservation) {
      const retired = existing.spawnAttemptId
      this.kill(agentId, true)
      this.cancelledSpawnAttempts.set(this.spawnCancelKey(agentId, retired), Date.now() + PtyManager.SPAWN_CANCEL_TTL_MS)
      if (this.isSpawnAttemptCancelled(agentId, spawnAttemptId) || this.handles.has(agentId)) return discardReservedChild()
    }
    // A successful competing legacy spawn invalidates a pending reservation.
    this.pendingGenerations.delete(agentId)

    const handle: PtyHandle = {
      agentId,
      spawnAttemptId,
      agentKey,
      process: proc,
      processHooks,
      pid: proc.pid,
      killed: false,
      instanceId,
      onExit,
      cwd,
      spawnEnv: { ...env },
      ...(piLaunch ? { pi: piLaunch.governed ? { mode: 'governed' as const, control: piLaunch.governed } : { mode: 'manual' as const } } : {}),
      // A governed environment holds the credential and the control secret, and nothing reads it later.
      ...(piLaunch?.governed ? { spawnEnv: {} } : {}),
      ...(controlledSessionId ? { controlledSessionId } : {}),
      dutyInput: { version: 0, valid: false, frozen: false, purpose: null, payloadWritten: false, evidence: [] },
      ...(this.inputEvidenceEnabled ? { inputEvidence: newNativeInputCounters() } : {}),
      ...(reservation ? { reservation } : {}),
    }

    proc.onData(data => {
      const current = this.handles.get(agentId)
      if (!current || current.instanceId !== instanceId || handle.killed) return
      // win32: node-pty fills in the pid once ConPTY connects, before the first data.
      if (this.isWin && !(handle.pid > 0) && proc.pid > 0) this.adoptWinPid(handle, proc.pid)
      if (agentKey === 'codex') noteCodexHookOutput(agentId, instanceId, data, this.currentWs)
      onData(Buffer.from(data).toString('base64'))
    })

    proc.onExit(({ exitCode, signal }) => {
      const current = this.handles.get(agentId)
      if (!current || current.instanceId !== instanceId || handle.killed) return
      if (!this.retireGeneration(handle, 'exit')) return
      console.log('[daemon] pty.exit', { agentId, exitCode, signal })
      onExit(exitCode ?? null, signal ? String(signal) : null)
    })

    this.lastErrors.delete(agentId)
    this.handles.set(agentId, handle)
    if (agentKey === 'codex' && processHooks) expectCodexHook(agentId, instanceId, () => this.currentWs)
    // Recorded in the same synchronous step that publishes the handle, so no
    // scheduled group can exist without appearing in the proof ledger.
    // win32: ConPTY reports pid 0 until it connects; adoptWinPid records it then.
    if (this.isWin && !(proc.pid > 0)) this.scheduledGroups.recordAwaitingPid(agentId, spawnAttemptId)
    else this.scheduledGroups.record(agentId, spawnAttemptId, proc.pid)

    // ── Persist spawn manifest entry (Phase8: PGID-based orphan reaping) ──
    try {
      const manifestPath = getSpawnManifestPath()
      mkdirSync(path.dirname(manifestPath), { recursive: true })
      // node-pty child IS its own session leader: pid == pgid.
      // Node has no process.getpgid API — using pid as the group id is correct.
      const pgid = proc.pid

      // Read existing entries (if any), append new one, write atomically.
      let entries: ManifestEntry[] = []
      if (existsSync(manifestPath)) {
        try {
          const raw = readFileSync(manifestPath, 'utf8')
          if (raw.trim()) entries = JSON.parse(raw)
          if (!Array.isArray(entries)) entries = []
        } catch { entries = [] }
      }
      entries.push({
        agentId, agentKey,
        pid: proc.pid,
        pgid,
        startedAt: Date.now(),
        daemonPid: process.pid,
      })

      const tmp = manifestPath + '.tmp'
      writeFileSync(tmp, JSON.stringify(entries), 'utf-8')
      renameSync(tmp, manifestPath)
    } catch {
      // Best effort — never block spawn on manifest errors
    }
    // win32: the exact identity is read asynchronously, never on the spawn path (pid 0 waits for adoptWinPid).
    if (this.isWin && proc.pid > 0) this.queueFileTime(handle)

    console.log('[daemon] pty.spawn.success', { agentId, agentKey, argCount: args.length, cwd })
    return true
    } finally { if (reservation) this.executingGenerations.delete(reservation) }
  }

  /** win32: record the ConPTY pid node-pty reported only after connecting, in
   *  the handle and in the spawn manifest entry written with pid 0 at spawn. */
  private adoptWinPid(handle: PtyHandle, pid: number): void {
    handle.pid = pid
    this.scheduledGroups.record(handle.agentId, handle.spawnAttemptId, pid)
    try {
      const manifestPath = getSpawnManifestPath()
      const entries = JSON.parse(readFileSync(manifestPath, 'utf8')) as ManifestEntry[]
      if (!Array.isArray(entries)) return
      for (const e of entries) {
        if (e.agentId === handle.agentId && e.daemonPid === process.pid && !(e.pid > 0)) {
          e.pid = pid
          e.pgid = pid
          // ConPTY creates the child only now; the spawn-time stamp predates it, and the
          // orphan reaper compares it with the process creation time.
          e.startedAt = Date.now()
        }
      }
      const tmp = manifestPath + '.tmp'
      writeFileSync(tmp, JSON.stringify(entries), 'utf-8')
      renameSync(tmp, manifestPath)
    } catch { /* best effort, like the spawn-time write */ }
    this.queueFileTime(handle)
  }

  private queueFileTime(handle: PtyHandle): void {
    if (!this.fileTimes || !(handle.pid > 0)) return
    this.fileTimes.enqueue({ agentId: handle.agentId, instanceId: handle.instanceId, pid: handle.pid, enqueuedAt: Date.now() })
  }

  /** Resolves once every queued FILETIME read has been applied or dropped (tests). */
  fileTimeIdle(): Promise<void> {
    return this.fileTimes?.idle() ?? Promise.resolve()
  }

  /**
   * Record the exact creation FILETIME, but only while this very generation still owns the pid: a panel
   * that exited (or was replaced) before the read resolved must not be stamped with a recycled process.
   */
  private isFileTimeJobLive(job: FileTimeJob): boolean {
    const live = this.handles.get(job.agentId)
    return !!live && live.instanceId === job.instanceId && !live.killed && live.pid === job.pid
  }

  private stampFileTime(job: FileTimeJob, creation: string): void {
    if (!this.isFileTimeJobLive(job)) return
    const manifestPath = getSpawnManifestPath()
    const entries = JSON.parse(readFileSync(manifestPath, 'utf8')) as ManifestEntry[]
    if (!Array.isArray(entries)) return
    let changed = false
    for (const e of entries) {
      if (e.agentId === job.agentId && e.daemonPid === process.pid && e.pid === job.pid) { e.createdAtFileTime = creation; changed = true }
    }
    if (!changed) return
    const tmp = manifestPath + '.tmp'
    writeFileSync(tmp, JSON.stringify(entries), 'utf-8')
    renameSync(tmp, manifestPath)
  }

  /** Same effective filtered environment used for the current PTY instance.
   * Values must never be logged or relayed. */
  getPanelSpawnEnvironment(agentId: string): Record<string, string> | undefined {
    const env = this.handles.get(agentId)?.spawnEnv
    return env ? { ...env } : undefined
  }

  /**
   * `deliveryOwned` marks the guarded Claude payload write and its submit CR.
   * Every other byte written to a Claude panel while a guarded dispatch is
   * pending (user keys, send-keys, a released notice) is foreign: it makes
   * suffix recovery unsafe, so that dispatch settles as `collision`.
   */
  write(agentId: string, data: string, source?: string, opts?: { raw?: boolean; deliveryOwned?: boolean }): boolean {
    return this.writeInternal(agentId, data, source, opts && { raw: opts.raw, deliveryOwned: opts.deliveryOwned })
  }

  private writeInternal(agentId: string, data: string, source?: string, opts?: { raw?: boolean; deliveryOwned?: boolean; dutyPurpose?: DutyInputPurpose }): boolean {
    const handle = this.handles.get(agentId)
    if (handle?.agentKey === 'pi' && source !== 'user') return false
    if (!handle) {
      if (this.tombstone.has(agentId)) {
        this.tombstoneRejected++
        return false
      }
      console.warn('[daemon] pty.write.no_handle', { agentId: agentId.slice(-8), source, dataLength: data.length })
      return false
    }
    const owned = !!opts?.dutyPurpose && handle.dutyInput.purpose === opts.dutyPurpose && !handle.dutyInput.frozen
    if (opts?.dutyPurpose && !owned) return false
    if (handle.dutyInput.frozen && source === 'orchestrator') return false
    if (!owned) this.invalidateDutyInput(handle)
    if (handle.dutyInput.frozen && source === 'orchestrator') return false
    const decoded = Buffer.from(data, 'base64').toString()
    // Only apply agent-specific formatInput for orchestrator injections.
    // User keystrokes from xterm already carry the correct terminators —
    // appending \n/\r to every character would submit each keystroke immediately.
    // The `raw` option skips formatInput entirely — used by the TUI idle-gated
    // submit path so the text write carries no trailing \r (the standalone \r
    // after TUI_SUBMIT_DELAY_MS is the sole submit action).
    const spec = AGENT_SPECS.find(s => s.key === handle.agentKey)
    const formatted = (source === 'orchestrator' && spec?.formatInput && !opts?.raw)
      ? spec.formatInput(decoded)
      : decoded
    if (handle.agentKey === 'claude' && !opts?.deliveryOwned) noteClaudeForeignWrite(agentId, handle.instanceId)
    const evidence = handle.inputEvidence
    const bytes = evidence ? Buffer.byteLength(formatted, 'utf8') : 0
    if (evidence) { addNativeInputCounter(evidence, 'attemptedCalls', 1); addNativeInputCounter(evidence, 'attemptedBytes', bytes) }
    try {
      handle.process.write(formatted)
    } catch (error) {
      if (evidence) { addNativeInputCounter(evidence, 'failures', 1); evidence.available = false }
      throw error
    }
    if (evidence) { addNativeInputCounter(evidence, 'successfulCalls', 1); addNativeInputCounter(evidence, 'successfulBytes', bytes) }
    // Codex submits on CR; LF inside pasted multiline text is not a turn.
    if (handle.agentKey === 'codex' && /\r/.test(formatted)) noteCodexTurnSubmitted(agentId, handle.instanceId)
    return true
  }

  kill(agentId: string, force: boolean = false): void {
    this.pendingGenerations.delete(agentId)
    const handle = this.handles.get(agentId)
    if (!handle) return
    handle.killed = true
    if (tracksCleanupRetirement(agentId)) this.cleanupRetirements.record(agentId, handle.pid || handle.process.pid)
    if (!this.retireGeneration(handle, 'kill')) return
    this.pendingResizes.delete(agentId)
    // Tombstone: suppress repetitive pty.write.no_handle warns for recently-killed agents
    this.tombstone.add(agentId)
    const pid = handle.pid
    // SIGKILL escalation applies to BOTH paths. A non-force kill used to send only
    // SIGTERM, so any agent that traps or ignores it survived forever — and because
    // the handle is already out of `this.handles` above, nothing could ever kill it
    // again. That orphan keeps the pty slave open for the life of the daemon.
    // win32: no group signal — disposePty below ends the pseudoconsole and its processes.
    if (!this.isWin) {
      try { process.kill(-pid, 'SIGTERM') } catch { handle.process.kill() }
      // unref: a pending escalation must never be the reason the daemon takes an
      // extra two seconds to shut down.
      setTimeout(() => {
        try { process.kill(-pid, 'SIGKILL') } catch { /* already dead */ }
      }, force ? 2000 : GRACEFUL_KILL_GRACE_MS).unref?.()
    }

    // Release the pty master. node-pty only closes it from its own exit path, which
    // this kill deliberately bypasses (handle.killed short-circuits our callbacks and
    // we signal the process group directly), so without this the fd stays open for
    // the life of the daemon. Measured: 2 leaked /dev/ptmx fds per killed panel
    // without it, 1 with it — see disposePty for the residual one.
    disposePty(handle.process, agentId)

    // Notify server of exit. proc.onExit is guarded by handle.killed (which is now true)
    // so the real process exit skips the callback — we must fire it explicitly.
    handle.onExit(null, 'SIGTERM')
    console.log('[daemon] pty.kill', { agentId, force })
  }

  private spawnCancelKey(agentId: string, spawnAttemptId: SpawnAttemptId): string {
    return `${agentId}\0${spawnAttemptId}`
  }

  private sweepSpawnCancelTombstones(now = Date.now()): void {
    for (const [key, expiresAt] of this.cancelledSpawnAttempts) {
      if (expiresAt <= now) this.cancelledSpawnAttempts.delete(key)
    }
    while (this.cancelledSpawnAttempts.size > PtyManager.MAX_SPAWN_CANCEL_TOMBSTONES) {
      const oldest = this.cancelledSpawnAttempts.keys().next().value as string | undefined
      if (!oldest) break
      this.cancelledSpawnAttempts.delete(oldest)
    }
  }

  isSpawnAttemptCancelled(agentId: string, spawnAttemptId: SpawnAttemptId): boolean {
    this.sweepSpawnCancelTombstones()
    return (this.cancelledSpawnAttempts.get(this.spawnCancelKey(agentId, spawnAttemptId)) ?? 0) > Date.now()
  }

  /** Parse-time exact-generation cancellation. A matching live handle is
   * detached and signalled once; a different generation is never touched. */
  cancelSpawnAttempt(
    agentId: string,
    spawnAttemptId: SpawnAttemptId,
    force = true,
  ): 'prevented' | 'killed' | 'already_cancelled' {
    if (!isSpawnAttemptId(spawnAttemptId)) return 'already_cancelled'
    const pending = this.pendingGenerations.get(agentId)
    if (pending?.reservation.spawnAttemptId === spawnAttemptId) this.pendingGenerations.delete(agentId)
    const key = this.spawnCancelKey(agentId, spawnAttemptId)
    this.sweepSpawnCancelTombstones()
    if (this.cancelledSpawnAttempts.has(key)) return 'already_cancelled'
    this.cancelledSpawnAttempts.set(key, Date.now() + PtyManager.SPAWN_CANCEL_TTL_MS)

    const handle = this.handles.get(agentId)
    if (!handle || handle.spawnAttemptId !== spawnAttemptId) {
      const meta = this.panelMetaMap.get(agentId)
      if (meta?.spawnAttemptId === spawnAttemptId) this.panelMetaMap.delete(agentId)
      return 'prevented'
    }

    handle.killed = true
    if (tracksCleanupRetirement(agentId)) this.cleanupRetirements.record(agentId, handle.pid || handle.process.pid)
    if (!this.retireGeneration(handle, 'spawn_cancel')) return 'prevented'
    this.pendingResizes.delete(agentId)
    this.tombstone.add(agentId)
    const pid = handle.pid
    if (this.isWin) {
      try { handle.process.kill() } catch { /* already gone */ }
    } else if (force) {
      try { process.kill(-pid, 'SIGTERM') } catch { handle.process.kill() }
      setTimeout(() => {
        try { process.kill(-pid, 'SIGKILL') } catch { /* already dead */ }
      }, 2000).unref?.()
    } else {
      try { process.kill(-pid, 'SIGTERM') } catch { handle.process.kill() }
    }
    disposePty(handle.process, agentId)
    handle.onExit(null, 'SIGTERM')
    console.log('[daemon] pty.spawn_cancel', { agentId, spawnAttemptId, force })
    return 'killed'
  }

  /**
   * Permanently retire one exact PTY generation and all generation-owned state.
   * The live-handle identity check makes repeated/stale retirement idempotent.
   * External cleanup is isolated so it can never break the PTY lifecycle path.
   */
  private retireGeneration(handle: PtyHandle, reason: string): boolean {
    const current = this.handles.get(handle.agentId)
    if (!current || current.instanceId !== handle.instanceId) return false
    const pending = this.pendingGenerations.get(handle.agentId)
    if (pending?.prior === handle) this.pendingGenerations.delete(handle.agentId)

    if (handle.reissueTimer) {
      clearTimeout(handle.reissueTimer)
      handle.reissueTimer = null
    }
    this.panelEventTokens.delete(`${encodeURIComponent(handle.agentId)}#${handle.instanceId}`)
    // A retired generation's pending delivery is settled unconfirmed and its
    // liveness/freeze state dropped; the replacement must see a new SessionStart.
    forgetClaudeDeliveryPanel(handle.agentId, handle.instanceId)
    forgetCodexHookLiveness(handle.agentId)
    this.handles.delete(handle.agentId)
    this.clearPanelMeta(handle.agentId, handle.spawnAttemptId)
    this.unregisterSessionId(handle.agentId)

    try { this.onNativeGenerationRetired?.(handle.agentId, handle.instanceId) } catch { /* generation cleanup must not break retirement */ }
    try {
      this.onGenerationRetired?.(handle.agentId, handle.instanceId, reason)
    } catch (err) {
      console.warn('[daemon] pty.generation_retirement.failed', {
        agentId: handle.agentId,
        instanceId: handle.instanceId,
        reason,
        error: String(err),
      })
    }
    return true
  }

  resize(agentId: string, cols: number, rows: number): { cols: number; rows: number } | null {
    const clampedCols = Math.max(1, Math.min(500, cols))
    const clampedRows = Math.max(1, Math.min(500, rows))
    const handle = this.handles.get(agentId)
    if (!handle) {
      this.pendingResizes.set(agentId, { cols: clampedCols, rows: clampedRows })
      return { cols: clampedCols, rows: clampedRows }
    }
    this.invalidateDutyInput(handle)
    if (handle.reissueTimer) {
      clearTimeout(handle.reissueTimer)
      handle.reissueTimer = null
    }
    handle.process.resize(clampedCols, clampedRows)
    // ioctl(TIOCSWINSZ) only sends SIGWINCH when dimensions change. Explicitly
    // signaling the process group ensures TUI agents (copilot, codex) always
    // redraw — including force-redraw calls that send unchanged dimensions.
    if (!this.isWin) try { process.kill(-handle.process.pid, 'SIGWINCH') } catch {}
    logLifecycle('pty.sigwinch.sent', { agentId, agentKey: handle.agentKey, cols: clampedCols, rows: clampedRows })
    // TUI agents (kimi, copilot, codex) use differential rendering that may
    // miss the initial SIGWINCH if there's a winsize read race. Re-issue
    // after 80ms to ensure pi-tui's widthChanged fires correctly on shrink.
    // OpenCode Caveat: opencode is excluded because its PTY wrapper handles resize events natively without needing an 80ms reissue delay.
    if (handle.agentKey === 'kimi' || handle.agentKey === 'copilot' || handle.agentKey === 'codex') {
      const targetInstanceId = handle.instanceId
      handle.reissueTimer = setTimeout(() => {
        const h = this.handles.get(agentId)
        if (!h || h.killed || h.instanceId !== targetInstanceId) return
        h.reissueTimer = null
        this.invalidateDutyInput(h)
        try { h.process.resize(clampedCols, clampedRows) } catch {}
        if (!this.isWin) try { process.kill(-h.process.pid, 'SIGWINCH') } catch {}
        logLifecycle('pty.sigwinch.sent.reissue', { agentId, agentKey: h.agentKey, cols: clampedCols, rows: clampedRows })
      }, 80)
    }
    return { cols: clampedCols, rows: clampedRows }
  }

  getLastError(agentId: string): string | undefined {
    return this.lastErrors.get(agentId)
  }

  killAll(): void {
    const pendingReservations = [...this.pendingGenerations.values()].map(pending => pending.reservation)
    this.pendingGenerations.clear()
    // Drop queued identity reads: every handle is about to be retired, so none may be stamped afterwards.
    this.fileTimes?.dispose()
    // ── Clear spawn manifest (Phase9: next daemon won't try to reap already-killed agents) ──
    try { writeFileSync(getSpawnManifestPath(), '', 'utf-8') } catch { /* best effort */ }

    for (const handle of this.handles.values()) {
      if (handle.reissueTimer) {
        clearTimeout(handle.reissueTimer)
        handle.reissueTimer = null
      }
      if (this.isWin) { try { handle.process.kill() } catch { /* already gone */ } continue }
      try { process.kill(-handle.pid, 'SIGTERM') } catch { handle.process.kill() }
    }
    for (const id of this.handles.keys()) forgetCodexHookLiveness(id)
    const retiredNativeHandles = [...this.handles.values()]
    this.handles.clear()
    this.panelMetaMap.clear()
    for (const pending of pendingReservations) { try { this.onGenerationRetired?.(pending.agentId, pending.instanceId, 'killAll') } catch {} }
    for (const h of retiredNativeHandles) { try { this.onNativeGenerationRetired?.(h.agentId, h.instanceId) } catch {} }
    for (const h of retiredNativeHandles) { try { this.onGenerationRetired?.(h.agentId, h.instanceId, 'killAll') } catch {} }
    this.pendingResizes.clear()
    this.sessionIdToAgentId.clear()
    logLifecycle('lifecycle.killAll.complete', { component: 'daemon' })
  }

  /** Single source of truth for live handles */
  private getLiveHandles(): PtyHandle[] {
    return Array.from(this.handles.values()).filter(h => !h.killed)
  }

  /** Return IDs of all currently live PTY handles */
  getLiveAgentIds(): string[] {
    return this.getLiveHandles().map(h => h.agentId)
  }

  /** Cache panel metadata from the inbound spawn message. */
  getPanelMetaForNative(agentId: string, attempt: string): PanelMeta | undefined {
    const meta = this.panelMetaMap.get(agentId)
    return meta?.spawnAttemptId === attempt ? { ...meta } : undefined
  }

  setPanelMeta(agentId: string, meta: PanelMeta): void {
    this.panelMetaMap.set(agentId, meta)
    try { this.onPanelMetaChanged?.(agentId) } catch { /* metadata updates must not fail */ }
  }

  /** Clear panel metadata (e.g. on spawn failure). */
  clearPanelMeta(agentId: string, spawnAttemptId?: SpawnAttemptId): void {
    const current = this.panelMetaMap.get(agentId)
    if (!spawnAttemptId || current?.spawnAttemptId === spawnAttemptId) { this.panelMetaMap.delete(agentId); try { this.onPanelMetaChanged?.(agentId) } catch { /* metadata updates must not fail */ } }
  }

  /** Retain the settled MCP-configured verdict onto the cached spawn metadata
   *  (Issue #617), so a `daemon_resync` after reconnect or server restart
   *  restores it instead of the roster silently going back to unknown/false.
   *  Callers must only invoke this once `mcpConfigured` has settled past all
   *  async spawn-time resolution (e.g. agy's config-write await) — attaching
   *  it earlier publishes a placeholder value forever. Guarded by
   *  spawnAttemptId so a superseded spawn can never patch a newer one's meta. */
  setPanelMcpConfigured(agentId: string, spawnAttemptId: SpawnAttemptId, mcpConfigured: boolean): void {
    const current = this.panelMetaMap.get(agentId)
    if (current?.spawnAttemptId === spawnAttemptId) current.mcpConfigured = mcpConfigured
  }

  /** Return metadata for all currently live panels. */
  getLivePanels(): PanelMeta[] {
    const result: PanelMeta[] = []
    for (const handle of this.getLiveHandles()) {
      const meta = this.panelMetaMap.get(handle.agentId)
      if (meta) result.push({
        ...meta,
        panelInstanceId: handle.instanceId,
        deliveryFrozenReason: getClaudeDeliveryFrozenReason(handle.agentId, handle.instanceId) ?? null,
        deliveryPanelInstanceId: handle.instanceId,
        startupGate: handle.startupGate ?? null,
        startupGatePanelInstanceId: handle.instanceId,
        ...(handle.pi?.mode === 'governed' ? { piGovernedV1: handle.pi.control.report() } : {}),
      })
    }
    return result
  }

  private coldPanelHookState(handle: PtyHandle): { configState: import('@jerico/shared').PanelHookConfigState; hookInstallRefused?: import('@jerico/shared').HookInstallRefusal } {
    const hookInstallRefused = getHookInstallRefusal(handle.agentKey)
    return {
      configState: handle.processHooks ? (getHookInstallRefusal(handle.agentKey) ? 'unknown' : 'present_ok') : getHookConfig(handle.agentKey),
      ...(hookInstallRefused ? { hookInstallRefused } : {})
    }
  }

  emitPanelHookState(agentId: string): void {
    const handle = this.handles.get(agentId)
    const ws = this.currentWs
    if (!handle || !ws || ws.readyState !== WebSocket.OPEN) return
    ws.send(JSON.stringify({
      type: 'panel_hook_state',
      agentId: handle.agentId,
      panelInstanceId: handle.instanceId,
      ...this.coldPanelHookState(handle)
    } satisfies import('../shared/types.js').ServerMessage))
  }

  emitAllPanelHookStates(): void {
    for (const handle of this.getLiveHandles()) this.emitPanelHookState(handle.agentId)
  }

  setPanelStartupGateState(agentId: string, state: import('@jerico/shared').PanelStartupGateState): void {
    const handle = this.handles.get(agentId)
    if (!handle) return
    handle.startupGate = state
    this.emitPanelStartupGateState(agentId)
  }

  emitPanelStartupGateState(agentId: string): void {
    const handle = this.handles.get(agentId)
    const ws = this.currentWs
    if (!handle?.startupGate || !ws || ws.readyState !== WebSocket.OPEN) return
    ws.send(JSON.stringify({
      type: 'panel_startup_gate_state',
      agentId: handle.agentId,
      panelInstanceId: handle.instanceId,
      state: handle.startupGate,
    } satisfies import('../shared/types.js').ServerMessage))
  }

  emitAllPanelStartupGateStates(): void {
    for (const handle of this.getLiveHandles()) {
      if (handle.startupGate) this.emitPanelStartupGateState(handle.agentId)
    }
  }

  /**
   * Whether a missing startup gate means "not watched" or "not yet reported".
   *
   * `startupGate` is absent for two unrelated reasons: the daemon does not watch
   * one for this agent — a shell has no startup to gate — or it does and has not
   * reported yet. A reader that cannot tell them apart has to call both unknown,
   * which is how every project holding a shell panel grew a permanent
   * un-actionable "gate unknown".
   *
   * This rides on the /health PANEL entry, deliberately not inside
   * `PanelStartupGateState`: the server rejects a gate state carrying any key
   * outside `STARTUP_GATE_STATE_KEYS` (relay.ts) — and rejects the WHOLE state,
   * not the stray field — so a new key in there would delete real blocked gates
   * on any daemon/server version skew. Nothing but the desktop reads this
   * endpoint, so a field here costs no validator anywhere.
   */
  private startupGateSupport(handle: PtyHandle): 'monitored' | 'not_applicable' {
    return handle.pi?.mode === 'governed' || isTuiStartupMonitored(handle.agentKey) ? 'monitored' : 'not_applicable'
  }

  getLivePanelsReport(): { agentId: string; agentKey: string; cwd?: string; usagePct?: number; deliveryFrozenReason?: string; startupGate?: import('@jerico/shared').PanelStartupGateState; startupGateSupport: 'monitored' | 'not_applicable'; hook: { configState: import('@jerico/shared').PanelHookConfigState; hookInstallRefused?: import('@jerico/shared').HookInstallRefusal } }[] {
    return this.getLiveHandles().map(handle => ({
      agentId: handle.agentId,
      agentKey: handle.agentKey,
      deliveryFrozenReason: getClaudeDeliveryFrozenReason(handle.agentId, handle.instanceId),
      ...(handle.cwd !== undefined ? { cwd: handle.cwd } : {}),
      ...(handle.usagePct !== undefined ? { usagePct: handle.usagePct } : {}),
      ...(handle.startupGate !== undefined ? { startupGate: handle.startupGate } : {}),
      startupGateSupport: this.startupGateSupport(handle),
      hook: this.coldPanelHookState(handle)
    }))
  }

  setUsagePct(agentId: string, pct: number): void {
    const handle = this.handles.get(agentId)
    if (handle) {
      handle.usagePct = pct
    }
  }

  /** Return the agentKey for a live PTY handle, or undefined if not found */
  getAgentKey(agentId: string): string | undefined {
    return this.handles.get(agentId)?.agentKey
  }

  getPiMode(agentId: string): 'manual' | 'governed' | undefined {
    return this.handles.get(agentId)?.pi?.mode
  }

  /** The control channel of a live governed Pi process. */
  getPiControl(agentId: string): PiGovernedControl | undefined {
    const pi = this.handles.get(agentId)?.pi
    return pi?.mode === 'governed' ? pi.control : undefined
  }

  /** Return the immutable process-instance id for a live PTY handle. */
  getPanelInstanceId(agentId: string): number | undefined {
    return this.handles.get(agentId)?.instanceId
  }

  /** Current PTY window size (node-pty tracks every resize), or the size queued before spawn. */
  getPtySize(agentId: string): { cols: number; rows: number } | undefined {
    const handle = this.handles.get(agentId)
    if (handle) {
      const { cols, rows } = handle.process
      if (Number.isInteger(cols) && Number.isInteger(rows) && cols > 0 && rows > 0) return { cols, rows }
    }
    return this.pendingResizes.get(agentId)
  }

  getSpawnAttemptId(agentId: string): SpawnAttemptId | undefined {
    return this.handles.get(agentId)?.spawnAttemptId
  }

  /** Used by the hook receiver to find the target handle. Must match instance exactly. */
  getLiveHookTarget(agentId: string, instanceId: number): { agentId: string; agentKey: string; instanceId: number; processHooks?: boolean; pid: number; controlledSessionId?: string } | null {
    const handle = this.handles.get(agentId)
    if (!handle || handle.killed || handle.instanceId !== instanceId) return null
    return { agentId: handle.agentId, agentKey: handle.agentKey, instanceId: handle.instanceId, processHooks: handle.processHooks, pid: handle.pid, ...(handle.controlledSessionId ? { controlledSessionId: handle.controlledSessionId } : {}) }
  }

  /** Per-panel event token for Fix 2. Scoped to generation; null if never spawned. */
  getPanelEventToken(agentId: string, instanceId: number): string | undefined {
    return this.panelEventTokens.get(`${encodeURIComponent(agentId)}#${instanceId}`)
  }

  pause(agentId: string): void {
    const h = this.handles.get(agentId)
    if (h && !h.killed) h.process.pause()
  }

  resume(agentId: string): void {
    const h = this.handles.get(agentId)
    if (h && !h.killed) h.process.resume()
  }

  /** Kill any existing process registered for sessionId (stale dual-spawn lock guard). */
  killBySessionId(sessionId: string): boolean {
    const agentId = this.sessionIdToAgentId.get(sessionId)
    if (agentId && this.handles.has(agentId)) {
      console.log('[daemon] pty.kill_by_session', { sessionId, existingAgentId: agentId })
      this.kill(agentId, true)
      this.sessionIdToAgentId.delete(sessionId)
      return true
    }
    return false
  }

  /** Register sessionId → agentId mapping for lock-guard bookkeeping. */
  registerSessionId(agentId: string, sessionId: string): void {
    this.sessionIdToAgentId.set(sessionId, agentId)
  }

  /** Remove sessionId mapping for agentId. */
  unregisterSessionId(agentId: string): void {
    for (const [sid, aid] of this.sessionIdToAgentId) {
      if (aid === agentId) {
        this.sessionIdToAgentId.delete(sid)
        return
      }
    }
  }
}
