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
})
