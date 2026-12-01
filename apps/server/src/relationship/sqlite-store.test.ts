import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

import { openDatabase } from '../db/database'
import { SqliteRelationshipStore } from './sqlite-store'

const temporaryDirectories: string[] = []
const databases: DatabaseSync[] = []

afterEach(async () => {
  for (const database of databases.splice(0))
    database.close()
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function createStore() {
  const directory = await mkdtemp(join(tmpdir(), 'aigirl-relationship-'))
  temporaryDirectories.push(directory)
  const database = openDatabase(join(directory, 'memory.db'))
  databases.push(database)
  return new SqliteRelationshipStore(database)
}

describe('SqliteRelationshipStore', () => {
  it('starts close at 55 and applies evidence-based deltas', async () => {
    const store = await createStore()
    const initial = store.get('mai')
    expect(initial.affinity).toBe(55)
    expect(initial.stage).toBe('close')
    expect(initial.stageLabel).toBe('亲近')

    const updated = store.applyDelta('mai', 2, '用户分享了重要情绪')
    expect(updated.affinity).toBe(57)
    expect(updated.lastDelta).toBe(2)
    expect(updated.lastReason).toContain('重要情绪')
  })

  it('caps daily changes and clamps affinity', async () => {
    const store = await createStore()
    const now = new Date('2026-11-25T12:00:00+08:00').getTime()
    for (let index = 0; index < 6; index += 1)
      store.applyDelta('mai', 3, '重复事件', now + index)

    expect(store.get('mai').affinity).toBe(65)
    expect(store.get('mai').stage).toBe('lover')

    for (let index = 0; index < 7; index += 1)
      store.applyDelta('mai', -3, '重复负面事件', now + 1000 + index)
    expect(store.get('mai').affinity).toBe(45)
  })

  it('records each real shift, newest first, and skips no-ops', async () => {
    const store = await createStore()
    const now = new Date('2026-11-25T12:00:00+08:00').getTime()

    expect(store.recentShifts('mai')).toEqual([])

    store.applyDelta('mai', 2, '用户分享了重要情绪', now)
    store.applyDelta('mai', -1, '回得有点敷衍', now + 1000)
    // The daily cap is ±10; after the two shifts above the daily total is 1, so
    // three more +3 requests land exactly on the cap and the last two are no-ops.
    for (let index = 0; index < 5; index += 1)
      store.applyDelta('mai', 3, '重复夸奖', now + 2000 + index)

    const shifts = store.recentShifts('mai', 6)
    expect(shifts).toHaveLength(5)
    expect(shifts.at(-1)?.reason).toBe('用户分享了重要情绪')
    expect(shifts.at(-1)?.delta).toBe(2)
    expect(shifts.at(-1)?.affinityAfter).toBe(57)
    expect(shifts[0]?.occurredAt).toBeGreaterThan(shifts.at(-1)?.occurredAt ?? 0)
    // Every logged shift actually moved the score.
    expect(shifts.every(shift => shift.delta !== 0)).toBe(true)
  })

  it('bounds recentShifts by the requested limit', async () => {
    const store = await createStore()
    const now = new Date('2026-11-25T12:00:00+08:00').getTime()
    for (let index = 0; index < 3; index += 1)
      store.applyDelta('mai', 1, `互动 ${index}`, now + index * 1000)

    expect(store.recentShifts('mai', 2)).toHaveLength(2)
  })
})

describe('per-character stage wording', () => {
  it('uses the card initial affinity and labels without touching the defaults', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aigirl-relationship-label-'))
    temporaryDirectories.push(directory)
    const database = openDatabase(join(directory, 'memory.db'))
    databases.push(database)
    const store = new SqliteRelationshipStore(database, {
      initialAffinity: 42,
      labels: { close: '聊得来', lover: '有点越界' },
    })

    const initial = store.get('second')
    expect(initial.affinity).toBe(42)
    expect(initial.stage).toBe('close')
    expect(initial.stageLabel).toBe('聊得来')

    const defaultStore = new SqliteRelationshipStore(database)
    expect(defaultStore.get('mai').stageLabel).toBe('亲近')
  })
})
