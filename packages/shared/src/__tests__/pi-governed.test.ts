import { describe, expect, test } from 'bun:test'
import { AGENT_ROLES, ALL_AGENT_KEYS } from '../types.js'
import {
  PI_CONTROL_LINKS, PI_DELIVERY_REASONS, PI_GOVERNED_LAUNCH_REFUSALS, PI_GOVERNED_SCOPE, PI_GOVERNED_VERSIONS, PI_LIMITS,
  PI_PROFILES, PI_PROFILE_ACCESS, PiControlDecoder, PiControlEncoder, PiControlFrameError,
  isGovernedPi, isManualPi, parsePiGovernedClaims, piGovernedSpawnRefusal, piProfileForRole, piToolsForProfile,
  readUnverifiedPiGovernedClaims, type PiControlLink, type PiPanelFacts,
} from '../pi-governed.js'
import {
  INVALID_CONTROL_STREAMS, INVALID_PI_SPAWNS, PI_CONTROL_STREAMS, PI_FIXTURE, PI_FIXTURE_PROFILES, PI_INPUT_FRAMES,
  PI_LARGEST_PROMPT, PI_VERDICT_FRAMES, TRUNCATED_CONTROL_STREAM, controlBytes, controlStreamBytes,
  piCredentialPayload, piRosterEntry, piSpawnFrame, unsignedPiCredential,
} from './pi-governed-contract.js'

const LINKS = Object.keys(PI_CONTROL_LINKS) as PiControlLink[]

describe('profiles', () => {
  test('a role is its own profile, and only these five have one', () => {
    expect([...PI_PROFILES]).toEqual([...PI_FIXTURE_PROFILES])
    for (const role of AGENT_ROLES) {
      expect(piProfileForRole(role)).toBe(role === 'shell' || role === 'runner' ? undefined : role)
    }
    for (const role of [undefined, null, '', 'Reviewer', 'reviewer ', 'constructor', 0, {}, ['reviewer']]) {
      expect(piProfileForRole(role)).toBeUndefined()
    }
  })

  test('access and tools cover every profile', () => {
    expect(Object.keys(PI_PROFILE_ACCESS).sort()).toEqual([...PI_PROFILES].sort())
    for (const profile of PI_PROFILES) {
      const writes = profile === 'developer' || profile === 'executor'
      expect(PI_PROFILE_ACCESS[profile]).toEqual({ files: writes ? 'write' : 'read', shell: writes })
      const tools = piToolsForProfile(profile)
      expect(new Set(tools).size).toBe(tools.length)
      expect(tools).toContain('bridge_record_event')
      expect(tools.includes('bridge_complete_free_task')).toBe(profile !== 'orchestrator')
      expect(tools.includes('bridge_dispatch_brief')).toBe(profile === 'orchestrator')
      expect(tools).toHaveLength(profile === 'orchestrator' ? 16 : 5)
    }
  })

  test('the wire constants', () => {
    expect(PI_GOVERNED_SCOPE).toBe('pi_governed_v1')
    expect([...PI_GOVERNED_VERSIONS]).toEqual(['1.7.0'])
  })
})

describe('manual and governed', () => {
  const absent = [undefined, null, ''] as const
  const facts: PiPanelFacts[] = []
  for (const agentKey of ALL_AGENT_KEYS) {
    for (const role of [...AGENT_ROLES, 'unknown', ...absent]) {
      for (const workspaceId of ['w', ...absent]) {
        for (const projectId of ['p', ...absent]) {
          for (const spawnAttemptId of [PI_FIXTURE.spawnAttemptId, ...absent]) {
            facts.push({ agentKey, role, workspaceId, projectId, spawnAttemptId })
          }
        }
      }
    }
  }

  test('each Pi panel is exactly one of the two, and nothing else is either', () => {
    let governed = 0
    for (const panel of facts) {
      const complete = panel.agentKey === 'pi' && PI_FIXTURE_PROFILES.some(profile => profile === panel.role)
        && panel.workspaceId === 'w' && panel.projectId === 'p' && panel.spawnAttemptId === PI_FIXTURE.spawnAttemptId
      expect([panel, isGovernedPi(panel)]).toEqual([panel, complete])
      expect([panel, isManualPi(panel)]).toEqual([panel, panel.agentKey === 'pi' && !complete])
      if (complete) governed++
    }
    expect(governed).toBe(5)
  })

  test('a fact that is not there at all counts as missing, and no panel is neither', () => {
    expect(isManualPi({ agentKey: 'pi' })).toBe(true)
    expect(isGovernedPi({ agentKey: 'pi' })).toBe(false)
    for (const none of [undefined, null]) {
      expect(isManualPi(none)).toBe(false)
      expect(isGovernedPi(none)).toBe(false)
    }
  })
})

describe('claims', () => {
  test('are read from the payload of each profile', () => {
    for (const profile of PI_PROFILES) {
      const claims = {
        userId: PI_FIXTURE.userId, daemonId: PI_FIXTURE.daemonId, agentId: PI_FIXTURE.agentId,
        spawnAttemptId: PI_FIXTURE.spawnAttemptId, workspaceId: PI_FIXTURE.workspaceId, projectId: PI_FIXTURE.projectId, profile,
      }
      expect(parsePiGovernedClaims(piCredentialPayload(profile))).toEqual(claims)
      expect(readUnverifiedPiGovernedClaims(unsignedPiCredential(piCredentialPayload(profile)))).toEqual(claims)
    }
  })

  test('text outside ASCII survives the encoding', () => {
    const payload = piCredentialPayload('reviewer')
    payload[0] = 'kullanıcı-🙂'
    expect(readUnverifiedPiGovernedClaims(unsignedPiCredential(payload))?.userId).toBe('kullanıcı-🙂')
  })

  test('every field is required text of 1 to 512 characters', () => {
    for (let index = 0; index < 8; index++) {
      for (const value of ['', 'x'.repeat(513), 1, null]) {
        const payload: unknown[] = piCredentialPayload('reviewer')
        payload[index] = value
        expect(parsePiGovernedClaims(payload)).toBeNull()
      }
    }
    expect(parsePiGovernedClaims({ length: 8 })).toBeNull()
  })

  test('a damaged token has none', () => {
    const token = unsignedPiCredential(piCredentialPayload('reviewer'))
    const [prefix, payload, mac] = token.split('.') as [string, string, string]
    for (const bad of [
      undefined, '', 'jpc1.', `jpc2.${payload}.${mac}`, `${prefix}.${payload}`, `${token}.x`, `${prefix}..${mac}`,
      `${prefix}.${payload}.${mac.slice(1)}`, `${prefix}.${payload}=.${mac}`, `${prefix}.${payload.slice(0, -2)}.${mac}`,
      `${prefix}.${'A'.repeat(4096)}.${mac}`, `${token}\n`,
    ]) expect(readUnverifiedPiGovernedClaims(bad)).toBeNull()
  })
})

describe('spawn frame', () => {
  test('one valid frame for each profile', () => {
    for (const profile of PI_PROFILES) expect(piGovernedSpawnRefusal(piSpawnFrame(profile))).toBeUndefined()
  })

  test('the optional fields', () => {
    const frame = piSpawnFrame('reviewer')
    expect(piGovernedSpawnRefusal({ ...frame, piEffort: undefined, sessionId: undefined })).toBeUndefined()
    expect(piGovernedSpawnRefusal({
      ...frame, orchestratorOwned: true, cwd: 'ignored', daemonBindingSetVia: null, repoUrl: 'https://example.invalid/r.git',
    })).toBeUndefined()
    expect(piGovernedSpawnRefusal({ ...frame, systemPrompt: PI_LARGEST_PROMPT })).toBeUndefined()
    expect(new TextEncoder().encode(PI_LARGEST_PROMPT).length).toBe(PI_LIMITS.systemPromptBytes)
  })

  for (const { name, change, refusal } of INVALID_PI_SPAWNS) {
    test(`refused: ${name}`, () => {
      expect(piGovernedSpawnRefusal({ ...piSpawnFrame('reviewer'), ...change })).toBe(refusal as never)
      expect(PI_GOVERNED_LAUNCH_REFUSALS).toContain(refusal as never)
    })
  }

  test('something that is not a frame', () => {
    for (const value of [undefined, null, 'spawn', [], {}]) expect(piGovernedSpawnRefusal(value)).toBe('pi_governed_request_invalid')
  })
})

describe('delivery fixtures', () => {
  test('carry the text that their comments name', () => {
    const text = (data: string): string => new TextDecoder().decode(Uint8Array.from(atob(data), char => char.charCodeAt(0)))
    expect(Object.values(PI_INPUT_FRAMES).map(frame => text(frame.data)))
      .toEqual(['First line\nSecond line: é', 'A message', 'A notice', 'One\nTwo', 'k'])
  })

  test('use only known reasons, and the roster entry is governed', () => {
    for (const { delivery } of [PI_VERDICT_FRAMES.refused, PI_VERDICT_FRAMES.ended]) {
      expect(PI_DELIVERY_REASONS).toContain(delivery.reason as never)
    }
    expect(PI_VERDICT_FRAMES.accepted.delivery.reason).toBeUndefined()
    for (const profile of PI_PROFILES) expect(isGovernedPi(piRosterEntry(profile))).toBe(true)
  })
})

describe('control channel', () => {
  test('the limits of the contract', () => {
    expect(PI_LIMITS).toEqual({
      frameBytes: 1_048_576, submitTextBytes: 262_144, systemPromptBytes: 131_072, waitingTexts: 8, dispatchIds: 4096,
      rosterDeliveries: 256, fileResultBytes: 262_144, fileResultLines: 2000, fileRequests: 4,
    })
  })

  for (const link of LINKS) {
    test(`${link}: every type, encoded and decoded, split at every byte position`, () => {
      const frames = PI_CONTROL_STREAMS[link]
      expect(frames.map(frame => frame.t).sort()).toEqual([...PI_CONTROL_LINKS[link]].sort())
      const bytes = controlStreamBytes(frames)
      const encoder = new PiControlEncoder(link)
      const encoded = frames.map(({ v: _v, seq: _seq, ...body }) => encoder.encode(body as never))
      const decoder = new PiControlDecoder(link)
      expect(encoded.flatMap(chunk => decoder.push(chunk).frames)).toEqual([...frames])

      for (let at = 0; at <= bytes.length; at++) {
        const split = new PiControlDecoder(link)
        const first = split.push(bytes.subarray(0, at))
        const second = split.push(bytes.subarray(at))
        expect(first.error ?? second.error).toBeUndefined()
        expect([...first.frames, ...second.frames]).toEqual([...frames])
        expect(split.end()).toBeUndefined()
      }
    })
  }

  test('one byte at a time', () => {
    const decoder = new PiControlDecoder('daemonToSupervisor')
    const bytes = controlStreamBytes(PI_CONTROL_STREAMS.daemonToSupervisor)
    expect([...bytes].flatMap(byte => decoder.push(Uint8Array.of(byte)).frames)).toEqual([...PI_CONTROL_STREAMS.daemonToSupervisor])
  })

  for (const { name, bytes, frames, error } of INVALID_CONTROL_STREAMS) {
    test(`fatal: ${name}, split at every byte position`, () => {
      const good = controlBytes('{"v":1,"seq":1,"t":"stop"}')
      for (let at = 0; at <= bytes.length; at++) {
        const decoder = new PiControlDecoder('daemonToSupervisor')
        const first = decoder.push(bytes.subarray(0, at))
        const second = decoder.push(bytes.subarray(at))
        expect(first.frames.length + (first.error ? 0 : second.frames.length)).toBe(frames)
        expect(second.error).toBe(error as never)
        // The stream stays dead, whatever follows.
        expect(decoder.push(good)).toEqual({ frames: [], error: error as never })
        expect(decoder.end()).toBe(error as never)
      }
    })
  }

  test('a truncated frame is fatal when the connection closes, at every cut', () => {
    const whole = TRUNCATED_CONTROL_STREAM
    const firstFrame = controlBytes('{"v":1,"seq":1,"t":"stop"}').length
    for (let cut = 0; cut <= whole.length; cut++) {
      const decoder = new PiControlDecoder('daemonToSupervisor')
      const { frames, error } = decoder.push(whole.subarray(0, cut))
      expect(error).toBeUndefined()
      expect(frames).toHaveLength(cut >= firstFrame ? 1 : 0)
      expect(decoder.end()).toBe(cut === 0 || cut === firstFrame ? undefined : 'truncated')
    }
  })

  test('unknown fields are ignored', () => {
    const { frames, error } = new PiControlDecoder('daemonToSupervisor').push(controlBytes('{"v":1,"seq":1,"t":"stop","later":true}'))
    expect(error).toBeUndefined()
    expect(frames.map(frame => frame.t)).toEqual(['stop'])
  })

  test('each known field has its type', () => {
    for (const link of LINKS) {
      for (const frame of PI_CONTROL_STREAMS[link]) {
        for (const key of Object.keys(frame).filter(name => !['v', 'seq', 't'].includes(name))) {
          const { error } = new PiControlDecoder(link).push(controlBytes(JSON.stringify({ ...frame, seq: 1, [key]: [{}] })))
          expect([frame.t, key, error]).toEqual([frame.t, key, 'fields_invalid'])
        }
      }
    }
  })

  test('a frame of exactly 1 MiB passes, one byte more is not sent and uses no number', () => {
    const encoder = new PiControlEncoder('daemonToSupervisor')
    const overhead = encoder.encode({ t: 'rules', digest: 'd', text: '' }).length - 4
    const largest = encoder.encode({ t: 'rules', digest: 'd', text: 'x'.repeat(PI_LIMITS.frameBytes - overhead) })
    expect(largest.length).toBe(4 + PI_LIMITS.frameBytes)
    expect(() => encoder.encode({ t: 'rules', digest: 'd', text: 'x'.repeat(PI_LIMITS.frameBytes - overhead + 1) })).toThrow(PiControlFrameError)
    const decoder = new PiControlDecoder('daemonToSupervisor')
    decoder.push(controlBytes('{"v":1,"seq":1,"t":"stop"}'))
    expect(decoder.push(largest).frames).toHaveLength(1)
    expect(decoder.push(encoder.encode({ t: 'stop' })).frames).toEqual([{ v: 1, seq: 3, t: 'stop' }])
  })

  test('an allowed text of control characters can still be too large for a frame', () => {
    const submit = (text: string) => new PiControlEncoder('daemonToSupervisor')
      .encode({ t: 'submit', dispatchId: PI_FIXTURE.dispatchId, kind: 'brief', text, sha256: 'b'.repeat(64) })
    expect(() => submit('\u001b'.repeat(PI_LIMITS.submitTextBytes))).toThrow(PiControlFrameError)
    expect(submit('\n'.repeat(PI_LIMITS.submitTextBytes)).length).toBeLessThan(PI_LIMITS.frameBytes)
  })
})
