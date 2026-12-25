import type { BrowserWindowConstructorOptions } from 'electron'

/**
 * Title-bar options shared by the wizard, Manage and Update windows.
 *
 * macOS keeps its inset traffic lights. `hiddenInset` is macOS-only: on Windows the
 * window comes up frameless with no way to close it, so there the native caption
 * buttons are drawn as an overlay on the renderer's own drag strip (`height` is that
 * strip's height) and coloured to the window's ground.
 */
export function windowChrome(overlayHeight: number): Pick<BrowserWindowConstructorOptions, 'titleBarStyle' | 'titleBarOverlay'> {
  if (process.platform !== 'win32') return { titleBarStyle: 'hiddenInset' }
  return {
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0e0e0d', symbolColor: '#c9c7c0', height: overlayHeight },
  }
}
