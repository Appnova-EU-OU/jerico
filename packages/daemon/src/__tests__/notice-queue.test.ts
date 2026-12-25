import { describe, expect, test } from 'bun:test'
import { NOTICE_NEVER_IDLE_MS, NOTICE_NO_TURN_EVENT_MS, NOTICE_QUIET_MS, NOTICE_REMEMBERED_IDS, NOTICE_TURN_SETTLE_MS, NoticeQueue, type NoticeGate } from '../events/notice-queue.js'

const OPEN: NoticeGate = { draft: false, blocked: false, menu: () => false }

function setup() {
  let at = 1_000_000
  const queue = new NoticeQueue<string>(() => at)
  const add = (id: string, kind = 'worker.done') => queue.add({ id, kind, payload: id })
  /** Writes at most one notice and returns its id, or the hold reason. */
  const pump = (gate: NoticeGate = OPEN): string => {
    const decision = queue.next(gate)
    if (decision.action === 'write') { queue.written(decision.notice); return decision.notice.payload }
    return decision.action === 'hold' ? `hold:${decision.reason}` : 'empty'
  }
  return { queue, add, pump, tick: (ms: number) => { at += ms } }
}

describe('NoticeQueue', () => {
  test('an idle panel gets its notice once', () => {
    const { add, pump, tick } = setup()
    tick(NOTICE_QUIET_MS)
    expect(add('a')).toBe('queued')
    expect(pump()).toBe('a')
    tick(NOTICE_NEVER_IDLE_MS)
    expect(pump()).toBe('empty')
    expect(add('a')).toBe('duplicate')
  })

  test('a read and a normal turn end drop the notice, whichever comes first', () => {
    const { queue, add, pump, tick } = setup()
    add('a'); add('b')
    queue.observe('a'); queue.observe('b'); queue.observe('later')
    tick(NOTICE_QUIET_MS)
    queue.activity()
    expect(pump()).toBe('hold:observed')
    expect(queue.turnEnded().map(n => n.id)).toEqual(['a', 'b'])
    expect(add('later')).toBe('handled')
    tick(NOTICE_NEVER_IDLE_MS)
    expect(pump()).toBe('empty')
  })

  test('a failed turn gives the wake-up back and a later turn end cannot drop it', () => {
    const { queue, add, pump, tick } = setup()
    add('a')
    queue.observe('a')
    tick(10)
    queue.turnFailed()
    tick(10)
    expect(queue.turnEnded()).toEqual([])
    tick(NOTICE_TURN_SETTLE_MS)
    expect(pump()).toBe('a')
  })

  test('a read without any turn event is delivered after 60 s of idle, not before', () => {
    const { queue, add, pump, tick } = setup()
    add('a')
    queue.observe('a')
    tick(NOTICE_NO_TURN_EVENT_MS - 1)
    expect(pump()).toBe('hold:observed')
    tick(1)
    expect(pump()).toBe('a')
  })

  test('a mark that arrives after the turn end settles at once, by age', () => {
    const { queue, add, pump, tick } = setup()
    add('a'); add('b')
    tick(100)
    queue.turnEnded()
    tick(500)
    expect(queue.observe('a', 550)).toMatchObject({ result: 'handled' })   // read before the turn end
    expect(queue.observe('b', 400)).toMatchObject({ result: 'observed' })  // read in a later turn
    expect(pump()).toBe('hold:observed')
    expect(queue.turnEnded().map(n => n.id)).toEqual(['b'])
  })

  test('a late mark from a turn that failed keeps the wake-up', () => {
    const { queue, add, pump, tick } = setup()
    add('a')
    tick(100)
    queue.turnFailed()
    tick(100)
    queue.turnEnded()
    expect(queue.observe('a', 150).result).toBe('interrupted')
    tick(NOTICE_QUIET_MS)
    expect(pump()).toBe('a')
  })

  test('an outcome read in an interrupted turn keeps its wake-up: the next notice overtakes it and its turn ends normally', () => {
    const { queue, add, pump, tick } = setup()
    add('a'); add('b')
    queue.observe('a')                        // then the turn dies without any event
    tick(NOTICE_QUIET_MS)
    expect(pump()).toBe('b')
    tick(5_000)
    expect(queue.turnEnded()).toEqual([])
    tick(NOTICE_QUIET_MS)
    expect(pump()).toBe('a')
  })

  test('submitted input voids the marks of the turn before it, terminal output does not', () => {
    const { queue, add, tick } = setup()
    add('a'); add('b')
    queue.observe('a')
    tick(NOTICE_QUIET_MS * 5)
    queue.activity()                          // output after a silent stretch of the same turn
    queue.observe('b')
    expect(queue.turnEnded().map(n => n.id)).toEqual(['a', 'b'])
    add('c')
    tick(10)
    queue.observe('c')
    tick(10)
    queue.turnStarted()
    tick(10)
    expect(queue.turnEnded()).toEqual([])
    expect(queue.size).toBe(1)
  })

  test('a late mark counts for the turn it was read in, not for a later one', () => {
    const { queue, add, tick } = setup()
    add('ended'); add('interrupted'); add('current')
    tick(100); queue.turnStarted()            // turn 1 at 100, ends at 200
    tick(100); queue.turnEnded()
    tick(100); queue.turnStarted()            // turn 2 at 300, interrupted
    tick(100); queue.turnStarted()            // turn 3 at 400, ends at 500
    tick(100); queue.turnEnded()
    tick(100)                                 // now 600
    expect(queue.observe('ended', 450).result).toBe('handled')
    expect(queue.observe('interrupted', 250).result).toBe('interrupted')
    expect(queue.observe('current', 150).result).toBe('handled')
    expect(queue.size).toBe(1)
  })

  test('a mark older than the remembered turns keeps the wake-up', () => {
    const { queue, add, tick } = setup()
    add('a')
    tick(10)
    for (let i = 0; i < NOTICE_REMEMBERED_IDS; i++) { queue.turnStarted(); tick(1); queue.turnEnded(); tick(1) }
    expect(queue.observe('a', NOTICE_REMEMBERED_IDS * 2 + 5).result).toBe('interrupted')
    expect(queue.size).toBe(1)
  })

  test('five notices, the first turn reads the other four: one write', () => {
    const { queue, add, pump, tick } = setup()
    tick(NOTICE_QUIET_MS)
    for (const id of ['1', '2', '3', '4', '5']) add(id)
    const writes = [pump()]
    tick(20_000)                              // a silent stretch inside the turn
    expect(pump()).toBe('hold:turn')
    for (const id of ['1', '2', '3', '4', '5']) queue.observe(id)
    queue.turnEnded()
    tick(NOTICE_NEVER_IDLE_MS)
    writes.push(pump())
    expect(writes).toEqual(['1', 'empty'])
  })

  test('unread notices follow one per turn, and another work is not held by a read one', () => {
    const { queue, add, pump, tick } = setup()
    tick(NOTICE_QUIET_MS)
    add('1'); add('2')
    expect(pump()).toBe('1')
    queue.activity()
    queue.turnEnded()
    tick(NOTICE_QUIET_MS)
    expect(pump()).toBe('2')
    queue.turnEnded()
    tick(NOTICE_QUIET_MS)
    add('read'); add('other')
    queue.observe('read')
    expect(pump()).toBe('other')
  })

  test('no deadline overrides a draft or a menu', () => {
    const { add, pump, tick } = setup()
    add('a')
    tick(NOTICE_NEVER_IDLE_MS * 10)
    expect(pump({ ...OPEN, draft: true })).toBe('hold:draft')
    expect(pump({ ...OPEN, menu: () => true })).toBe('hold:menu')
    expect(pump({ ...OPEN, blocked: true })).toBe('hold:blocked')
    expect(pump()).toBe('a')
  })

  test('a busy panel is written at 10 minutes, or after a turn end', () => {
    const { queue, add, pump, tick } = setup()
    add('a')
    for (let i = 0; i < 599; i++) { tick(1_000); queue.activity(); expect(pump()).toBe('hold:busy') }
    tick(1_000); queue.activity()
    expect(pump()).toBe('a')

    add('b')
    tick(1_000); queue.activity(); queue.turnEnded()
    for (let i = 0; i < 2; i++) { tick(1_000); queue.activity(); expect(pump()).toBe('hold:busy') }
    tick(1_000); queue.activity()
    expect(pump()).toBe('b')
  })

  test('a long draft does not spend the 10 minutes: the turn the human starts is not interrupted', () => {
    const { queue, add, pump, tick } = setup()
    add('a')
    tick(NOTICE_NEVER_IDLE_MS * 3)
    expect(pump({ ...OPEN, draft: true })).toBe('hold:draft')
    queue.turnStarted()
    expect(pump()).toBe('hold:busy')
    tick(NOTICE_QUIET_MS)
    expect(pump()).toBe('a')
  })

  test('output after a quiet stretch is a new turn, so an old turn end no longer counts as free', () => {
    const { queue, add, pump, tick } = setup()
    queue.turnEnded()
    tick(NOTICE_NEVER_IDLE_MS)
    queue.activity()
    add('a')
    expect(pump()).toBe('hold:busy')
  })

  test('a submitted human message counts as a started turn', () => {
    const { queue, add, pump, tick } = setup()
    tick(NOTICE_QUIET_MS)
    queue.turnEnded()
    tick(NOTICE_QUIET_MS)
    add('a')
    queue.turnStarted()
    expect(pump()).toBe('hold:busy')
  })

  test('the two kinds of one completion are distinct, and a notice without an id is never a duplicate', () => {
    const { queue, add } = setup()
    expect([add('a'), add('a', 'worker.failed')]).toEqual(['queued', 'queued'])
    expect([queue.add({ kind: 'k', payload: 'x' }), queue.add({ kind: 'k', payload: 'x' })]).toEqual(['queued', 'queued'])
  })

  test('remembered ids are bounded and queued notices are never evicted', () => {
    const { queue, add } = setup()
    for (let i = 0; i < NOTICE_REMEMBERED_IDS * 3; i++) { add(`n${i}`); queue.observe(`m${i}`) }
    const inner = queue as unknown as { observed: Map<string, number>; seen: Set<string> }
    expect(inner.observed.size).toBe(NOTICE_REMEMBERED_IDS)
    expect(inner.seen.size).toBe(NOTICE_REMEMBERED_IDS)
    expect(queue.size).toBe(NOTICE_REMEMBERED_IDS * 3)
  })

  test('random schedules: no id twice, no write in a draft, every id written or read before a turn end', () => {
    let seed = 7
    const random = () => { seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff; return seed / 0x7fffffff }
    for (let run = 0; run < 3_000; run++) {
      const { queue, pump, tick, add } = setup()
      const written: string[] = []
      const settled = new Set<string>()
      let open = new Set<string>()
      let ids = 0
      let draft = false
      const step = (): void => {
        const out = pump({ ...OPEN, draft })
        if (/^\d+$/.test(out)) { if (draft) throw new Error('write in draft'); written.push(out); open = new Set() }
      }
      for (let i = 0; i < 60; i++) {
        const r = random()
        if (r < 0.15) add(String(ids++))
        else if (r < 0.3 && ids > 0) { const id = String(Math.floor(random() * ids)); if (queue.observe(id).result === 'observed') open.add(id) }
        else if (r < 0.4) { queue.turnEnded(); for (const id of open) settled.add(id); open = new Set() }
        else if (r < 0.45) { queue.turnFailed(); open = new Set() }
        else if (r < 0.5) { queue.turnStarted(); open = new Set() }
        else if (r < 0.55) draft = !draft
        else if (r < 0.65) queue.activity()
        else tick(Math.floor(random() * 30_000) + 1)
        step()
      }
      draft = false
      for (let i = 0; i < ids + 2; i++) { tick(NOTICE_NEVER_IDLE_MS); step() }
      expect(new Set(written).size).toBe(written.length)
      for (let id = 0; id < ids; id++) expect(written.includes(String(id)) || settled.has(String(id))).toBe(true)
    }
  })
})
