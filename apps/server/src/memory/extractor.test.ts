import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type OpenAI from 'openai'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

import { openDatabase } from '../db/database'
import { MemoryExtractor } from './extractor'
import { SqliteMemoryStore } from './sqlite-store'
import { SqliteRelationshipStore } from '../relationship/sqlite-store'

const temporaryDirectories: string[] = []
const databases: DatabaseSync[] = []

afterEach(async () => {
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
})
