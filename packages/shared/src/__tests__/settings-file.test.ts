import { describe, test, expect } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { readSettingsFile, writeSettingsFile, stripSettingsToken } from '../settings-file.js'

describe('production settings-file functions', () => {
  test('publication ENOENT is failed, preserves the token, and exposes cleanup faults', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-settings-strip-'))
    const file = path.join(dir, 'settings.json')
    const rename = fs.renameSync
    const unlink = fs.unlinkSync
    const oldBytes = '{"token":"inert-fixture","nested":{"keep":true}}'
    try {
      expect(stripSettingsToken(file)).toEqual({ status: 'absent' })
      fs.writeFileSync(file, '{"nested":{"keep":true}}')
      expect(stripSettingsToken(file)).toEqual({ status: 'absent' })
      fs.writeFileSync(file, oldBytes)
      fs.renameSync = (() => { throw Object.assign(new Error('fixture publication fault'), { code: 'ENOENT' }) }) as typeof rename
      expect(stripSettingsToken(file)).toEqual({ status: 'failed', code: 'ENOENT' })
      expect(fs.readFileSync(file, 'utf8')).toBe(oldBytes)
      expect(readSettingsFile(file).token).toBe('inert-fixture')
      expect(fs.readdirSync(dir)).toEqual(['settings.json'])
      fs.unlinkSync = (() => { throw Object.assign(new Error('fixture cleanup fault'), { code: 'EACCES' }) }) as typeof unlink
      expect(stripSettingsToken(file)).toEqual({ status: 'failed', code: 'ENOENT', cleanupCode: 'EACCES' })
      expect(fs.readFileSync(file, 'utf8')).toBe(oldBytes)
      const temps = fs.readdirSync(dir).filter(name => name.endsWith('.tmp'))
      expect(temps).toHaveLength(1)
      expect(fs.statSync(path.join(dir, temps[0]!)).mode & 0o777).toBe(0o600)
      fs.renameSync = rename
      fs.unlinkSync = unlink
      expect(stripSettingsToken(file)).toEqual({ status: 'removed' })
      expect(readSettingsFile(file)).toEqual({ nested: { keep: true } })
    } finally { fs.renameSync = rename; fs.unlinkSync = unlink; fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test('rejects non-object serialized shapes before any filesystem access', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-settings-serialize-'))
    const file = path.join(dir, 'settings.json')
    const oldBytes = '{"stable":"before"}'
    const cycle: Record<string, unknown> = {}; cycle.self = cycle
    const invalid = [new Date('2026-10-11T00:00:00Z'), ...['string', null, [], undefined, 7, true].map(result => ({ toJSON: () => result })), undefined, cycle, { value: 1n }, { toJSON: () => { throw new Error('fixture serialization fault') } }]
    const methods = ['lstatSync', 'mkdirSync', 'openSync', 'writeSync', 'renameSync'] as const
    try {
      fs.writeFileSync(file, oldBytes)
      for (const value of invalid) {
        let calls = 0
        const originals = methods.map(method => fs[method])
        methods.forEach(method => { (fs as any)[method] = () => { calls++; throw new Error('unexpected filesystem access') } })
        try {
          expect(() => writeSettingsFile(file, value)).toThrow()
          expect(() => writeSettingsFile(path.join(dir, 'missing', 'settings.json'), value)).toThrow()
          expect(calls).toBe(0)
        } finally { methods.forEach((method, index) => { (fs as any)[method] = originals[index] }) }
        expect(fs.readFileSync(file, 'utf8')).toBe(oldBytes)
        expect(fs.readdirSync(dir)).toEqual(['settings.json'])
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test('serializes supported custom objects once and roundtrips seeded JSON records', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-settings-custom-'))
    const file = path.join(dir, 'settings.json')
    let seed = 0x51a1cafe
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed }
    try {
      for (let i = 0; i < 64; i++) {
        const record = JSON.parse('{"__proto__":{"safe":true},"constructor":"own","prototype":null}')
        record.nested = { n: random(), date: new Date('2026-10-11T00:00:00Z'), omit: undefined, values: [undefined, NaN, Infinity, random() % 2 === 0] }
        record.label = `unicode-雪-${random()}`
        let calls = 0
        const custom = { toJSON: () => { calls++; return record } }
        writeSettingsFile(file, custom)
        expect(calls).toBe(1)
        expect(readSettingsFile(file)).toEqual(JSON.parse(JSON.stringify(record)))
        expect(Object.prototype.hasOwnProperty.call(readSettingsFile(file), '__proto__')).toBe(true)
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test('publishes private complete JSON and preserves unrelated keys', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-settings-'))
    try {
      const file = path.join(dir, 'settings.json')
      writeSettingsFile(file, JSON.parse('{"token":"fixture-secret","__proto__":{"safe":true},"nested":{"n":1}}'))
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      expect(readSettingsFile(file).nested).toEqual({ n: 1 })
      expect(Object.prototype.hasOwnProperty.call(readSettingsFile(file), '__proto__')).toBe(true)
      expect(stripSettingsToken(file)).toEqual({ status: 'removed' })
      expect(readSettingsFile(file)).not.toHaveProperty('token')
      expect(stripSettingsToken(file)).toEqual({ status: 'absent' })
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test('rejects symlink targets without touching their referent', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-settings-link-'))
    try {
      const sentinel = path.join(dir, 'sentinel')
      const link = path.join(dir, 'settings.json')
      fs.writeFileSync(sentinel, 'untouched')
      fs.symlinkSync(sentinel, link)
      expect(() => writeSettingsFile(link, { token: 'fixture-secret' })).toThrow()
      expect(fs.readFileSync(sentinel, 'utf8')).toBe('untouched')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test('repairs existing POSIX mode bits and leaves old bytes on pre-commit failure', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-settings-mode-'))
    const file = path.join(dir, 'settings.json')
    const modes = [0o600, 0o640, 0o644, 0o666, 0o777]
    const originalSync = fs.fsyncSync
    try {
      for (const mode of modes) {
        fs.writeFileSync(file, JSON.stringify({ mode }), { mode: 0o600 })
        fs.chmodSync(file, mode)
        writeSettingsFile(file, { mode, intact: true })
        expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      }
      const oldBytes = '{"stable":"before"}'
      fs.writeFileSync(file, oldBytes, { mode: 0o600 })
      fs.fsyncSync = (() => { throw Object.assign(new Error('injected fsync failure'), { code: 'ENOSPC' }) }) as typeof fs.fsyncSync
      expect(() => writeSettingsFile(file, { stable: 'after' })).toThrow()
      expect(fs.readFileSync(file, 'utf8')).toBe(oldBytes)
      expect(fs.readdirSync(dir).filter(name => name.endsWith('.tmp'))).toEqual([])
    } finally { fs.fsyncSync = originalSync; fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test('write, chmod, fsync, close, and rename faults preserve target bytes and clean owned temps', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-settings-faults-'))
    const file = path.join(dir, 'settings.json')
    const oldBytes = '{"stable":"before"}'
    const methods = ['writeSync', 'fchmodSync', 'fsyncSync', 'closeSync', 'renameSync'] as const
    try {
      for (const method of methods) {
        fs.writeFileSync(file, oldBytes, { mode: 0o600 })
        const original = fs[method] as (...args: any[]) => any
        let injected = false
        ;(fs as any)[method] = (...args: any[]) => {
          if (!injected) {
            injected = true
            if (method === 'closeSync') original(...args)
            throw Object.assign(new Error('injected settings I/O fault'), { code: method === 'writeSync' ? 'ENOSPC' : 'EIO' })
          }
          return original(...args)
        }
        try { expect(() => writeSettingsFile(file, { stable: 'after' })).toThrow() }
        finally { (fs as any)[method] = original }
        expect(fs.readFileSync(file, 'utf8')).toBe(oldBytes)
        expect(fs.readdirSync(dir).filter(name => name.endsWith('.tmp'))).toEqual([])
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test('rejects malformed strip input without rewriting it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-settings-bad-'))
    try {
      const file = path.join(dir, 'settings.json')
      fs.writeFileSync(file, '{broken')
      expect(stripSettingsToken(file)).toEqual({ status: 'failed', code: 'INVALID_JSON' })
      expect(fs.readFileSync(file, 'utf8')).toBe('{broken')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test('rejects non-object settings before creating a temp file and treats missing strip as absent', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-settings-shape-'))
    try {
      const file = path.join(dir, 'settings.json')
      for (const invalid of [null, [], 'value', 7, true]) expect(() => writeSettingsFile(file, invalid)).toThrow()
      expect(fs.readdirSync(dir)).toEqual([])
      expect(stripSettingsToken(file)).toEqual({ status: 'absent' })
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test('exclusive-create collision preserves the pre-existing temp sentinel', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-settings-collision-'))
    const originalOpen = fs.openSync
    let collision = ''
    try {
      fs.openSync = ((file: fs.PathLike, flags: string | number, mode?: number) => {
        if (String(file).includes('.settings.json.') && String(file).endsWith('.tmp')) {
          collision = String(file)
          const sentinelFd = originalOpen(collision, 'w', 0o600)
          fs.writeFileSync(collision, 'sentinel')
          fs.closeSync(sentinelFd)
          throw Object.assign(new Error('collision'), { code: 'EEXIST' })
        }
        return originalOpen(file, flags as never, mode)
      }) as typeof fs.openSync
      expect(() => writeSettingsFile(path.join(dir, 'settings.json'), { token: 'fixture-secret' })).toThrow()
      expect(fs.readFileSync(collision, 'utf8')).toBe('sentinel')
    } finally {
      fs.openSync = originalOpen
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('seeded JSON shape roundtrips and a concurrent child reader sees only complete publications', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jerico-settings-property-'))
    const file = path.join(dir, 'settings.json')
    let seed = 0x5eed1234
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed }
    try {
      for (let i = 0; i < 48; i++) {
        const value = { seq: i, mode: random() & 7, nested: { label: `fuzz-${random().toString(16)}` }, items: Array.from({ length: random() % 9 }, () => random()) }
        writeSettingsFile(file, value)
        expect(readSettingsFile(file)).toEqual(value)
      }
      const marker = path.join(dir, 'reader.done')
      const readerCode = `const fs=require('node:fs');let reads=0;try{while(!fs.existsSync(process.argv[1])){const v=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));if(!Number.isSafeInteger(v.seq)||!Array.isArray(v.items))process.exit(4);reads++}process.stdout.write(String(reads))}catch{process.exit(5)}`
      const child = spawn(process.execPath, ['-e', readerCode, marker, file], { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env['PATH'] ?? '', HOME: dir } })
      let output = ''
      child.stdout.setEncoding('utf8').on('data', (part: string) => { output += part })
      for (let i = 0; i < 40; i++) {
        writeSettingsFile(file, { seq: i, items: [i, i + 1] })
        await new Promise(resolve => setTimeout(resolve, 2))
      }
      fs.writeFileSync(marker, 'done', { mode: 0o600 })
      const exitCode = await new Promise<number>((resolve, reject) => { child.once('error', reject); child.once('close', code => resolve(code ?? -1)) })
      expect(exitCode).toBe(0)
      expect(Number(output)).toBeGreaterThan(0)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})
