import { afterEach, describe, expect, it } from 'vitest'

import { openDatabase } from '../db/database'
import { LifeEngine } from './engine'
import { formatShareContext } from './share'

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

function pendingCount(engine: LifeEngine, now: Date): number {
  return engine.getPendingShares(now).length
}

describe('share queue', () => {
  it('only queues events that ended while the user was away', () => {
    const { database, engine } = createEngine()
    // First visit at 9am: nothing has happened yet, nothing to share.
    engine.advanceTo(new Date('2026-11-25T09:00:00+08:00'))
    expect(pendingCount(engine, new Date('2026-11-25T09:00:00+08:00'))).toBe(0)

    // Coming back 40 minutes later is not an absence: the morning block was
    // still in progress and nothing was missed.
    expect(pendingCount(engine, new Date('2026-11-25T09:40:00+08:00'))).toBe(0)

    // A nine-hour gap is a real absence — the work blocks ended while he was
    // gone, so they get queued. They are not offered yet: the same day's slice
    // already carries them under "最近", and the prompt must not repeat itself.
    engine.getPendingShares(new Date('2026-11-25T18:00:00+08:00'))
    expect(engine.getPendingShares(new Date('2026-11-25T18:00:00+08:00'))).toEqual([])
    const queued = database.prepare('SELECT kind FROM life_share_queue').all() as Array<{ kind: string }>
    expect(queued.some(row => row.kind === 'work')).toBe(true)
  })

  it('offers what happened during an offline gap, newest important first', () => {
    const { engine } = createEngine()
    engine.advanceTo(new Date('2026-11-25T09:00:00+08:00'))
    const pending = engine.getPendingShares(new Date('2026-11-27T20:00:00+08:00'))

    expect(pending.length).toBeGreaterThan(0)
    expect(pending.length).toBeLessThanOrEqual(2)
    // Yesterday and before: today's happenings are already in the life slice.
    expect(pending.every(item => item.date < '2026-11-27')).toBe(true)
    // Sleep and meals are noise and must never be queued.
    expect(pending.every(item => !['sleep', 'routine', 'meal', 'rest'].includes(item.kind))).toBe(true)
    // Ordered by importance, then recency.
    for (let index = 1; index < pending.length; index += 1)
      expect(pending[index - 1]!.importance).toBeGreaterThanOrEqual(pending[index]!.importance)
  })

  it('gives an item two chances, then drops it, and expires it after a few days', () => {
    const { engine } = createEngine()
    engine.advanceTo(new Date('2026-11-25T09:00:00+08:00'))
    const visit = new Date('2026-11-27T20:00:00+08:00')

    const first = engine.getPendingShares(visit)
    expect(first.length).toBeGreaterThan(0)
    const old = new Set(first.map(item => item.eventId))
    const target = first[0]!

    // Offered once: it may come back if it still fits next turn.
    engine.markSharesOffered([target.eventId])
    const second = engine.getPendingShares(visit)
    expect(second.find(item => item.eventId === target.eventId)?.offerCount).toBe(1)

    // Offered twice: it is done and never offered again.
    engine.markSharesOffered([target.eventId])
    expect(engine.getPendingShares(visit).find(item => item.eventId === target.eventId)).toBeUndefined()

    // Two days later those same items have aged out. New events from the gap
    // may legitimately be queued; the old ones must not come back.
    const later = new Date('2026-11-29T20:00:00+08:00')
    expect(engine.getPendingShares(later).some(item => old.has(item.eventId))).toBe(false)
  })

  it('does not hand the model a score, a timestamp or a list to recite', () => {
    const { engine } = createEngine()
    engine.advanceTo(new Date('2026-11-25T09:00:00+08:00'))
    const now = new Date('2026-11-27T20:00:00+08:00')
    const text = formatShareContext({ items: engine.getPendingShares(now), now })

    expect(text).toContain('这些是你自己这几天的经历')
    expect(text).toContain('也可以完全不说')
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(text).not.toMatch(/好感度|\/100/)
  })

  it('says nothing when there is nothing to say', () => {
    expect(formatShareContext({ items: [], now: new Date('2026-11-27T20:00:00+08:00') })).toBe('')
  })
})
