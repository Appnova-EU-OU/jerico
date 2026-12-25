/**
 * What changes when the app runs as a Microsoft Store (MSIX) package.
 *
 * `process.windowsStore` is Electron's reading of Windows package identity. It is
 * false for the NSIS install and absent on macOS, so both keep their behaviour.
 * Under the Store the package manager owns updates, login startup is a manifest
 * startup task the user switches in Windows Settings, and `jerico://` comes from
 * the manifest. Electron-free on purpose, so node can test it.
 */

export interface StoreProbe {
  platform: string
  windowsStore?: boolean
}

export function isStoreBuild(proc: StoreProbe = process as StoreProbe): boolean {
  return proc.platform === 'win32' && proc.windowsStore === true
}

/** Windows Settings → Apps → Startup. Fixed here; the renderer never supplies it. */
export const WINDOWS_STARTUP_SETTINGS_URL = 'ms-settings:startupapps'

export interface LoginItemApp {
  setLoginItemSettings(settings: { openAtLogin: boolean; openAsHidden?: boolean }): void
  getLoginItemSettings(): { openAtLogin: boolean }
}

/**
 * Under the Store, setLoginItemSettings writes a Run value that Windows does not
 * use for the package, and reads it back as if it had worked. So neither call is
 * made: nothing "sticks", and nothing is reported as on.
 */
export function setLoginItem(app: LoginItemApp, enabled: boolean, store: boolean): { didStick: boolean } {
  if (store) return { didStick: false }
  app.setLoginItemSettings({ openAtLogin: enabled, openAsHidden: true })
  return { didStick: app.getLoginItemSettings().openAtLogin === enabled }
}

export function getLoginItem(app: LoginItemApp, store: boolean): boolean {
  if (store) return false
  return app.getLoginItemSettings().openAtLogin
}
