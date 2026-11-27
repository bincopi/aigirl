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
})
