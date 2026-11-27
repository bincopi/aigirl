import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

import { openDatabase } from '../db/database'
import { SqliteMemoryStore } from './sqlite-store'

const temporaryDirectories: string[] = []
const databases: DatabaseSync[] = []

async function createStore(options?: { legacyJsonPath?: string }) {
  const directory = await mkdtemp(join(tmpdir(), 'aigirl-sqlite-'))
  temporaryDirectories.push(directory)
  const database = openDatabase(join(directory, 'memory.db'))
  databases.push(database)
  return {
    directory,
    database,
    store: new SqliteMemoryStore(database, options),
  }
}

afterEach(async () => {
  for (const database of databases.splice(0))
    database.close()
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('SqliteMemoryStore', () => {
  it('writes, updates, and persists structured memories', async () => {
    const { directory, database, store } = await createStore()
    const entry = await store.write({
      type: 'preference',
      level: 2,
      description: '喜欢无糖乌龙茶',
      body: '对方说累的时候会喝无糖乌龙茶。',
      confidence: 0.9,
      importance: 0.7,
    })

    expect(entry.status).toBe('active')
    expect(entry.version).toBe(1)
    expect(await store.read(entry.id)).toMatchObject({
      type: 'preference',
      description: '喜欢无糖乌龙茶',
    })

    const updated = await store.write({
      id: entry.id,
      description: '喜欢无糖乌龙茶，尤其是冰的',
      body: '对方说累的时候会喝无糖乌龙茶，通常喝冰的。',
    })
    expect(updated.version).toBe(2)
    expect(updated.description).toContain('冰的')

    const reopenedDb = openDatabase(join(directory, 'memory.db'))
    databases.push(reopenedDb)
    const reopenedStore = new SqliteMemoryStore(reopenedDb)
    expect((await reopenedStore.list())[0]?.description).toContain('冰的')
  })

  it('keeps candidates out of retrieval until confirmed', async () => {
    const { store } = await createStore()
    const candidate = await store.write({
      type: 'identity',
      level: 2,
      description: '最近辞职，时间安排比较自由',
      body: '对方说自己最近辞职，所以不用早起。',
      status: 'candidate',
      confidence: 0.72,
      needsConfirmation: true,
      sensitivity: 'sensitive',
    })

    expect(await store.list()).toHaveLength(0)
    expect((await store.list({ status: 'all' })).some(entry => entry.id === candidate.id)).toBe(true)
    expect((await store.search({ text: '最近辞职' })).some(item => item.memory.id === candidate.id)).toBe(false)

    const confirmed = await store.confirm(candidate.id)
    expect(confirmed?.status).toBe('active')
    expect(confirmed?.needsConfirmation).toBe(false)
    expect((await store.search({ text: '最近辞职' })).some(item => item.memory.id === candidate.id)).toBe(true)
  })

  it('versions corrections and keeps the old memory as corrected', async () => {
    const { store } = await createStore()
    const old = await store.write({
      type: 'preference',
      description: '喜欢玫瑰',
      body: '用户以前喜欢玫瑰。',
    })
    const corrected = await store.correct(old.id, {
      description: '喜欢郁金香',
      body: '用户说自己记错了，喜欢的是郁金香。',
      type: 'preference',
    }, '用户自然语言纠错')

    expect(corrected?.description).toBe('喜欢郁金香')
    expect(corrected?.id).not.toBe(old.id)
    const oldAfter = await store.read(old.id)
    expect(oldAfter?.status).toBe('corrected')
    expect(oldAfter?.supersededBy).toBe(corrected?.id)
  })

  it('ranks relevant active memories and reinforces accessed ones', async () => {
    const { store } = await createStore()
    const tea = await store.write({
      type: 'preference',
      level: 2,
      description: '喜欢无糖乌龙茶',
      body: '对方说累了会喝无糖乌龙茶。',
      importance: 0.7,
    })
    await store.write({
      type: 'event',
      level: 2,
      description: '下周一考试',
      body: '对方下周一有考试。',
      importance: 0.6,
    })

    const results = await store.search({ text: '乌龙茶', limit: 5 })
    expect(results[0]?.memory.id).toBe(tea.id)
    expect(results[0]?.relevance).toBeGreaterThan(0)

    const accessed = await store.read(tea.id)
    expect(accessed?.accessCount).toBe(1)
    expect(accessed?.stability).toBeGreaterThan(30)
  })

  it('does not reinforce memories the query did not match', async () => {
    const { store } = await createStore()
    await store.write({
      type: 'event',
      level: 2,
      description: '下周一考试',
      body: '对方下周一有考试。',
      importance: 0.6,
    })
    const tea = await store.write({
      type: 'preference',
      level: 2,
      description: '喜欢无糖乌龙茶',
      body: '对方说累了会喝无糖乌龙茶。',
      importance: 0.7,
    })

    await store.search({ text: '乌龙茶', limit: 5 })
    const untouched = (await store.list({ status: 'all' })).find(entry => entry.description === '下周一考试')
    expect(untouched?.accessCount).toBe(0)
    expect(untouched?.stability).toBe(30)

    const matched = await store.read(tea.id)
    expect(matched?.accessCount).toBe(1)
  })

  it('caps stability growth so an event cannot become permanent', async () => {
    const { store } = await createStore()
    const event = await store.write({
      type: 'event',
      level: 2,
      description: '今天下午去法院',
      body: '用户今天下午要去法院提交资料。',
      importance: 0.6,
      stability: 60,
    })

    for (let index = 0; index < 120; index += 1)
      await store.search({ text: '法院', limit: 5 })

    const reinforced = await store.read(event.id)
    expect(reinforced?.accessCount).toBe(120)
    // Events decay on a 90-day scale even after heavy retrieval.
    expect(reinforced?.stability).toBeLessThanOrEqual(90)
  })

  it('scores an old event lower than a fresh one with equal relevance', async () => {
    const { store } = await createStore()
    const now = new Date('2026-11-27T12:00:00+08:00').getTime()
    const day = 86_400_000
    await store.write({
      type: 'event',
      level: 2,
      description: '法院提交资料',
      body: '用户去法院提交资料。',
      importance: 0.5,
      stability: 90,
      createdAt: now - 200 * day,
      validFrom: now - 200 * day,
    })
    const fresh = await store.write({
      type: 'event',
      level: 2,
      description: '法院提交资料',
      body: '用户去法院提交资料。',
      importance: 0.5,
      stability: 90,
      createdAt: now - day,
      validFrom: now - day,
    })

    const results = await store.search({ text: '法院 资料', limit: 5, now })
    expect(results[0]?.memory.id).toBe(fresh.id)
  })

  it('migrates the legacy JSON store once', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aigirl-legacy-'))
    temporaryDirectories.push(directory)
    const legacyPath = join(directory, 'memory.json')
    await writeFile(legacyPath, JSON.stringify({
      entries: [{
        id: 'legacy-1',
        description: '旧记忆',
        body: '这条记忆来自旧 JSON。',
        createdAt: 1,
        updatedAt: 2,
      }],
    }))
    const database = openDatabase(join(directory, 'memory.db'))
    databases.push(database)
    const store = new SqliteMemoryStore(database, { legacyJsonPath: legacyPath })

    expect(await store.list()).toHaveLength(1)
    expect((await store.list())[0]?.description).toBe('旧记忆')
    await store.clear()

    const reopenedDb = openDatabase(join(directory, 'memory.db'))
    databases.push(reopenedDb)
    const reopenedStore = new SqliteMemoryStore(reopenedDb, { legacyJsonPath: legacyPath })
    expect(await reopenedStore.list()).toHaveLength(0)
  })
})
