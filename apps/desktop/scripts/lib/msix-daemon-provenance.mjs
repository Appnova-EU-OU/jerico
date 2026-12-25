import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Checks only the candidate and checkout; never builds or modifies either.
export function checkDaemonProvenance({ daemon, version, root, spawn = spawnSync }) {
  const git = (...args) => {
    const result = spawn('git', args, { cwd: root, encoding: 'utf8', windowsHide: true })
    if (result.status !== 0) throw new Error(`git ${args[0]} failed`)
    return result.stdout.trim()
  }
  const head = git('rev-parse', 'HEAD')
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error('invalid checkout HEAD')
  if (git('status', '--porcelain', '--untracked-files=all', '--', '.', ':(exclude)**/dist/**')) throw new Error('source checkout is dirty')
  const home = mkdtempSync(path.join(os.tmpdir(), 'jerico-msix-probe-'))
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home, PKG_EXECPATH: '' }
    delete env.BRIDGE_PROFILE
    const result = spawn(daemon, ['__msix-build-info'], { cwd: root, encoding: 'utf8', windowsHide: true, env, timeout: 15000 })
    if (result.status !== 0) throw new Error('daemon build-info probe failed')
    let info
    try { info = JSON.parse(result.stdout) } catch { throw new Error('daemon build-info is not JSON') }
    if (!info || typeof info !== 'object') throw new Error('invalid daemon build-info')
    if (info.version !== version) throw new Error('daemon version mismatch')
    if (!info.commit) throw new Error('daemon is unstamped')
    if (info.commit !== head) throw new Error('daemon commit mismatch')
    if (info.platform !== 'win32' || info.arch !== 'x64' || info.packaged !== true) throw new Error('daemon platform, architecture or packaging mismatch')
    if (!Number.isInteger(info.storeCopyProtocol) || info.storeCopyProtocol < 1) throw new Error('daemon Store copy protocol is too old')
    return info
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
