import { MacLaunchdLifecycle } from './mac-launchd.js'
import { WindowsProcessLifecycle } from './windows-process.js'
import type { DaemonLifecycle } from './types.js'

const lifecycleInstances = new Map<number, DaemonLifecycle>()

export function getPlatformLifecycle(port: number): DaemonLifecycle {
  if (process.platform !== 'darwin' && process.platform !== 'win32') {
    throw new Error(`Platform '${process.platform}' is not yet supported. macOS and Windows only.`)
  }
  let inst = lifecycleInstances.get(port)
  if (!inst) {
    inst = process.platform === 'win32' ? new WindowsProcessLifecycle(port) : new MacLaunchdLifecycle(port)
    lifecycleInstances.set(port, inst)
  }
  return inst
}
