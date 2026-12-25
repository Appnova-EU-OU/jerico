/**
 * What runCheck should do. A user-initiated check must always surface the
 * Update window, even when a background check (launch+10s, every 6h) is already
 * running — that run's state is reused instead of starting a second check.
 */
export interface CheckPlan {
  /** Start a new autoUpdater check. */
  startCheck: boolean
  /** Open/focus the Update window. */
  openWindow: boolean
}

export function planCheck(checkInFlight: boolean, userInitiated: boolean): CheckPlan {
  return { startCheck: !checkInFlight, openWindow: userInitiated }
}
