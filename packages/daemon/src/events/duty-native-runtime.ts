import type { PtyGenerationReservation, PtyManager } from '../pty/manager.js'
import { DutyChannelLeases, type LeaseEvent, type NativeBinding } from './duty-channel.js'
import { prepareDutyNativeLaunch, type PreparedNativeLaunch } from './duty-native-launch.js'

type NativeRecord = { binding: NativeBinding; reservation: PtyGenerationReservation; prepared?: PreparedNativeLaunch }
const id = (b: NativeBinding) => JSON.stringify([b.agentId, b.panelInstanceId, b.spawnAttemptId])
const matches = (a: NativeBinding, b: NativeBinding) => Object.keys(a).every(k => a[k as keyof NativeBinding] === b[k as keyof NativeBinding])
/** Daemon-owned runtime, independent of daemon-server WebSocket connectivity. */
export class DutyNativeRuntime {
  private readonly records = new Map<string, NativeRecord>()
  private sink?: (event: LeaseEvent) => void
  readonly leases: DutyChannelLeases
  constructor(private readonly manager: PtyManager) {
    const scoped = (binding: NativeBinding, pending: boolean) => {
      const record = this.records.get(id(binding)); if (!record || !matches(record.binding, binding)) return false
      const meta = manager.getPanelMetaForNative(binding.agentId, binding.spawnAttemptId)
      if (!meta || meta.role !== 'orchestrator' || meta.agentKey !== 'claude' || meta.projectId !== binding.projectId || meta.workspaceId !== binding.workspaceId || meta.credentialBound !== true) return false
      return pending ? manager.isGenerationPending(record.reservation) : manager.isGenerationLive(record.reservation)
    }
    this.leases = new DutyChannelLeases(binding => scoped(binding, false), event => this.sink?.(event), { canPrepare: binding => scoped(binding, true) })
    manager.onNativeGenerationRetired = (agentId, instanceId) => this.retire(agentId, instanceId)
  }
  setSink(sink?: (event: LeaseEvent) => void): void { this.sink = sink }
  async prepare(input: Omit<Parameters<typeof prepareDutyNativeLaunch>[0], 'manager' | 'leases' | 'onReserved' | 'onRelease'>, onReservation?: () => void): Promise<PreparedNativeLaunch | null> {
    const prepared = await prepareDutyNativeLaunch({ ...input, manager: this.manager, leases: this.leases,
      onReserved: (binding, reservation) => { this.records.set(id(binding), { binding, reservation }); onReservation?.() },
      onRelease: (binding, reservation) => { const record = this.records.get(id(binding)); if (record?.reservation === reservation) this.records.delete(id(binding)) },
    })
    if (prepared) { const record = this.records.get(id(prepared.binding)); if (record?.reservation === prepared.reservation) record.prepared = prepared; else { prepared.abort(); return null } }
    return prepared
  }
  retire(agentId: string, instanceId: number): void { for (const record of this.records.values()) if (record.binding.agentId === agentId && record.binding.panelInstanceId === instanceId) { if (record.prepared) { if (!record.prepared.retire()) record.prepared.abort() } else { this.manager.releaseGeneration(record.reservation); this.leases.retire(record.binding); this.records.delete(id(record.binding)) } } }
  replay() { return this.leases.replay() }
  close(): void { for (const record of [...this.records.values()]) this.retire(record.binding.agentId, record.binding.panelInstanceId); this.leases.close() }
}
const runtimes = new WeakMap<PtyManager, DutyNativeRuntime>()
export function getDutyNativeRuntime(manager: PtyManager): DutyNativeRuntime { let runtime = runtimes.get(manager); if (!runtime) { runtime = new DutyNativeRuntime(manager); runtimes.set(manager, runtime) }; return runtime }
