import { afterEach, describe, expect, it } from 'vitest'

import { estimateTokens } from '@aigirl/shared'

import { openDatabase } from '../db/database'
import { LifeEngine } from './engine'
import { generateDayPlan } from './planner'

const databases: ReturnType<typeof openDatabase>[] = []

function createEngine() {
  const database = openDatabase(':memory:')
  databases.push(database)
  return { database, engine: new LifeEngine(database, 'mai') }
}

afterEach(() => {
  for (const database of databases.splice(0))
    database.close()
})

describe('life planner', () => {
  it('generates the same plan for the same character, date and seed version', () => {
    const first = generateDayPlan({ characterId: 'mai', date: '2026-11-27', seedVersion: 1 })
    const second = generateDayPlan({ characterId: 'mai', date: '2026-11-27', seedVersion: 1 })
    const nextVersion = generateDayPlan({ characterId: 'mai', date: '2026-11-27', seedVersion: 2 })

    expect(first.blocks).toEqual(second.blocks)
    expect(first.events).toEqual(second.events)
    expect(first.seed).toBe(second.seed)
    expect(nextVersion.seed).not.toBe(first.seed)
    expect(first.blocks.length).toBeGreaterThan(4)
  })

  it('keeps blocks ordered and non-overlapping', () => {
    const plan = generateDayPlan({ characterId: 'mai', date: '2026-11-27', seedVersion: 1 })
    const blocks = plan.blocks
    for (let index = 1; index < blocks.length; index += 1) {
      const previous = blocks[index - 1]
      const current = blocks[index]
      if (!previous || !current)
        continue
      expect(current.startAt).toBeGreaterThanOrEqual(previous.endAt)
    }
  })
})

describe('life engine', () => {
  it('catches up across offline days and is idempotent', () => {
    const { database, engine } = createEngine()
    engine.advanceTo(new Date('2026-11-24T09:00:00+08:00'))
    engine.advanceTo(new Date('2026-11-27T10:00:00+08:00'))

    const dayCount = database.prepare('SELECT COUNT(*) AS count FROM life_days').get() as { count: number }
    const eventCount = database.prepare('SELECT COUNT(*) AS count FROM life_events').get() as { count: number }
    expect(dayCount.count).toBe(4)
    expect(eventCount.count).toBeGreaterThan(0)

    const snapshot = engine.getToday(new Date('2026-11-27T10:00:00+08:00'))
    expect(snapshot.date).toBe('2026-11-27')
    expect(snapshot.plan.length).toBeGreaterThan(0)
    expect(snapshot.context).toContain('当前生活')

    engine.advanceTo(new Date('2026-11-27T10:00:00+08:00'))
    const dayCountAgain = database.prepare('SELECT COUNT(*) AS count FROM life_days').get() as { count: number }
    const eventCountAgain = database.prepare('SELECT COUNT(*) AS count FROM life_events').get() as { count: number }
    expect(dayCountAgain.count).toBe(dayCount.count)
    expect(eventCountAgain.count).toBe(eventCount.count)
  })

  it('does not expose an outcome before the event has ended', () => {
    const { database, engine } = createEngine()
    const morning = engine.getToday(new Date('2026-11-27T10:00:00+08:00'))
    const outcome = (database.prepare(`
      SELECT outcome FROM life_events
      WHERE character_id = 'mai' AND date = '2026-11-27' AND kind = 'work'
    `).get() as { outcome: string }).outcome
    expect(morning.recentEvents.every(event => event.status === 'resolved')).toBe(true)
    expect(morning.context).not.toContain(outcome)

    const afternoon = engine.getToday(new Date('2026-11-27T18:00:00+08:00'))
    expect(afternoon.recentEvents.some(event => event.kind === 'work')).toBe(true)
    expect(afternoon.context).toContain(outcome)
    expect(estimateTokens(afternoon.context)).toBeLessThan(400)
  })

  it('remembers the last few days after a long offline gap', () => {
    const { engine } = createEngine()
    // First visit, then come back four days later: the middle days are caught up.
    engine.advanceTo(new Date('2026-11-23T09:00:00+08:00'))
    const snapshot = engine.getToday(new Date('2026-11-27T10:00:00+08:00'))

    expect(snapshot.pastDays?.length).toBeGreaterThan(0)
    expect(snapshot.pastDays?.[0]?.date).toBe('2026-11-26')
    expect(snapshot.context).toContain('这几天')
    expect(snapshot.context).toContain('昨天')
    // Still within the injected-life budget.
    expect(estimateTokens(snapshot.context)).toBeLessThan(470)
  })

  it('does not let energy and stress ratchet to their limits over weeks', () => {
    const { engine } = createEngine()
    const start = Date.parse('2026-11-02T00:00:00+08:00')
    for (let day = 0; day < 28; day += 1) {
      const at = new Date(start + (day * 24 + 23) * 3600_000 + 59 * 60_000)
      engine.advanceTo(at)
      const state = engine.getToday(at).state

      // Every weekday schedules two work events; before block recovery existed
      // nothing could undo that drain, so energy hit 0 and stayed there.
      expect(state.energy).toBeGreaterThan(10)
      expect(state.energy).toBeLessThanOrEqual(100)
      expect(state.stress).toBeLessThanOrEqual(100)
      expect(state.focus).toBeGreaterThan(0)
    }
  })

  it('brings energy and focus back toward the middle instead of pinning', () => {
    const { engine } = createEngine()
    const start = Date.parse('2026-11-02T00:00:00+08:00')
    const samples: number[] = []
    for (let day = 0; day < 28; day += 1) {
      const at = new Date(start + (day * 24 + 23) * 3600_000 + 59 * 60_000)
      engine.advanceTo(at)
      samples.push(engine.getToday(at).state.focus)
    }
    const lastWeek = samples.slice(-7)
    const spread = Math.max(...lastWeek) - Math.min(...lastWeek)
    // A monotonic drain would leave zero spread and a pinned floor.
    expect(spread).toBeGreaterThan(3)
    expect(Math.min(...lastWeek)).toBeGreaterThan(20)
  })

  it('gives her ordinary days, not only work', () => {
    const { database, engine } = createEngine()
    const start = Date.parse('2026-11-02T00:00:00+08:00')
    for (let day = 0; day < 14; day += 1) {
      engine.advanceTo(new Date(start + (day * 24 + 23) * 3600_000 + 59 * 60_000))
    }
    const kinds = (database.prepare(`
      SELECT kind, COUNT(*) AS count FROM life_events GROUP BY kind
    `).all() as Array<{ kind: string, count: number }>)
      .filter(row => row.count > 0)
      .map(row => row.kind)

    expect(kinds).toContain('work')
    // Without everyday events the only non-work kinds were social/personal.
    expect(kinds).toContain('routine')
    expect(kinds).toContain('meal')
    expect(kinds.length).toBeGreaterThanOrEqual(5)
  })

  it('treats the night as sleep, not as something to answer from', () => {
    const { engine } = createEngine()
    engine.advanceTo(new Date('2026-11-27T09:00:00+08:00'))

    // Saturday's sleep block is the authored night: 00:00–08:30. This is the
    // window the "she is asleep" reply is built on.
    expect(engine.sleepWindow(new Date('2026-11-28T00:30:00+08:00')).asleep).toBe(true)
    expect(engine.sleepWindow(new Date('2026-11-28T03:00:00+08:00')).asleep).toBe(true)
    expect(engine.sleepWindow(new Date('2026-11-28T08:00:00+08:00')).asleep).toBe(true)
    // Waking up is fair game.
    expect(engine.sleepWindow(new Date('2026-11-28T09:30:00+08:00')).asleep).toBe(false)
    expect(engine.sleepWindow(new Date('2026-11-28T14:00:00+08:00')).asleep).toBe(false)
  })

  it('reports when she will wake up', () => {
    const { engine } = createEngine()
    engine.advanceTo(new Date('2026-11-27T09:00:00+08:00'))
    const window = engine.sleepWindow(new Date('2026-11-28T03:00:00+08:00'))
    expect(window.asleep).toBe(true)
    expect(window.wakeAt).toBe(Date.parse('2026-11-28T08:30:00+08:00'))
  })
})

describe('custom life templates', () => {
  // A card kept out of the repository brings its own day plan; the engine must
  // draw from it instead of the built-in actress day.
  const office = {
    weekday: [
      { kind: 'sleep' as const, title: '睡眠', start: [0, 0] as const, end: [7, 0] as const },
      { kind: 'work' as const, title: '工作', start: [9, 0] as const, end: [12, 0] as const },
      { kind: 'meal' as const, title: '午饭、午休', start: [12, 0] as const, end: [13, 30] as const },
      { kind: 'work' as const, title: '工作', start: [13, 30] as const, end: [17, 30] as const },
    ],
    friday: [],
    saturday: [
      { kind: 'sleep' as const, title: '睡眠', start: [0, 0] as const, end: [9, 0] as const },
    ],
    sunday: [],
    workVariants: [{ title: '写月汇报', location: '办公室', thread: '月汇报' }],
    personalPlaces: ['家里'],
    workOutcomes: [],
    socialOutcomes: [],
    personalOutcomes: [],
    routineOutcomes: [],
    mealOutcomes: [],
    restOutcomes: [],
    freeOutcomes: [],
    workEventTitle: (variant: { title: string }) => `${variant.title}结束`,
    workEventSummary: (variant: { title: string }) => `今天在忙${variant.title}。`,
  }

  it('builds the day from the card template, not the actress preset', () => {
    const plan = generateDayPlan({
      characterId: 'second',
      date: '2026-11-30',
      seedVersion: 1,
      template: office,
    })
    expect(plan.blocks.some(block => block.title.includes('午休'))).toBe(true)
    expect(plan.blocks.some(block => block.kind === 'work')).toBe(true)
    expect(plan.events.some(event => /新剧|试镜|围读/.test(event.title))).toBe(false)
    expect(plan.templateId.startsWith('custom:')).toBe(true)
  })

  it('falls back to the actress day when a card names a preset nobody provides', () => {
    const plan = generateDayPlan({ characterId: 'second', date: '2026-11-30', seedVersion: 1, preset: 'office' })
    expect(plan.templateId.startsWith('office:')).toBe(true)
    // The public build has no office template; the actress day is used instead.
    expect(plan.blocks.length).toBeGreaterThan(4)
  })
})
