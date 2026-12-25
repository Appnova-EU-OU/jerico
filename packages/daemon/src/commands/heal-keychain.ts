import { healToken } from '../token-store.js'
import { EXIT_TEMPORARY_FAILURE } from '../supervisor/decision.js'

/**
 * heal-keychain: Ensure the active profile's token is stored in the macOS
 * Keychain and readable, promoting a recovery copy from settings.json or
 * leftover staging if needed. Never writes plaintext to disk.
 *
 * Exit codes:
 *   0  — token is stored in the Keychain and readable
 *   1  — move could not be verified (existing copy was kept)
 *   3  — no token found anywhere (complete setup first)
 *   75 — Keychain locked or denied (nothing was changed)
 */
export function runHealKeychain(): void {
  const result = healToken()
  switch (result.status) {
    case 'healed':
      console.log('[bridge] heal-keychain: token is stored in the Keychain and readable')
      process.exit(0)
    case 'missing':
      console.error('[bridge] heal-keychain: no token found — complete setup first')
      process.exit(3)
    case 'unavailable':
      console.error(
        '[bridge] heal-keychain: Keychain locked or denied — unlock the login keychain, '
        + 'choose Always Allow, and try again. Nothing was changed.',
      )
      process.exit(EXIT_TEMPORARY_FAILURE)
    case 'failed':
      console.error('[bridge] heal-keychain: could not verify token in the Keychain — the existing copy was kept')
      process.exit(1)
  }
}
