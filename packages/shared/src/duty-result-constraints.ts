/** Shared structural limits for submitted scheduled-duty results. */
export const DUTY_RESULT_SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'] as const
export const DUTY_RESULT_LIMITS = {
  summary: 480,
  findings: 20,
  title: 200,
  evidence: 1000,
  location: 300,
  recommendedAction: 480,
  limitations: 480,
} as const
