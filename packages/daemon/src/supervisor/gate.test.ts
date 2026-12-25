import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { claimSupervisorGate, withSupervisorGate } from './gate.js'

function fixture() {
  const scratch = mkdtempSync(path.join(process.cwd(), 'supervisor-gate-test-'))
  const dir = path.join(scratch, 'gate')
  let now = 1000
  const processes = new Map<number, number>()
  const clock = {
    now: () => now,
    sleep: (ms: number) => { now += ms },
    isAlive: (pid: number) => processes.has(pid),
    creationTime: (pid: number) => processes.get(pid) ?? null,
  }
  return { scratch, dir, clock, processes }
}

test('gate leaves a live launcher alone and reclaims a reused PID', () => {
  const { scratch, dir, clock, processes } = fixture()
  try {
    const pid = process.pid + 1
    const owner = `${pid}-900-ABCDE`
    mkdirSync(dir)
    writeFileSync(path.join(dir, owner), '')
    processes.set(pid, 850)
    expect(withSupervisorGate(dir, clock, () => 'claimed')).toBeUndefined()
    expect(readdirSync(dir)).toEqual([owner])

    processes.set(pid, 950)
    expect(withSupervisorGate(dir, clock, () => 'claimed')).toBe('claimed')
    expect(readdirSync(scratch)).toEqual([])
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('a handed off gate survives launcher release until state can be published', () => {
  const { scratch, dir, clock } = fixture()
  try {
    let release: (() => void) | undefined
    let launcher: string | undefined
    withSupervisorGate(dir, clock, owner => {
      launcher = owner
      release = claimSupervisorGate(dir, owner)
    })
    expect(readdirSync(dir)).toHaveLength(1)
    expect(readdirSync(dir)).not.toContain(launcher!)
    expect(() => claimSupervisorGate(dir, launcher)).toThrow()
    release!()
    expect(readdirSync(scratch)).toEqual([])
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
