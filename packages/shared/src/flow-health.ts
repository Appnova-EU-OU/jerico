/** Operational health of the machines used by the caller's project. */
export interface FlowHealth {
  status: 'ok' | 'attention'
  machines: FlowHealthMachine[]
  omittedMachines: number
  omittedAttentionMachines: number
}

export interface FlowHealthMachine {
  daemonId: string
  name: string | null
  attached: boolean
  /** Null for detached machines or when no live presence source is available. */
  online: boolean | null
  /** Last successful daemon-token validation. This timestamp is informational. */
  lastSeenAt: string | null
  status: FlowHealth['status']
  /** Earliest scheduled occurrence in the displayed duties' current offline skip streaks. */
  skippingSince: string | null
  affected: { duties: number; policies: number; subscriptions: number }
  skippedDutyCount: number
  omittedDuties: number
  duties: FlowHealthDuty[]
}

export interface FlowHealthDuty {
  id: string
  label: string
  consecutiveSkips: number
  firstSkipAt: string | null
  latestSkipAt: string | null
  lastSuccessAt: string | null
  nextFireAt: string | null
  needsAttention: boolean
}

export interface MorningDigestFlowHealth {
  observedAt: string
  machines: Array<{ daemonId: string; name: string | null; skippedDutyCount: number; firstSkipAt: string | null; detached?: true; omittedDuties?: number }>
  omittedMachines: number
}
