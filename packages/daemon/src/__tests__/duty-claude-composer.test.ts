import { describe, expect, test } from 'bun:test'
import { DutyClaudeComposer, type ComposerContext } from '../events/duty-claude-composer.js'
import { CLAUDE_21316_SANITIZED as frame } from '../__fixtures__/duty-claude-2.1.316-80x24.js'
import { CLAUDE_21316_POSTTURN_SANITIZED as postturn } from '../__fixtures__/duty-claude-2.1.316-postturn-80x24.js'
const context: ComposerContext = { agentId:'a', panelInstanceId:1, spawnAttemptId:'spawn', contextId:'context', cols:80, rows:24, mutationVersion:0 }
const bytes = (s:string) => Buffer.from(s)
const paint = (p:DutyClaudeComposer,c=context) => p.feed(frame,c)

describe('Claude 2.1.316 80x24 captured renderer candidate', () => {
  test('complete sanitized fresh-PTY capture qualifies; incomplete CSI and UTF8 do not', () => {
    const p=new DutyClaudeComposer(context); expect(p.evidence(context)).toBeUndefined()
    for(let i=0;i<frame.length;i++) p.feed(frame.subarray(i,i+1),context)
    expect(p.evidence(context)).toEqual({...context,profile:'claude_2_1_316_80x24_candidate'})
    p.feed(bytes('\x1b[?25l'),context);expect(p.evidence(context)).toBeUndefined();p.feed(bytes('\x1b[?25'),context);expect(p.evidence(context)).toBeUndefined();p.feed(bytes('h'),context);expect(p.evidence(context)).toBeDefined()
    p.feed(Buffer.from([0xe2]),context);expect(p.evidence(context)).toBeUndefined()
  })
  test('post-turn body prompt is historical, not the current composer', () => {
    for (const raw of [frame, postturn]) for (const size of [1,17,raw.length]) {
      const p=new DutyClaudeComposer(context);for(let i=0;i<raw.length;i+=size)p.feed(raw.subarray(i,i+size),context)
      expect(p.evidence(context)).toBeDefined()
    }
    const p=new DutyClaudeComposer(context);paint(p);p.feed(bytes('\x1b[5A\rordinary ❯\x1b[5B\x1b[3G\x1b[?25h'),context);expect(p.evidence(context)).toBeDefined()
  })
  test('draft ending dollar, multiline, body prompt, overlays and wrong cursor never qualify', () => {
    const changes = ['draft $\x1b[3G\x1b[?25h','\x1b[1A\rcontinued\x1b[1B\x1b[3G\x1b[?25h','\x1b[5A\rAllow this tool?\x1b[5B\x1b[3G\x1b[?25h','\x1b[4B\rAllow this tool?\x1b[4A\x1b[3G\x1b[?25h','\x1b[4B\rSelect 1. Yes 2. No\x1b[4A\x1b[3G\x1b[?25h','\x1b[4B\rHow was this response?\x1b[4A\x1b[3G\x1b[?25h','\x1b[5B\r1. Yes\x1b[5A\x1b[3G\x1b[?25h','\x1b[4G\x1b[?25h']
    for (const change of changes) { const p=new DutyClaudeComposer(context);paint(p);p.feed(bytes(change),context);expect(p.evidence(context)).toBeUndefined() }
    const unrendered=new DutyClaudeComposer(context);unrendered.feed(bytes('ordinary ❯'),context);expect(unrendered.evidence(context)).toBeUndefined()
  })
  test('mutation, stale chunks, lone Enter, resize, role and generation invalidate; complete clear and redraw recovers', () => {
    const p=new DutyClaudeComposer(context);paint(p);expect(p.evidence(context)).toBeDefined()
    const next={...context,mutationVersion:1};p.synchronize(next);expect(p.evidence(next)).toBeUndefined();p.feed(bytes('\r'),next);expect(p.evidence(next)).toBeUndefined()
    p.feed(frame,context);expect(p.evidence(context)).toBeUndefined();paint(p,next);expect(p.evidence(next)).toBeUndefined()
    p.feed(bytes('\x1b[2J'),next);paint(p,next);expect(p.evidence(next)).toBeUndefined() // clear does not prove cursor position
    p.feed(bytes('\x1b[2J\x1b[1;1H'),next);paint(p,next);expect(p.evidence(next)).toBeDefined()
    const resized={...next,cols:81};p.synchronize(resized);expect(p.evidence(resized)).toBeUndefined()
    const role={...resized,contextId:'changed'};p.synchronize(role);expect(p.evidence(role)).toBeUndefined()
    const replacement={...role,panelInstanceId:2,spawnAttemptId:'new'};p.synchronize(replacement);expect(p.evidence(replacement)).toBeUndefined()
  })
  test('unknown control, invalid UTF8, capacity and unsupported geometry fail closed', () => {
    for(const suffix of [bytes('\x1b[?1049h'),Buffer.from([0xff]),Buffer.alloc(65537,65)]) {const p=new DutyClaudeComposer(context);paint(p);p.feed(suffix,context);expect(p.evidence(context)).toBeUndefined();p.feed(bytes('\x1b[2J\x1b[1;1H'),context);paint(p);expect(p.evidence(context)).toBeUndefined()}
    for(const cols of [39,79,81,161]) {const c={...context,cols};const p=new DutyClaudeComposer(c);p.feed(frame,c);expect(p.evidence(c)).toBeUndefined()}
  })
  test('bounded chunks can continue beyond the former 64 KiB lifetime limit', () => {
    const p=new DutyClaudeComposer(context);paint(p);const update=bytes('\x1b[?25l\x1b[?25h')
    for(let i=0;i<7000;i++)p.feed(update,context)
    expect(p.evidence(context)).toBeDefined()
  })
})
