import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

import { openDatabase } from '../db/database'
import { prepareDatabase } from '../db/schema'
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

  it('migrates a v9 database to extraction jobs and pending actions', async () => {
    const { database, store } = await createStore()
    const entry = await store.write({
      type: 'preference',
      description: '喜欢乌龙茶',
      body: '用户喜欢乌龙茶。',
      status: 'active',
      source: 'manual',
    })
    database.exec(`
      DROP TABLE memory_extraction_jobs;
      ALTER TABLE memories DROP COLUMN evidence;
      ALTER TABLE memories DROP COLUMN pending_action;
      PRAGMA user_version = 9;
    `)

    prepareDatabase(database)

    expect(database.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 15 })
    const columns = database.prepare('PRAGMA table_info(memories)').all() as Array<{ name: string }>
    expect(columns.map(column => column.name)).toEqual(expect.arrayContaining(['evidence', 'pending_action', 'event_at', 'due_at', 'temporal_status']))
    expect(database.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_extraction_jobs'",
    ).get()).toMatchObject({ name: 'memory_extraction_jobs' })
    expect(await store.read(entry.id)).toMatchObject({ description: '喜欢乌龙茶' })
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

  it('ranks relevant active memories without reinforcing on search alone', async () => {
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

    expect((await store.read(tea.id))?.accessCount).toBe(0)
    await store.reinforce([tea.id])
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
    expect(matched?.accessCount).toBe(0)
  })

  it('caps stability growth so an event cannot become permanent', async () => {
    const { store } = await createStore()
    const event = await store.write({
      type: 'event',
      level: 2,
      description: '今天下午去法院',
      body: '用户今天下午要去法院提交资料。',
      tags: ['法院', '提交资料'],
      importance: 0.6,
      stability: 60,
    })

    for (let index = 0; index < 120; index += 1) {
      const found = await store.search({ text: '法院那边怎么样了', limit: 5 })
      await store.reinforce(found.map(item => item.memory.id))
    }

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

describe('retrieval relevance', () => {
  /**
   * These cases come from real messages in data/memory.db. A word-list match
   * returned "收拾出租屋" for "你在干嘛" and "去法院咨询" for "要花钱，感觉没必要",
   * because Chinese bigrams collide across unrelated words. Tags are curated for
   * retrieval, so they carry the match; the body alone has to clear a higher bar.
   */
  async function seed() {
    const { store } = await createStore()
    const rows: Array<[Parameters<typeof store.write>[0], string]> = [
      [{
        type: 'event',
        level: 2,
        description: '用户打算收拾出租屋的东西回老家',
        body: '用户打算收拾出租屋的东西回老家。',
        tags: ['回老家', '出租屋', '搬迁'],
        importance: 0.6,
      }, 'move'],
      [{
        type: 'preference',
        level: 2,
        description: '用户整理物品时倾向把一年用不了一次的东西果断扔掉',
        body: '用户整理物品时倾向扔掉没用的东西。',
        tags: ['整理', '断舍离', '生活习惯'],
        importance: 0.6,
      }, 'tidy'],
      [{
        type: 'event',
        level: 2,
        description: '法院告知现在都是网上立案，需改为线上提交资料',
        body: '法院告知现在都是网上立案。',
        tags: ['法院', '网上立案', '提交资料'],
        importance: 0.6,
      }, 'court'],
      [{
        type: 'event',
        level: 2,
        description: '用户决定先去了解人社局AI训练师培训',
        body: '用户打算参加培训。',
        tags: ['培训', 'AI训练师', '人社局', '计划'],
        importance: 0.6,
      }, 'train'],
      [{
        type: 'event',
        level: 2,
        description: '用户打算将助手部署到VPS上',
        body: '用户打算部署到 VPS。',
        tags: ['部署', 'VPS', '技术计划'],
        importance: 0.6,
      }, 'vps'],
    ]
    const ids: Record<string, string> = {}
    for (const [input, key] of rows)
      ids[key] = (await store.write(input)).id
    return { store, ids }
  }

  it('finds a memory by the words a person would actually use', async () => {
    const { store, ids } = await seed()

    const byTag = await store.search({ text: '培训的事定了没', limit: 5 })
    expect(byTag[0]?.memory.id).toBe(ids.train)

    const byPhrase = await store.search({ text: '回老家的事', limit: 5 })
    expect(byPhrase[0]?.memory.id).toBe(ids.move)

    const byName = await store.search({ text: '部署到服务器上', limit: 5 })
    expect(byName[0]?.memory.id).toBe(ids.vps)
  })

  it('does not return a memory just because a bigram collides', async () => {
    const { store } = await seed()

    // 东西 collides with 收拾东西, 干嘛 with nothing meaningful.
    expect(await store.search({ text: '想喝点东西', limit: 5 })).toHaveLength(0)
    expect(await store.search({ text: '你在干嘛', limit: 5 })).toHaveLength(0)
    expect(await store.search({ text: '要花钱，感觉没必要', limit: 5 })).toHaveLength(0)
    expect(await store.search({ text: '晚安', limit: 5 })).toHaveLength(0)
  })

  it('needs more than one shared word to match on the body alone', async () => {
    const { store } = await createStore()
    // "不知道能干嘛" is the real body of a memory the user has; "知道啦" shares
    // exactly one bigram with it and used to surface that memory at 0.40.
    const row = await store.write({
      type: 'event',
      level: 2,
      description: '用户打算收拾出租屋的东西回老家',
      body: '用户表示“不知道能干嘛”，打算收拾出租屋里的东西回老家。',
      tags: ['回老家', '出租屋', '搬迁'],
      importance: 0.6,
    })

    expect(await store.search({ text: '知道啦', limit: 5 })).toHaveLength(0)
    // A question with two real content words still finds it.
    const real = await store.search({ text: '什么时候回老家', limit: 5 })
    expect(real.some(item => item.memory.id === row.id)).toBe(true)
  })

  it('still answers a real question about a tagged topic', async () => {
    const { store, ids } = await seed()
    const results = await store.search({ text: '法院那边怎么样了', limit: 5 })
    expect(results[0]?.memory.id).toBe(ids.court)
  })
})

describe('forgetting and write policy', () => {
  it('purges forgotten plaintext and suppresses re-learning it', async () => {
    const { database, store } = await createStore()
    const entry = await store.write({
      type: 'event',
      description: '用户去法院提交资料',
      body: '用户今天去法院提交资料。',
    })
    await store.write({
      id: entry.id,
      description: '用户去法院提交资料',
      body: '用户今天下午去法院提交资料。',
    })

    expect(await store.forget(entry.id)).toBe(true)
    expect(await store.read(entry.id)).toBeUndefined()
    expect(database.prepare('SELECT COUNT(*) AS count FROM memories').get()).toMatchObject({ count: 0 })
    expect(database.prepare('SELECT COUNT(*) AS count FROM memory_versions').get()).toMatchObject({ count: 0 })
    const suppressions = database.prepare('SELECT * FROM memory_suppressions').all() as Array<Record<string, unknown>>
    expect(suppressions).toHaveLength(1)
    expect(JSON.stringify(suppressions)).not.toContain('法院')
    expect(await store.isSuppressed('用户去法院提交资料', '用户去法院提交资料。')).toBe(true)

    await expect(store.write({
      type: 'event',
      description: '用户去法院提交资料',
      body: '用户去法院提交资料。',
      source: 'extractor',
    })).rejects.toThrow(/已被遗忘或拒绝/)

    // A person deliberately re-adding it by hand restores the fact and
    // removes the suppression fingerprint.
    const restored = await store.write({
      type: 'event',
      description: '用户去法院提交资料',
      body: '用户去法院提交资料。',
      source: 'manual',
      allowSuppressed: true,
    })
    expect(restored.status).toBe('active')
    expect(database.prepare('SELECT COUNT(*) AS count FROM memory_suppressions').get()).toMatchObject({ count: 0 })
  })

  it('purges rejected candidates instead of soft-deleting them', async () => {
    const { database, store } = await createStore()
    const candidate = await store.write({
      type: 'profile',
      description: '用户最近换了工作',
      body: '用户说自己最近换了工作。',
      status: 'candidate',
      needsConfirmation: true,
    })

    expect(await store.reject(candidate.id)).toBe(true)
    expect(await store.list({ status: 'all' })).toEqual([])
    expect(database.prepare('SELECT COUNT(*) AS count FROM memory_versions').get()).toMatchObject({ count: 0 })
    expect(await store.isSuppressed(candidate.description, candidate.body)).toBe(true)
  })

  it('applies the same sensitive policy to tool and manual writes', async () => {
    const { store } = await createStore()
    await expect(store.write({
      type: 'profile',
      description: '联系方式',
      body: '13800138000',
      status: 'active',
      needsConfirmation: false,
      source: 'tool',
    })).rejects.toThrow(/敏感信息/)

    const manual = await store.write({
      type: 'profile',
      description: '联系方式',
      body: '13800138000',
      status: 'active',
      source: 'manual',
    })
    expect(manual).toMatchObject({ status: 'candidate', sensitivity: 'sensitive', needsConfirmation: true })

    const identity = await store.write({
      type: 'identity',
      description: '用户是建筑工程师',
      body: '用户说自己是建筑工程师。',
      confidence: 0.99,
      needsConfirmation: false,
      source: 'tool',
    })
    expect(identity.status).toBe('candidate')
  })

  it('clearing memory also clears suppression fingerprints', async () => {
    const { database, store } = await createStore()
    const entry = await store.write({
      description: '喜欢乌龙茶',
      body: '用户喜欢无糖乌龙茶。',
    })
    await store.forget(entry.id)
    await store.clear()
    expect(database.prepare('SELECT COUNT(*) AS count FROM memory_suppressions').get()).toMatchObject({ count: 0 })
  })
})

describe('character isolation', () => {
  it('keeps one character out of another character\'s memories', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aigirl-isolation-'))
    temporaryDirectories.push(directory)
    const database = openDatabase(join(directory, 'memory.db'))
    databases.push(database)
    const mai = new SqliteMemoryStore(database, { characterId: 'mai' })
    const second = new SqliteMemoryStore(database, { characterId: 'second' })

    const secret = await mai.write({
      type: 'preference',
      description: '用户喜欢无糖乌龙茶',
      body: '用户说累了会喝无糖乌龙茶。',
    })

    expect(await second.read(secret.id)).toBeUndefined()
    expect(await second.list()).toEqual([])
    expect((await second.stats()).total).toBe(0)
    expect((await mai.list()).map(entry => entry.id)).toEqual([secret.id])

    const other = await second.write({
      type: 'event',
      description: '今天在车间验收',
      body: '用户在车间验收设备。',
    })
    // Clearing one character must not touch the other's rows.
    await second.clear()
    expect(await second.list()).toEqual([])
    expect((await mai.list()).map(entry => entry.id)).toEqual([secret.id])
    expect(await mai.read(secret.id)).toBeDefined()
    expect(other.id).not.toBe(secret.id)
  })

  it('refuses to write through an id that belongs to another character', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aigirl-isolation-write-'))
    temporaryDirectories.push(directory)
    const database = openDatabase(join(directory, 'memory.db'))
    databases.push(database)
    const mai = new SqliteMemoryStore(database, { characterId: 'mai' })
    const second = new SqliteMemoryStore(database, { characterId: 'second' })

    const secret = await mai.write({
      type: 'preference',
      description: '用户喜欢无糖乌龙茶',
      body: '用户说累了会喝无糖乌龙茶。',
    })

    // Writing with another character's id used to re-parent the row: the
    // conflict path overwrote character_id, so one card lost the memory and the
    // other gained it. A scoped store must not be able to steal a row.
    await expect(second.write({
      id: secret.id,
      type: 'preference',
      description: '抢过来的记忆',
      body: '这条本不属于这个角色。',
    })).rejects.toThrow(/另一个角色/)

    expect((await mai.list()).map(entry => entry.id)).toEqual([secret.id])
    expect(await second.list()).toEqual([])
    expect(await second.read(secret.id)).toBeUndefined()
  })

  it('files the legacy JSON under 麻衣 even when another character is active', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aigirl-legacy-owner-'))
    temporaryDirectories.push(directory)
    const legacyPath = join(directory, 'memory.json')
    await writeFile(legacyPath, JSON.stringify({
      entries: [{
        id: 'legacy-mai-1',
        description: '旧记忆',
        body: '这条记忆来自旧 JSON。',
        createdAt: 1,
        updatedAt: 2,
      }],
    }))
    const database = openDatabase(join(directory, 'memory.db'))
    databases.push(database)

    // The server boots with the second card selected; the migration must still
    // not hand her the legacy file's pre-split facts.
    const second = new SqliteMemoryStore(database, { legacyJsonPath: legacyPath, characterId: 'second' })
    expect(await second.list()).toEqual([])

    const mai = new SqliteMemoryStore(database, { characterId: 'mai' })
    expect((await mai.list()).map(entry => entry.id)).toEqual(['legacy-mai-1'])
  })
  it('transitions temporal status, follows up, and downweights completed promises', async () => {
    const { store } = await createStore()
    const now = Date.parse('2026-12-13T12:00:00+08:00')
    const day = 86_400_000
    const open = await store.write({
      type: 'promise',
      level: 3,
      description: '明天交房租',
      body: '用户明天要交房租。',
      status: 'active',
      source: 'manual',
      dueAt: now + day,
      temporalStatus: 'scheduled',
      temporalExpression: '明天',
      timezone: 'Asia/Shanghai',
    })
    const done = await store.write({
      type: 'promise',
      level: 3,
      description: '上周交房租',
      body: '用户上周已经交过房租。',
      status: 'active',
      source: 'manual',
      dueAt: now - 7 * day,
      temporalStatus: 'done',
      temporalCompletedAt: now - 7 * day,
    })
    const event = await store.write({
      type: 'event',
      description: '昨天面试',
      body: '用户昨天去面试了。',
      status: 'active',
      source: 'manual',
      eventAt: now - day,
      validFrom: now - day,
      temporalStatus: 'scheduled',
      temporalPrecision: 'day',
    })
    const state = await store.write({
      type: 'state',
      description: '这周出差',
      body: '用户这周在出差。',
      status: 'active',
      source: 'manual',
      validFrom: now - day,
      validUntil: now - 1000,
      temporalStatus: 'scheduled',
    })

    expect((await store.followUps(now)).map(entry => entry.id)).toEqual([open.id])
    expect((await store.read(event.id))?.temporalStatus).toBe('done')
    expect((await store.read(state.id))?.temporalStatus).toBe('expired')

    const results = await store.search({ text: '房租', now, limit: 10, includeWeakMatches: true })
    expect(results[0]?.memory.id).toBe(open.id)
    expect(results.find(item => item.memory.id === done.id)?.score)
      .toBeLessThan(results[0]?.score ?? 0)

    const completed = await store.setTemporalStatus(open.id, 'done', now)
    expect(completed?.temporalStatus).toBe('done')
    expect(await store.followUps(now)).toEqual([])
  })

  it('advances recurring reminders instead of closing the series', async () => {
    const { store } = await createStore()
    const now = Date.parse('2026-12-18T21:00:00+08:00')
    const entry = await store.write({
      type: 'promise',
      description: '每周五复盘',
      body: '用户希望每周五晚上八点复盘。',
      status: 'active',
      source: 'manual',
      dueAt: Date.parse('2026-12-18T20:00:00+08:00'),
      temporalStatus: 'scheduled',
      recurrence: { frequency: 'weekly', interval: 1 },
      timezone: 'Asia/Shanghai',
    })

    expect(await store.refreshTemporalStatuses(now)).toBe(1)
    const advanced = await store.read(entry.id)
    expect(advanced?.temporalStatus).toBe('scheduled')
    expect(advanced?.dueAt).toBe(Date.parse('2026-12-25T20:00:00+08:00'))
  })

})

describe('layered recall and FTS pagination', () => {
  it('finds old memories beyond 500 rows and pages search results', async () => {
    const { store } = await createStore()
    const old = await store.write({
      type: 'identity',
      level: 3,
      description: '用户是幕墙工程师',
      body: '用户做了九年幕墙设计和施工。',
      importance: 0.9,
      source: 'manual',
    })
    for (let index = 0; index < 520; index += 1) {
      await store.write({
        type: 'other',
        description: `日常记录${index}`,
        body: `第${index}条普通日常记录，内容各不相同。`,
        source: 'manual',
      })
    }
    const found = await store.search({ text: '幕墙工程师', limit: 5 })
    expect(found.map(item => item.memory.id)).toContain(old.id)

    const page1 = await store.list({ status: 'all', query: '日常记录', limit: 10, offset: 0 })
    const page2 = await store.list({ status: 'all', query: '日常记录', limit: 10, offset: 10 })
    expect(page1).toHaveLength(10)
    expect(page2).toHaveLength(10)
    expect(new Set([...page1, ...page2].map(entry => entry.id)).size).toBe(20)
    expect(await store.count({ status: 'all', query: '日常记录' })).toBe(520)
  })

  it('does not let unrelated core memories crowd out topic memories', async () => {
    const { store } = await createStore()
    for (let index = 0; index < 6; index += 1) {
      await store.write({
        type: 'identity',
        level: 3,
        description: `核心事实${index}`,
        body: `与当前话题无关的核心事实${index}。`,
        importance: 0.95,
        source: 'manual',
      })
    }
    const topic = await store.write({
      type: 'preference',
      description: '喜欢无糖乌龙茶',
      body: '用户累了会喝无糖乌龙茶。',
      tags: ['乌龙茶'],
      source: 'manual',
    })
    const results = await store.search({ text: '乌龙茶', limit: 4 })
    expect(results[0]?.memory.id).toBe(topic.id)
    expect(results.filter(item => item.layer === 'core').length).toBeLessThanOrEqual(2)
  })

  it('uses recent context for referential questions', async () => {
    const { store } = await createStore()
    const entry = await store.write({
      type: 'event',
      description: '下周二面试',
      body: '用户下周二要去面试新工作。',
      tags: ['面试', '工作'],
      source: 'manual',
    })
    const results = await store.search({
      text: '那件事后来呢',
      contextText: '我下周二有个面试，有点紧张',
      limit: 5,
    })
    expect(results.map(item => item.memory.id)).toContain(entry.id)
  })

  it('shares only opted-in profile facts across characters and expires stale candidates', async () => {
    const { database, store } = await createStore()
    await store.write({
      type: 'profile',
      description: '住在重庆',
      body: '用户住在重庆。',
      shared: true,
      source: 'manual',
    })
    await store.write({
      type: 'preference',
      description: '喜欢乌龙茶',
      body: '用户喜欢乌龙茶。',
      shared: true,
      source: 'manual',
    })
    const other = new SqliteMemoryStore(database, { characterId: 'second' })
    const shared = other.sharedProfileMemories()
    expect(shared.map(entry => entry.description)).toEqual(['住在重庆'])

    const stale = await store.write({
      type: 'other',
      description: '很久没确认的候选',
      body: '一条候选记忆。',
      status: 'candidate',
      source: 'manual',
      createdAt: Date.now() - 31 * 24 * 60 * 60 * 1000,
    })
    expect(stale.status).toBe('candidate')
    const listed = await store.list({ status: 'all', limit: 50 })
    expect(listed.map(entry => entry.id)).not.toContain(stale.id)
  })
})
