/** Defined by the bundler only when all executor source inputs are present. */
export function shippedSmokeExecutorDigest(): string | null {
  const value: unknown = (globalThis as typeof globalThis & { __JERICO_SMOKE_EXECUTOR_DIGEST__?: unknown }).__JERICO_SMOKE_EXECUTOR_DIGEST__
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : null
}
