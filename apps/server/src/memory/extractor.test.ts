import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type OpenAI from 'openai'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { openDatabase } from '../db/database'
import { MemoryExtractor } from './extractor'
import { SqliteMemoryStore } from './sqlite-store'
import { SqliteRelationshipStore } from '../relationship/sqlite-store'
import { SqliteMemoryExtractionJobStore } from './extraction-jobs'
import { ModelUsageStore } from '../usage'

const temporaryDirectories: string[] = []
const databases: DatabaseSync[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const database of databases.splice(0))
    database.close()
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function createStore() {
  const directory = await mkdtemp(join(tmpdir(), 'aigirl-extractor-'))
  temporaryDirectories.push(directory)
  const database = openDatabase(join(directory, 'memory.db'))
  databases.push(database)
  return new SqliteMemoryStore(database)
}

async function createDbStore() {
  const directory = await mkdtemp(join(tmpdir(), 'aigirl-extractor-'))
  temporaryDirectories.push(directory)
  const database = openDatabase(join(directory, 'memory.db'))
  databases.push(database)
  return { database, store: new SqliteMemoryStore(database) }
}

function sequenceClient(steps: Array<unknown[] | Error | string>, relationship?: unknown) {
  let calls = 0
  const client = {
    chat: {
      completions: {
        create: async () => {
          const step = steps[Math.min(calls, steps.length - 1)]
          calls += 1
          if (step instanceof Error)
            throw step
          return {
            choices: [{
              message: {
                content: typeof step === 'string'
                  ? step
                  : JSON.stringify({
                      memories: step,
                      relationship: relationship ?? { affinityDelta: 0, reason: '' },
                    }),
              },
            }],
          }
        },
      },
    },
  } as unknown as OpenAI
  return { client, calls: () => calls }
}

function fakeClient(memories: unknown[], relationship?: unknown) {
  return {
    chat: {
      completions: {
        create: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                memories,
                relationship: relationship ?? { affinityDelta: 0, reason: '' },
              }),
            },
          }],
        }),
      },
    },
  } as unknown as OpenAI
}

describe('MemoryExtractor', () => {
  it('saves confident explicit facts as active memories', async () => {
    const store = await createStore()
    const extractor = new MemoryExtractor({
      client: fakeClient([{
        type: 'preference',
        description: '喜欢郁金香',
        body: '用户明确说自己喜欢郁金香。',
        confidence: 0.92,
        importance: 0.7,
        needsConfirmation: false,
        tags: ['花'],
      }]),
      model: 'test-model',
      memoryStore: store,
      enabled: true,
      maxCandidates: 3,
    })

    const saved = await extractor.extract({
      userMessage: { id: 'u1', content: '我喜欢郁金香，尤其是浅粉色的那种。', createdAt: 123456789 },
      assistantMessage: { id: 'a1', content: '记住了。' },
    })

    expect(saved).toBe(1)
    const [entry] = await store.list()
    expect(entry).toMatchObject({
      type: 'preference',
      level: 2,
      status: 'active',
      description: '喜欢郁金香',
      sourceMessageIds: ['u1', 'a1'],
      validFrom: 123456789,
    })
  })

  it('turns uncertain or sensitive life facts into candidates', async () => {
    const store = await createStore()
    const extractor = new MemoryExtractor({
      client: fakeClient([{
        type: 'identity',
        description: '最近辞职，时间安排比较自由',
        body: '用户说自己最近辞职，所以不用早起。',
        confidence: 0.68,
        sensitivity: 'sensitive',
        needsConfirmation: true,
      }]),
      model: 'test-model',
      memoryStore: store,
      enabled: true,
      maxCandidates: 3,
    })

    await extractor.extract({
      userMessage: { id: 'u2', content: '我最近辞职了，所以这段时间都不用早起。' },
      assistantMessage: { id: 'a2', content: '那先好好休息。' },
    })

    expect(await store.list()).toHaveLength(0)
    const [candidate] = await store.list({ status: 'all' })
    expect(candidate?.status).toBe('candidate')
    expect(candidate?.needsConfirmation).toBe(true)
    expect(candidate?.sensitivity).toBe('sensitive')
  })

  it('rejects hard secrets and deduplicates repeated facts', async () => {
    const store = await createStore()
    const extractor = new MemoryExtractor({
      client: fakeClient([{
        type: 'other',
        description: '用户的 API Key',
        body: '密码和 API Key 都不能保存。',
        confidence: 0.95,
      }]),
      model: 'test-model',
      memoryStore: store,
      enabled: true,
      maxCandidates: 3,
    })

    const input = {
      userMessage: { id: 'u3', content: '我的 API Key 是 abc123，这个千万别保存下来。' },
      assistantMessage: { id: 'a3', content: '这个不要记。' },
    }
    await extractor.extract(input)
    expect(await store.list({ status: 'all' })).toHaveLength(0)

    const normalExtractor = new MemoryExtractor({
      client: fakeClient([{
        type: 'event',
        description: '下周一考试',
        body: '用户下周一有考试。',
        confidence: 0.9,
      }]),
      model: 'test-model',
      memoryStore: store,
      enabled: true,
      maxCandidates: 3,
    })
    await normalExtractor.extract({
      userMessage: { id: 'u4', content: '我下周一有一场很重要的资格考试要参加。' },
      assistantMessage: { id: 'a4', content: '别熬太晚。' },
    })
    await normalExtractor.extract({
      userMessage: { id: 'u5', content: '我下周一有一场很重要的资格考试要参加。' },
      assistantMessage: { id: 'a5', content: '知道了。' },
    })
    expect(await store.list()).toHaveLength(1)
  })

  it('does not re-extract a rejected fact', async () => {
    const store = await createStore()
    const candidate = await store.write({
      type: 'event',
      description: '用户去法院提交资料',
      body: '用户今天去法院提交资料。',
      status: 'candidate',
      needsConfirmation: true,
    })
    await store.reject(candidate.id)

    const extractor = new MemoryExtractor({
      client: fakeClient([{
        type: 'event',
        description: '用户去法院提交资料',
        body: '用户去法院提交资料。',
        confidence: 0.95,
      }]),
      model: 'test-model',
      memoryStore: store,
      enabled: true,
      maxCandidates: 3,
    })
    const saved = await extractor.extract({
      userMessage: { id: 'u-rejected', content: '我今天去法院提交资料了，路上花了不少时间。' },
      assistantMessage: { id: 'a-rejected', content: '辛苦了。' },
    })

    expect(saved).toBe(0)
    expect(await store.list({ status: 'all' })).toEqual([])
  })

  it('updates a changed fact and retires the old version with evidence', async () => {
    const store = await createStore()
    const old = await store.write({
      type: 'profile',
      description: '住在北京',
      body: '用户住在北京。',
      status: 'active',
      source: 'manual',
    })
    const extractor = new MemoryExtractor({
      client: fakeClient([{
        action: 'update',
        targetMemoryId: old.id,
        evidence: '我已经搬到上海了',
        evidenceSourceMessageId: 'u-move',
        reason: '居住地发生变化',
        type: 'profile',
        description: '住在上海',
        body: '用户已经搬到上海居住。',
        confidence: 0.95,
        needsConfirmation: false,
      }]),
      model: 'test-model',
      memoryStore: store,
      enabled: true,
      maxCandidates: 3,
    })

    const saved = await extractor.extract({
      userMessage: { id: 'u-move', content: '我已经搬到上海了，昨天刚安顿下来。', createdAt: 2000 },
      assistantMessage: { id: 'a-move', content: '新城市慢慢适应。' },
    })

    expect(saved).toBe(1)
    // Profile facts are review-prone, so the replacement waits as a candidate
    // and the old address remains the current fact until confirmation.
    expect((await store.list()).map(entry => entry.id)).toEqual([old.id])
    const candidate = (await store.list({ status: 'candidate' }))[0]
    expect(candidate).toMatchObject({
      description: '住在上海',
      evidence: '我已经搬到上海了',
      sourceMessageIds: ['u-move', 'a-move'],
      pendingAction: { action: 'update', targetMemoryId: old.id },
    })
    await store.confirm(candidate!.id)
    const active = await store.list()
    expect(active).toHaveLength(1)
    expect(active[0]?.id).toBe(candidate!.id)
    const history = await store.list({ status: 'all' })
    expect(history.find(entry => entry.id === old.id)).toMatchObject({
      status: 'superseded',
      supersededBy: active[0]?.id,
      validUntil: 2000,
    })
  })

  it('keeps the old fact active while a conflict candidate waits, then replaces it on confirm', async () => {
    const store = await createStore()
    const old = await store.write({
      type: 'preference',
      description: '喜欢喝茶',
      body: '用户喜欢喝茶。',
      status: 'active',
      source: 'manual',
    })
    const extractor = new MemoryExtractor({
      client: fakeClient([{
        action: 'conflict',
        targetMemoryId: old.id,
        evidence: '最近只喝咖啡',
        evidenceSourceMessageId: 'u-coffee',
        reason: '不确定是临时变化还是偏好改变',
        type: 'preference',
        description: '咖啡成了日常饮品',
        body: '用户说最近日常只喝咖啡，暂时不再喝茶。',
        confidence: 0.8,
        needsConfirmation: false,
      }]),
      model: 'test-model',
      memoryStore: store,
      enabled: true,
      maxCandidates: 3,
    })

    await extractor.extract({
      userMessage: { id: 'u-coffee', content: '我最近只喝咖啡了，茶先放一放，过段时间再说。' },
      assistantMessage: { id: 'a-coffee', content: '口味变了呀。' },
    })

    expect((await store.list()).map(entry => entry.id)).toEqual([old.id])
    const candidate = (await store.list({ status: 'candidate' }))[0]
    expect(candidate).toMatchObject({
      status: 'candidate',
      evidence: '最近只喝咖啡',
      pendingAction: {
        action: 'conflict',
        targetMemoryId: old.id,
        relatedMemoryIds: [],
      },
    })

    await store.confirm(candidate!.id)
    expect((await store.list()).map(entry => entry.id)).toEqual([candidate!.id])
    expect((await store.list({ status: 'all' })).find(entry => entry.id === old.id)?.status)
      .toBe('superseded')
  })

  it('merges duplicate memories into one current fact', async () => {
    const store = await createStore()
    const first = await store.write({
      type: 'event',
      description: '参加 AI 训练师培训',
      body: '用户参加 AI 训练师培训。',
      status: 'active',
      source: 'manual',
    })
    const second = await store.write({
      type: 'event',
      description: '在上 AI 培训课',
      body: '用户最近在上 AI 培训课。',
      status: 'active',
      source: 'manual',
    })
    const extractor = new MemoryExtractor({
      client: fakeClient([{
        action: 'merge',
        targetMemoryId: first.id,
        relatedMemoryIds: [second.id],
        evidence: '就是同一个培训',
        evidenceSourceMessageId: 'u-merge',
        reason: '两条记忆指的是同一个培训',
        type: 'event',
        description: '参加 AI 训练师培训',
        body: '用户正在参加 AI 训练师培训。',
        confidence: 0.95,
      }]),
      model: 'test-model',
      memoryStore: store,
      enabled: true,
      maxCandidates: 3,
    })

    await extractor.extract({
      userMessage: { id: 'u-merge', content: '我说的培训课就是同一个培训，没有第二个。' },
      assistantMessage: { id: 'a-merge', content: '明白了。' },
    })

    const active = await store.list()
    expect(active).toHaveLength(1)
    const all = await store.list({ status: 'all' })
    expect(all.find(entry => entry.id === first.id)?.status).toBe('superseded')
    expect(all.find(entry => entry.id === second.id)?.status).toBe('superseded')
  })

  it('turns an unlabelled change against a similar old fact into a conflict candidate', async () => {
    const store = await createStore()
    const old = await store.write({
      type: 'profile',
      description: '住在北京',
      body: '用户住在北京。',
      status: 'active',
      source: 'manual',
    })
    const extractor = new MemoryExtractor({
      client: fakeClient([{
        action: 'create',
        type: 'profile',
        description: '现在住在上海',
        body: '用户现在住在上海。',
        confidence: 0.95,
      }]),
      model: 'test-model',
      memoryStore: store,
      enabled: true,
      maxCandidates: 3,
    })

    await extractor.extract({
      userMessage: { id: 'u-fallback', content: '我现在住在上海了，通勤比以前方便。' },
      assistantMessage: { id: 'a-fallback', content: '那挺好。' },
    })

    expect((await store.list()).map(entry => entry.id)).toEqual([old.id])
    const candidate = (await store.list({ status: 'candidate' }))[0]
    expect(candidate?.pendingAction).toMatchObject({
      action: 'conflict',
      targetMemoryId: old.id,
    })
  })

  it('persists extraction jobs, retries failures, and does not repeat effects', async () => {
    const { database, store } = await createDbStore()
    const relationshipStore = new SqliteRelationshipStore(database)
    const sequence = sequenceClient([
      new Error('provider unavailable'),
      'not json',
      [{
        action: 'create',
        evidence: '我喜欢郁金香',
        evidenceSourceMessageId: 'u-job',
        type: 'preference',
        description: '喜欢郁金香',
        body: '用户喜欢郁金香。',
        confidence: 0.95,
      }],
    ], { affinityDelta: 1, reason: '自然分享' })
    const extractor = new MemoryExtractor({
      client: sequence.client,
      model: 'test-model',
      memoryStore: store,
      enabled: true,
      maxCandidates: 3,
      relationshipStore,
      characterId: 'mai',
      database,
      retryBaseDelayMs: 1000,
    })
    const input = {
      userMessage: { id: 'u-job', content: '我喜欢郁金香，尤其是浅粉色的那种。' },
      assistantMessage: { id: 'a-job', content: '记住了。' },
    }

    expect(await extractor.extract(input)).toBe(0)
    let job = database.prepare('SELECT * FROM memory_extraction_jobs').get() as {
      status: string
      attempts: number
      payload_json: string | null
    }
    expect(job).toMatchObject({ status: 'pending', attempts: 1 })
    expect(job.payload_json).toContain('郁金香')

    database.prepare('UPDATE memory_extraction_jobs SET next_attempt_at = 0').run()
    await extractor.drain()
    job = database.prepare('SELECT * FROM memory_extraction_jobs').get() as typeof job
    expect(job).toMatchObject({ status: 'pending', attempts: 2 })

    database.prepare('UPDATE memory_extraction_jobs SET next_attempt_at = 0').run()
    await extractor.drain()
    job = database.prepare('SELECT * FROM memory_extraction_jobs').get() as typeof job
    expect(job).toMatchObject({ status: 'completed', attempts: 3, payload_json: null })
    expect(await store.list()).toHaveLength(1)
    expect(relationshipStore.get('mai').affinity).toBe(56)

    // Same turn again: idempotency receipt short-circuits model + effects.
    expect(await extractor.extract(input)).toBe(1)
    expect(sequence.calls()).toBe(3)
    expect(await store.list()).toHaveLength(1)
    expect(relationshipStore.get('mai').affinity).toBe(56)
    extractor.close()
  })

  it('recovers a queued job after restart and replays a saved result without the model', async () => {
    const { database, store } = await createDbStore()
    const input = {
      userMessage: { id: 'u-restart', content: '我下周要去杭州出差三天，行程已经定下来了。' },
      assistantMessage: { id: 'a-restart', content: '路上注意休息。' },
    }
    const beforeRestart = new MemoryExtractor({
      model: 'test-model',
      memoryStore: store,
      enabled: true,
      maxCandidates: 3,
      characterId: 'mai',
      database,
    })
    const queued = beforeRestart.enqueue(input)
    beforeRestart.close()
    expect(queued?.status).toBe('pending')

    const jobs = new SqliteMemoryExtractionJobStore(database, 'mai')
    const claimed = jobs.claimDue(Date.now() + 1000)
    expect(claimed?.id).toBe(queued?.id)
    jobs.saveResult(claimed!.id, {
      memories: [{
        action: 'create',
        evidence: '下周要去杭州出差',
        evidenceSourceMessageId: 'u-restart',
        type: 'event',
        description: '下周去杭州出差',
        body: '用户下周要去杭州出差三天。',
        confidence: 0.95,
      }],
      relationship: { affinityDelta: 0, reason: '' },
    })
    // Simulate the process dying after the model result was saved.
    database.prepare('UPDATE memory_extraction_jobs SET lease_until = 0').run()

    const sequence = sequenceClient([new Error('model must not be called again')])
    const afterRestart = new MemoryExtractor({
      client: sequence.client,
      model: 'test-model',
      memoryStore: store,
      enabled: true,
      maxCandidates: 3,
      characterId: 'mai',
      database,
    })
    await afterRestart.drain()
    expect(sequence.calls()).toBe(0)
    expect(await store.list()).toHaveLength(1)
    expect(jobs.get(queued!.id)).toMatchObject({ status: 'completed', savedCount: 1 })
    afterRestart.close()
  })

  it('applies a bounded relationship delta from the same post-turn analysis', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aigirl-relationship-extract-'))
    temporaryDirectories.push(directory)
    const database = openDatabase(join(directory, 'memory.db'))
    databases.push(database)
    const memoryStore = new SqliteMemoryStore(database)
    const relationshipStore = new SqliteRelationshipStore(database)
    const extractor = new MemoryExtractor({
      client: fakeClient([], {
        affinityDelta: 2,
        reason: '用户分享了重要情绪',
      }),
      model: 'test-model',
      memoryStore,
      enabled: true,
      maxCandidates: 3,
      relationshipStore,
      characterId: 'mai',
    })

    await extractor.extract({
      userMessage: { id: 'u6', content: '今天下班回来的路上，其实有点难过。' },
      assistantMessage: { id: 'a6', content: '那就先别急着说没事。' },
    })

    expect(relationshipStore.get('mai').affinity).toBe(57)
    expect(relationshipStore.get('mai').lastReason).toContain('重要情绪')
  })
})

describe('shouldExtract', () => {
  it('skips small talk turns', async () => {
    const { shouldExtract } = await import('./extractor')
    expect(shouldExtract({
      userMessage: { id: 'u', content: '嗯嗯' },
      assistantMessage: { id: 'a', content: '好' },
    })).toBe(false)
    expect(shouldExtract({
      userMessage: { id: 'u', content: '晚安' },
      assistantMessage: { id: 'a', content: '晚安，早点睡。' },
    })).toBe(false)
  })

  it('extracts a substantive message on its own', async () => {
    const { shouldExtract } = await import('./extractor')
    expect(shouldExtract({
      userMessage: { id: 'u', content: '我下周三要去新公司报到，有点紧张。' },
      assistantMessage: { id: 'a', content: '紧张很正常。' },
    })).toBe(true)
  })

  it('batches a short reply only when recent turns carry context', async () => {
    const { shouldExtract } = await import('./extractor')
    const short = {
      userMessage: { id: 'u', content: '对啊' },
      assistantMessage: { id: 'a', content: '嗯。' },
    }
    expect(shouldExtract(short)).toBe(false)
    expect(shouldExtract({
      ...short,
      recent: [
        { id: 'p1', role: 'user' as const, content: '我这周末可能要搬家，东西挺多的，房东那边也一直在催。' },
        { id: 'p2', role: 'assistant' as const, content: '需要帮忙就早点说。' },
      ],
    })).toBe(true)
  })
  it('records event, historical, and reminder times from relative wording', async () => {
    const store = await createStore()
    const reference = Date.parse('2026-12-13T21:54:00+08:00')
    // Pin "now" to the message time: listing refreshes temporal statuses
    // against the real clock, so after 2026-12-15 the interview would
    // (correctly) read as done and this test would rot with the calendar.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(reference)
    const extractor = new MemoryExtractor({
      client: fakeClient([
        {
          action: 'create',
          evidence: '我下周二面试',
          evidenceSourceMessageId: 'u-time',
          type: 'event',
          description: '下周二面试',
          body: '用户下周二要面试。',
          confidence: 0.95,
          needsConfirmation: false,
          // Deliberately wrong model date: deterministic parsing must win.
          eventAt: '2026-12-20T09:00:00+08:00',
          temporalExpression: '下周二',
        },
        {
          action: 'create',
          evidence: '我去年搬家了',
          evidenceSourceMessageId: 'u-time',
          type: 'profile',
          description: '去年搬过家',
          body: '用户去年搬家了。',
          confidence: 0.95,
          needsConfirmation: false,
        },
        {
          action: 'create',
          evidence: '明天提醒我交房租',
          evidenceSourceMessageId: 'u-time',
          type: 'promise',
          description: '提醒交房租',
          body: '用户希望明天被提醒交房租。',
          confidence: 0.95,
          needsConfirmation: false,
        },
      ]),
      model: 'test-model',
      memoryStore: store,
      enabled: true,
      maxCandidates: 3,
    })

    await extractor.extract({
      userMessage: {
        id: 'u-time',
        content: '我下周二面试，我去年搬家了，明天提醒我交房租。',
        createdAt: reference,
      },
      assistantMessage: { id: 'a-time', content: '记下了。' },
    })

    const all = await store.list({ status: 'all', limit: 20 })
    const interview = all.find(entry => entry.type === 'event')
    expect(interview?.eventAt).toBe(Date.parse('2026-12-15T09:00:00+08:00'))
    expect(interview).toMatchObject({
      temporalStatus: 'scheduled',
      temporalExpression: '下周二',
      timezone: 'Asia/Shanghai',
    })
    const moved = all.find(entry => entry.description === '去年搬过家')
    expect(moved?.validFrom).toBe(Date.parse('2025-01-01T00:00:00+08:00'))
    expect(moved?.temporalPrecision).toBe('year')
    const reminder = all.find(entry => entry.type === 'promise')
    expect(reminder?.dueAt).toBe(Date.parse('2026-12-14T09:00:00+08:00'))
    expect(reminder).toMatchObject({
      status: 'active',
      temporalStatus: 'scheduled',
      temporalExpression: '明天',
    })
  })

})

describe('batched extraction and usage', () => {
  it('waits for a batch, then uses one model call for several turns', async () => {
    const { database, store } = await createDbStore()
    let calls = 0
    const client = {
      chat: { completions: { create: async () => {
        calls += 1
        return {
          choices: [{ message: { content: JSON.stringify({
            results: [0, 1, 2].map(index => ({
              index,
              memories: [{
                action: 'create',
                evidence: `第${index}轮的事实内容足够长`,
                type: 'preference',
                description: ['喜欢乌龙茶','周末去爬山','正在学吉他'][index],
                body: ['用户喜欢无糖乌龙茶。','用户周末喜欢去爬山。','用户正在学习弹吉他。'][index],
                confidence: 0.9,
                needsConfirmation: false,
              }],
              relationship: { affinityDelta: 0, reason: '' },
            })),
          }) } }],
          usage: { prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020 },
        }
      } } },
    } as unknown as OpenAI
    const usageStore = new ModelUsageStore(database, 'mai')
    const extractor = new MemoryExtractor({
      client,
      model: 'cheap-model',
      memoryStore: store,
      enabled: true,
      maxCandidates: 3,
      characterId: 'mai',
      database,
      batchSize: 3,
      idleMs: 60_000,
      usageStore,
    })
    for (let index = 0; index < 2; index += 1) {
      await extractor.extract({
        userMessage: { id: `u-batch-${index}`, content: `第${index}轮的事实内容足够长，值得保留。` },
        assistantMessage: { id: `a-batch-${index}`, content: '好的。' },
      })
    }
    expect(calls).toBe(0)
    await extractor.extract({
      userMessage: { id: 'u-batch-2', content: '第2轮的事实内容足够长，值得保留。' },
      assistantMessage: { id: 'a-batch-2', content: '好的。' },
    })
    expect(calls).toBe(1)
    expect(await store.list({ status: 'all', limit: 20 })).toHaveLength(3)
    const usage = usageStore.summary(30)
    expect(usage[0]).toMatchObject({
      kind: 'extraction',
      model: 'cheap-model',
      calls: 1,
      promptTokens: 900,
      totalTokens: 1020,
    })
    extractor.close()
  })
})
