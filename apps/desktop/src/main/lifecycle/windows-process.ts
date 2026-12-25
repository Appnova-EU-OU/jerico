import { MacLaunchdLifecycle } from './mac-launchd.js'

/**
 * Windows lifecycle (docs/specs/windows-desktop.md D3).
 *
 * Every operation already goes through the `bridge-agent` CLI, and the CLI owns
 * the platform difference. On Windows a detached supervisor restarts the daemon
 * after unexpected exits. The tray reads the supervisor's final crash-loop
 * decision and offers Start when the retry budget is exhausted. There is no
 * service registration for `install-service` to check.
 */
export class WindowsProcessLifecycle extends MacLaunchdLifecycle {
  /** There is no service registration on Windows, so nothing can be missing.
   *  Returning true also keeps doStart() from running `install-service` before
   *  every start. */
  override async isInstalled(): Promise<boolean> {
    return true
  }
}
