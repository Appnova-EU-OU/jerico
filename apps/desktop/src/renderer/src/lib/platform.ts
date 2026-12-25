/**
 * Platform wording for the renderer. The screens were written for macOS; on
 * Windows the same sentence names a PC and the notification area instead of a
 * Mac and the menu bar (docs/specs/windows-desktop.md D9).
 */
export const isWindows = typeof window !== 'undefined' && window.bridge?.platform === 'win32'

/** "this Mac" / "this PC" */
export const thisMachine = isWindows ? 'this PC' : 'this Mac'
/** "This Mac" / "This PC" */
export const ThisMachine = isWindows ? 'This PC' : 'This Mac'
/** Where the tray icon lives. */
export const trayPlace = isWindows ? 'notification area' : 'menu bar'

export interface UninstallScopeCopy {
  /** True only when uninstalling the unnamed profile on macOS, which sweeps
   * every profile's Keychain token and strips tokens from all profile settings files. */
  removesAllProfileTokens: boolean
  summaryText: string
  tokenBullet: string
  doneTokenPhrase: string
}

export function describeUninstallScope(
  platform: string | undefined,
  profile: string | null | undefined,
): UninstallScopeCopy {
  if (platform === 'win32') {
    return {
      removesAllProfileTokens: false,
      summaryText:
        'Stops the daemon and removes its settings, token, logs and other known installation '
        + 'files for this profile; other Jerico files can remain. Uninstalling the app from '
        + 'Settings on its own leaves those files behind.',
      tokenBullet: 'the stored token',
      doneTokenPhrase: "this profile's settings, token and logs have been deleted",
    }
  }

  const removesAllProfileTokens = platform === 'darwin' && !profile
  if (removesAllProfileTokens) {
    return {
      removesAllProfileTokens: true,
      summaryText:
        "Stops the daemon, unloads the login service, removes every profile's Keychain token "
        + '(including named profiles such as dev) and strips tokens from their settings files, '
        + "and removes this profile's settings, logs and other known installation files; other "
        + 'Jerico files can remain. Dragging the app to the Trash on its own leaves those files behind.',
      tokenBullet:
        'the Keychain tokens for all profiles (including named profiles such as dev) and any token copies in their settings files',
      doneTokenPhrase:
        "every profile's Keychain token has been deleted, and this profile's settings, logs, and wrapper have been deleted",
    }
  }

  return {
    removesAllProfileTokens: false,
    summaryText:
      'Stops the daemon, unloads the login service, and removes its settings, token, logs and '
      + 'other known installation files for this profile; other Jerico files can remain. Dragging '
      + 'the app to the Trash on its own leaves those files behind.',
    tokenBullet: platform === 'darwin' ? 'the Keychain token for this profile' : 'the stored token for this profile',
    doneTokenPhrase: "this profile's settings, token, logs, and wrapper have been deleted",
  }
}
