import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

export type StripResult = { status: 'removed' | 'absent' } | { status: 'failed'; code: string; cleanupCode?: string }

function owned(uid: number): boolean { return typeof process.getuid !== 'function' || uid === process.getuid() }

function checkParent(dir: string): void {
  const st = fs.lstatSync(dir)
  if (!st.isDirectory() || st.isSymbolicLink() || !owned(st.uid)) throw Object.assign(new Error('Unsafe settings parent'), { code: 'EACCES' })
  if (process.platform !== 'win32' && (st.mode & 0o022)) throw Object.assign(new Error('Writable settings parent'), { code: 'EACCES' })
}

export function readSettingsFile(file: string): Record<string, unknown> {
  const st = fs.lstatSync(file)
  if (st.isSymbolicLink() || !st.isFile() || !owned(st.uid)) throw Object.assign(new Error('Unsafe settings file'), { code: 'EACCES' })
  const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SyntaxError('Settings must be a JSON object')
  return value as Record<string, unknown>
}

export function writeSettingsFile(file: string, value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Settings value must be a JSON object')
  const json = JSON.stringify(value, null, 2)
  if (json === undefined) throw new TypeError('Settings value is not serializable')
  // toJSON can change the root shape. Check the bytes we will publish without
  // invoking user serialization a second time or touching the filesystem.
  const serialized: unknown = JSON.parse(json)
  if (!serialized || typeof serialized !== 'object' || Array.isArray(serialized)) throw new TypeError('Settings value must serialize to a JSON object')
  const dir = path.dirname(file)
  try { checkParent(dir) } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    checkParent(dir)
  }
  try {
    const st = fs.lstatSync(file)
    if (st.isSymbolicLink() || !st.isFile() || !owned(st.uid)) throw Object.assign(new Error('Unsafe settings target'), { code: 'EACCES' })
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }

  const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomBytes(16).toString('hex')}.tmp`)
  let fd: number | undefined
  let createdIdentity: { dev: number; ino: number } | undefined
  let committed = false
  try {
    fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600)
    const created = fs.fstatSync(fd)
    createdIdentity = { dev: created.dev, ino: created.ino }
    if (!created.isFile() || !owned(created.uid)) throw Object.assign(new Error('Unsafe temporary settings file'), { code: 'EACCES' })
    fs.fchmodSync(fd, 0o600)
    const secured = fs.fstatSync(fd)
    if (process.platform !== 'win32' && (secured.mode & 0o777) !== 0o600) throw Object.assign(new Error('Could not secure settings file'), { code: 'EACCES' })
    const bytes = Buffer.from(json, 'utf8')
    let offset = 0
    while (offset < bytes.length) {
      const n = fs.writeSync(fd, bytes, offset, bytes.length - offset)
      if (n <= 0) throw Object.assign(new Error('Short settings write'), { code: 'EIO' })
      offset += n
    }
    fs.fsyncSync(fd)
    fs.closeSync(fd); fd = undefined
    const current = fs.lstatSync(temp)
    if (!current.isFile() || current.isSymbolicLink() || !owned(current.uid) || current.dev !== createdIdentity.dev || current.ino !== createdIdentity.ino) throw Object.assign(new Error('Temporary settings path changed'), { code: 'EACCES' })
    checkParent(dir)
    try {
      const destination = fs.lstatSync(file)
      if (destination.isSymbolicLink() || !destination.isFile() || !owned(destination.uid)) throw Object.assign(new Error('Unsafe settings target'), { code: 'EACCES' })
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    fs.renameSync(temp, file)
    committed = true
  } catch (error) {
    if (fd !== undefined) { try { fs.closeSync(fd) } catch { /* retain primary error */ } }
    if (!committed && createdIdentity) {
      try {
        const residue = fs.lstatSync(temp)
        if (residue.dev === createdIdentity.dev && residue.ino === createdIdentity.ino && residue.isFile() && !residue.isSymbolicLink() && owned(residue.uid)) fs.unlinkSync(temp)
      } catch (cleanup) {
        if ((cleanup as NodeJS.ErrnoException).code !== 'ENOENT') Object.defineProperty(error as object, 'cleanupError', { value: (cleanup as NodeJS.ErrnoException).code ?? 'UNKNOWN' })
      }
    }
    throw error
  }
}

export function stripSettingsToken(file: string): StripResult {
  let settings: Record<string, unknown>
  try {
    settings = readSettingsFile(file)
  } catch (error) {
    const failure = error as NodeJS.ErrnoException
    if (failure.code === 'ENOENT') return { status: 'absent' }
    return { status: 'failed', code: failure.code ?? (error instanceof SyntaxError ? 'INVALID_JSON' : 'UNKNOWN') }
  }
  try {
    if (!Object.prototype.hasOwnProperty.call(settings, 'token')) return { status: 'absent' }
    delete settings['token']
    writeSettingsFile(file, settings)
    return { status: 'removed' }
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { cleanupError?: string }
    return { status: 'failed', code: failure.code ?? (error instanceof SyntaxError ? 'INVALID_JSON' : 'UNKNOWN'), ...(failure.cleanupError ? { cleanupCode: failure.cleanupError } : {}) }
  }
}
