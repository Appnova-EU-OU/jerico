import { realpathSync, mkdtempSync, writeFileSync, openSync, closeSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const asPlatform = (value: string) => Object.defineProperty(process, 'platform', { ...realPlatform, value })
export const recordIdentityStat = async (platform: string): Promise<unknown[]> => {
    const { identityStat } = await import('../usage/launch-scope.js')
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'identity-stat-')))
    writeFileSync(join(dir, 'f'), 'x')
    const fd = openSync(join(dir, 'f'), 'r')
    asPlatform(platform)
    try { return [identityStat.lstat(join(dir, 'f')).ino, identityStat.fstat(fd).ino] } finally {
      Object.defineProperty(process, 'platform', realPlatform)
      closeSync(fd)
      rmSync(dir, { recursive: true, force: true })
    }
  }
