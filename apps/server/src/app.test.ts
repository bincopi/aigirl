import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createApp } from './app'
import { OpenAICompatibleRuntime } from './chat/openai'
import { openDatabase } from './db/database'
import { MemoryExtractor } from './memory/extractor'
import { CharacterHub } from './runtime'
import { SpeechService } from './speech/service'

import { findCharacter } from '@aigirl/shared'

import type { CharacterCard, CompactResponse, ConversationContext } from '@aigirl/shared'
import type { ContextCompactorLike } from './context/compactor'
import type { AppRuntime, CharacterHubLike } from './runtime'

const temporaryDirectories: string[] = []
const databases: DatabaseSync[] = []

function emptyContext(): ConversationContext {
  return {
    summary: '',
    coveredMessageIds: [],
    version: 0,
    estimatedTokens: 0,
    updatedAt: 0,
  }
}

function createTestCompactor(): ContextCompactorLike {
  return {
    inspect: () => ({
      shouldCompact: false,
      estimatedTokens: 0,
      compactableCount: 0,
    }),
    compact: async (input): Promise<CompactResponse> => ({
      context: input.context ?? emptyContext(),
      compacted: false,
      compactedCount: 0,
      factsSaved: 0,
    }),
  }
}

function createTestExtractor(): MemoryExtractor {
  return {
    extract: async () => 0,
  } as unknown as MemoryExtractor
}

/**
 * Tests never reach the network, so speech is pointed at Edge with no Azure
 * credentials. Nothing in the suite synthesizes; the health endpoint only
 * reads the availability flag.
 */
function createTestSpeech() {
  return new SpeechService({
    provider: 'edge',
    defaultVoice: 'zh-CN-XiaoxiaoNeural',
    azureKey: undefined,
    azureRegion: undefined,
  })
}

/**
 * A hub backed by the temp database.
 *
 * `overrides` swap the model runtime / compactor / extractor on the resolved
 * bundle, which is how each chat test scripts its turn without having to build
 * every store by hand.
 */
/**
 * A second, throwaway card.
 *
 * The shipped build has one card; multi-character behaviour is exercised here
 * with a card the test owns, so the suite never depends on a local character
 * file that only this machine has.
 */
const SECOND_CHARACTER: CharacterCard = {
  ...findCharacter('mai'),
  id: 'second',
  name: '测试角色',
  nameEn: 'Test',
  tagline: '只用于测试。',
  avatar: { kind: 'tachie', requiresTransparentImage: false },
}

function createTestHub(
  database: DatabaseSync,
  characterId = 'mai',
  overrides: Partial<AppRuntime> = {},
  localCharacters: readonly CharacterCard[] = [],
): CharacterHubLike {
  const hub = new CharacterHub({ database, characterId, localCharacters })
  return {
    defaultCharacter: hub.defaultCharacter,
    availableIds: hub.availableIds,
    list: () => hub.list(),
    resolve: id => ({ ...hub.resolve(id), ...overrides }),
    close: () => hub.close(),
  }
}

async function createTestApp(
  compactor: ContextCompactorLike = createTestCompactor(),
  localCharacters: readonly CharacterCard[] = [],
) {
  const directory = await mkdtemp(join(tmpdir(), 'aigirl-app-'))
  temporaryDirectories.push(directory)
  const database = openDatabase(join(directory, 'memory.db'))
  databases.push(database)
  const hub = createTestHub(database, 'mai', { compactor }, localCharacters)
  const app = createApp({ hub })
  const bundle = hub.resolve('mai')
  return {
    app,
    hub,
    bundle,
    memoryStore: bundle.memoryStore,
    conversationStore: bundle.conversationStore,
    relationshipStore: bundle.relationshipStore,
    lifeEngine: bundle.lifeEngine,
    database,
  }
}

afterEach(async () => {
  for (const database of databases.splice(0))
    database.close()
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('api', () => {
  it('exposes the current simulated life', async () => {
    const { app } = await createTestApp()
    const response = await app.request('/api/v1/life/today')
    expect(response.status).toBe(200)
    const body = await response.json() as {
      date: string
      plan: unknown[]
      context: string
    }
    expect(body.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(body.plan.length).toBeGreaterThan(0)
    expect(body.context).toContain('当前生活')
  })

  it('reports capabilities and character identity', async () => {
    const { app } = await createTestApp()
    const response = await app.request('/api/v1/health')
    const body = await response.json() as {
      ok: boolean
      character: { name: string }
      capabilities: { browserTts: boolean, realtimeVoice: boolean, memoryCandidates: boolean }
      candidateCount: number
    }

    expect(response.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.character.name).toBe('樱岛麻衣')
    expect(body.capabilities.browserTts).toBe(true)
    expect(body.capabilities.realtimeVoice).toBe(false)
    expect(body.capabilities.memoryCandidates).toBe(true)
    expect(body.candidateCount).toBe(0)
  })

  it('reports the initial relationship state', async () => {
    const { app } = await createTestApp()
    const response = await app.request('/api/v1/relationship')
    const body = await response.json() as {
      affinity: number
      stage: string
      stageLabel: string
    }

    expect(response.status).toBe(200)
    expect(body.affinity).toBe(55)
    expect(body.stage).toBe('close')
    expect(body.stageLabel).toBe('亲近')
  })

  it('lists the characters the picker may offer', async () => {
    const { app } = await createTestApp(createTestCompactor(), [SECOND_CHARACTER])
    const response = await app.request('/api/v1/characters')
    const body = await response.json() as {
      characters: Array<{ id: string, name: string, hasArtwork: boolean }>
      defaultId: string
    }

    expect(response.status).toBe(200)
    expect(body.defaultId).toBe('mai')
    expect(body.characters.map(character => character.id)).toEqual(['mai', 'second'])
    expect(body.characters.find(character => character.id === 'second')).toMatchObject({
      name: '测试角色',
      hasArtwork: false,
    })
  })

  it('serves only the built-in card when no local card exists', async () => {
    const { app } = await createTestApp()
    const body = await (await app.request('/api/v1/characters')).json() as {
      characters: Array<{ id: string }>
    }
    expect(body.characters.map(character => character.id)).toEqual(['mai'])
  })

  it('switches character per request through the header', async () => {
    const { app } = await createTestApp(createTestCompactor(), [SECOND_CHARACTER])

    // Default card when the header is absent.
    const mai = await app.request('/api/v1/health')
    expect((await mai.json() as { character: { id: string } }).character.id).toBe('mai')

    // A local card is resolved by its own id.
    const second = await app.request('/api/v1/health', {
      headers: { 'X-Character-Id': 'second' },
    })
    const secondBody = await second.json() as {
      character: { id: string, name: string }
      characters: { defaultId: string, available: string[] }
    }
    expect(secondBody.character).toMatchObject({ id: 'second', name: '测试角色' })
    expect(secondBody.characters.defaultId).toBe('mai')
    expect(secondBody.characters.available).toEqual(['mai', 'second'])

    // A stale/unknown id falls back instead of failing the request.
    const unknown = await app.request('/api/v1/health', {
      headers: { 'X-Character-Id': 'nobody' },
    })
    expect((await unknown.json() as { character: { id: string } }).character.id).toBe('mai')
  })

  it('keeps each character\'s memories apart over HTTP', async () => {
    const { app } = await createTestApp(createTestCompactor(), [SECOND_CHARACTER])

    const create = await app.request('/api/v1/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Character-Id': 'mai' },
      body: JSON.stringify({ type: 'preference', body: '麻衣这边记下的事。' }),
    })
    expect(create.status).toBe(201)

    const secondList = await app.request('/api/v1/memory', {
      headers: { 'X-Character-Id': 'second' },
    })
    const secondBody = await secondList.json() as { entries: unknown[] }
    expect(secondBody.entries).toEqual([])

    const maiList = await app.request('/api/v1/memory', {
      headers: { 'X-Character-Id': 'mai' },
    })
    expect((await maiList.json() as { entries: unknown[] }).entries).toHaveLength(1)
  })

  it('creates, lists, confirms, and deletes memory', async () => {
    const { app } = await createTestApp()
    const create = await app.request('/api/v1/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'preference',
        description: '喜欢雨天',
        body: '对方说下雨的时候反而更容易安静下来。',
        needsConfirmation: true,
      }),
    })
    expect(create.status).toBe(201)
    const created = await create.json() as { entry: { id: string, status: string } }
    expect(created.entry.status).toBe('candidate')

    const all = await app.request('/api/v1/memory')
    const listed = await all.json() as { entries: Array<{ id: string }> }
    expect(listed.entries).toHaveLength(1)

    const confirm = await app.request(`/api/v1/memory/${created.entry.id}/confirm`, { method: 'POST' })
    expect(confirm.status).toBe(200)
    const confirmed = await confirm.json() as { entry: { status: string } }
    expect(confirmed.entry.status).toBe('active')

    const remove = await app.request(`/api/v1/memory/${created.entry.id}`, { method: 'DELETE' })
    expect(remove.status).toBe(200)

    const after = await app.request('/api/v1/memory')
    const afterBody = await after.json() as { entries: unknown[] }
    expect(afterBody.entries).toHaveLength(0)
  })

  it('keeps the realtime endpoint explicitly reserved', async () => {
    const { app } = await createTestApp()
    const realtime = await app.request('/api/v1/realtime')
    expect(realtime.status).toBe(501)
  })

  it('rejects a TTS request without text instead of synthesizing', async () => {
    const { app } = await createTestApp()
    const missing = await app.request('/api/v1/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '' }),
    })
    expect(missing.status).toBe(400)

    // A voice the Edge channel does not carry has to fail before any socket is
    // opened — otherwise it would look like a slow, truncated reply.
    const unknownVoice = await app.request('/api/v1/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '你好', voice: 'zh-CN-XiaoyanNeural' }),
    })
    expect(unknownVoice.status).toBe(400)
    const body = await unknownVoice.json() as { error: { code: string } }
    expect(body.error.code).toBe('VOICE_NOT_AVAILABLE')
  })

  it('returns a compacted context through the manual endpoint', async () => {
    const context: ConversationContext = {
      summary: '较早的对话已经整理。',
      coveredMessageIds: ['m1'],
      version: 1,
      estimatedTokens: 120,
      updatedAt: 1,
    }
    const { app } = await createTestApp({
      inspect: () => ({
        shouldCompact: true,
        estimatedTokens: 120,
        compactableCount: 1,
      }),
      compact: async () => ({
        context,
        compacted: true,
        compactedCount: 1,
        factsSaved: 0,
      }),
    })

    const response = await app.request('/api/v1/compact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ id: 'm1', role: 'user', content: '很久以前说过的话。' }],
        force: true,
      }),
    })
    const body = await response.json() as { context: ConversationContext }

    expect(response.status).toBe(200)
    expect(body.context.summary).toBe('较早的对话已经整理。')
    expect(body.context.coveredMessageIds).toEqual(['m1'])
  })

  it('emits context-summary before a compacted chat reply', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aigirl-chat-context-'))
    temporaryDirectories.push(directory)
    const database = openDatabase(join(directory, 'memory.db'))
    databases.push(database)
    const context: ConversationContext = {
      summary: '用户喜欢无糖乌龙茶。',
      coveredMessageIds: ['m1'],
      version: 1,
      estimatedTokens: 500,
      updatedAt: 1,
    }
    const runtime = {
      async *stream() {
        yield { type: 'text' as const, text: '记得。' }
        yield { type: 'done' as const }
      },
    } as unknown as OpenAICompatibleRuntime
    const compactor: ContextCompactorLike = {
      inspect: () => ({
        shouldCompact: true,
        estimatedTokens: 9000,
        compactableCount: 20,
      }),
      compact: async () => ({
        context,
        compacted: true,
        compactedCount: 20,
        factsSaved: 0,
      }),
    }
    const hub = createTestHub(database, 'mai', { runtime, compactor })
    const app = createApp({ hub })
    const { conversationStore } = hub.resolve('mai')

    const response = await app.request('/api/v1/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'conv-1',
        assistantMessageId: 'assistant-1',
        messages: [{
          id: 'm1',
          role: 'user',
          content: '你还记得吗？',
          createdAt: 1,
        }],
      }),
    })
    const text = await response.text()

    expect(response.status).toBe(200)
    expect(text).toContain('"type":"tool"')
    expect(text).toContain('"type":"context-summary"')
    expect(text).toContain('"type":"text"')
    expect(text).toContain('记得。')
    expect(conversationStore.listRecent('conv-1')).toHaveLength(2)
  })
})

describe('truncated replies', () => {
  it('does not persist a partial assistant turn', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aigirl-truncated-'))
    temporaryDirectories.push(directory)
    const database = openDatabase(join(directory, 'memory.db'))
    databases.push(database)
    let extracted = 0
    const runtime = {
      async *stream() {
        yield { type: 'text' as const, text: '我跟你说' }
        yield { type: 'error' as const, code: 'PROVIDER_ERROR', message: '连接中断' }
        yield { type: 'done' as const, truncated: true }
      },
    } as unknown as OpenAICompatibleRuntime
    const hub = createTestHub(database, 'mai', {
      runtime,
      compactor: createTestCompactor(),
      memoryExtractor: {
        extract: async () => {
          extracted += 1
          return 0
        },
      } as unknown as MemoryExtractor,
    })
    const app = createApp({ hub })
    const { conversationStore } = hub.resolve('mai')

    const response = await app.request('/api/v1/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'conv-truncated',
        assistantMessageId: 'assistant-truncated',
        messages: [{ id: 'u-truncated', role: 'user', content: '你在吗？', createdAt: 1 }],
      }),
    })
    const text = await response.text()

    expect(response.status).toBe(200)
    expect(text).toContain('"type":"done"')
    expect(text).toContain('"truncated":true')
    // The partial text is streamed to the UI ...
    expect(text).toContain('我跟你说')
    // ... but nothing was written as a finished assistant turn.
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(conversationStore.listRecent('conv-truncated').some(message => message.role === 'assistant')).toBe(false)
    expect(extracted).toBe(0)
  })
})

describe('conversation recovery', () => {
  it('returns the latest stored conversation so a wiped browser can restore it', async () => {
    const { app, conversationStore } = await createTestApp()
    conversationStore.ensureConversation('conv-restore', 'mai')
    conversationStore.upsertMessage({
      id: 'm-user',
      conversationId: 'conv-restore',
      role: 'user',
      content: '还记得我吗',
      createdAt: 10,
    })
    conversationStore.upsertMessage({
      id: 'm-assistant',
      conversationId: 'conv-restore',
      role: 'assistant',
      content: '当然记得。',
      createdAt: 11,
    })

    const response = await app.request('/api/v1/conversation')
    const body = await response.json() as {
      conversationId: string | null
      messages: Array<{ id: string, role: string, content: string }>
    }

    expect(response.status).toBe(200)
    expect(body.conversationId).toBe('conv-restore')
    expect(body.messages.map(message => message.id)).toEqual(['m-user', 'm-assistant'])
  })

  it('reports no conversation before the first message', async () => {
    const { app } = await createTestApp()
    const response = await app.request('/api/v1/conversation')
    const body = await response.json() as { conversationId: string | null, messages: unknown[] }
    expect(body.conversationId).toBeNull()
    expect(body.messages).toEqual([])
  })
})

describe('share queue in a chat turn', () => {
  it('offers what she lived through while he was away, then counts the offer', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aigirl-share-chat-'))
    temporaryDirectories.push(directory)
    const database = openDatabase(join(directory, 'memory.db'))
    databases.push(database)

    // A first visit in the morning, then he comes back the next evening: the
    // whole day passed without him.
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-11-25T09:00:00+08:00'))
      createTestHub(database, 'mai').resolve('mai').lifeEngine.advanceTo(new Date())
      vi.setSystemTime(new Date('2026-11-26T20:00:00+08:00'))

      let seenPrompt = ''
      const runtime = {
        async *stream(input: { systemPrompt: string }) {
          seenPrompt = input.systemPrompt
          yield { type: 'text' as const, text: '今天拍了点东西。' }
          yield { type: 'done' as const }
        },
      } as unknown as OpenAICompatibleRuntime
      const hub = createTestHub(database, 'mai', { runtime, compactor: createTestCompactor() })
      const app = createApp({ hub })
      const { conversationStore } = hub.resolve('mai')

      const response = await app.request('/api/v1/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: 'conv-share',
          assistantMessageId: 'assistant-share',
          messages: [{ id: 'u-share', role: 'user', content: '最近怎么样？', createdAt: Date.now() }],
        }),
      })
      await response.text()

      expect(seenPrompt).toContain('这些是你自己这几天的经历')
      expect(seenPrompt).toContain('也可以完全不说')
      // No raw dates: she should say "昨天", not "2026-11-25".
      expect(seenPrompt).not.toMatch(/\d{4}-\d{2}-\d{2}/)

      const row = database.prepare(
        'SELECT SUM(offer_count) AS total FROM life_share_queue',
      ).get() as { total: number | null }
      expect(row.total).toBeGreaterThan(0)
    }
    finally {
      vi.useRealTimers()
    }
  })
})

describe('writing to her while she sleeps', () => {
  it('answers with a fixed notice instead of calling the model', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aigirl-sleep-chat-'))
    temporaryDirectories.push(directory)
    const database = openDatabase(join(directory, 'memory.db'))
    databases.push(database)

    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-11-27T09:00:00+08:00'))
      createTestHub(database, 'mai').resolve('mai').lifeEngine.advanceTo(new Date())

      let modelCalled = false
      const runtime = {
        async *stream() {
          modelCalled = true
          yield { type: 'text' as const, text: '这个不该出现。' }
          yield { type: 'done' as const }
        },
      } as unknown as OpenAICompatibleRuntime
      const hub = createTestHub(database, 'mai', { runtime, compactor: createTestCompactor() })
      const app = createApp({ hub })
      const { conversationStore } = hub.resolve('mai')

      // 03:00 on Saturday is inside the 00:00–08:30 sleep block.
      vi.setSystemTime(new Date('2026-11-28T03:00:00+08:00'))
      const response = await app.request('/api/v1/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: 'conv-sleep',
          assistantMessageId: 'assistant-sleep',
          messages: [{ id: 'u-sleep', role: 'user', content: '睡了吗', createdAt: Date.now() }],
        }),
      })
      const text = await response.text()

      expect(response.status).toBe(200)
      expect(modelCalled).toBe(false)
      expect(text).toContain('麻衣已经睡了')
      expect(text).toContain('08:30')
      expect(text).toContain('"asleep":true')
      // The user's message and the notice are both kept.
      const stored = conversationStore.listRecent('conv-sleep')
      expect(stored.some(message => message.content === '睡了吗')).toBe(true)
      expect(stored.some(message => message.content.includes('麻衣已经睡了'))).toBe(true)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('does call the model once she is up', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aigirl-awake-chat-'))
    temporaryDirectories.push(directory)
    const database = openDatabase(join(directory, 'memory.db'))
    databases.push(database)

    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-11-27T09:00:00+08:00'))
      createTestHub(database, 'mai').resolve('mai').lifeEngine.advanceTo(new Date())

      let modelCalled = false
      const runtime = {
        async *stream() {
          modelCalled = true
          yield { type: 'text' as const, text: '醒了。' }
          yield { type: 'done' as const }
        },
      } as unknown as OpenAICompatibleRuntime
      const hub = createTestHub(database, 'mai', { runtime, compactor: createTestCompactor() })
      const app = createApp({ hub })
      const { conversationStore } = hub.resolve('mai')

      vi.setSystemTime(new Date('2026-11-28T10:00:00+08:00'))
      const response = await app.request('/api/v1/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: 'conv-awake',
          assistantMessageId: 'assistant-awake',
          messages: [{ id: 'u-awake', role: 'user', content: '早', createdAt: Date.now() }],
        }),
      })
      await response.text()

      expect(modelCalled).toBe(true)
    }
    finally {
      vi.useRealTimers()
    }
  })
})

describe('context budget in a chat turn', () => {
  /**
   * Regression: the route used to hand the compactor a base that already
   * contained every history message, and inspect() counted them again. A
   * 300-message conversation with ~9k tokens of history looked like ~15k
   * against a 12k budget, so every single turn triggered a summary.
   */
  it('does not treat the history as extra system-prompt weight', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aigirl-budget-chat-'))
    temporaryDirectories.push(directory)
    const database = openDatabase(join(directory, 'memory.db'))
    databases.push(database)
    let seenBase = -1
    let seenPreview = -1
    const compactor: ContextCompactorLike = {
      inspect: (input) => {
        seenBase = input.basePromptTokens
        const preview = {
          shouldCompact: false,
          estimatedTokens: 0,
          compactableCount: 0,
        }
        seenPreview = preview.estimatedTokens
        return preview
      },
      compact: async () => ({
        context: emptyContext(),
        compacted: false,
        compactedCount: 0,
        factsSaved: 0,
      }),
    }

    const runtime = {
      async *stream() {
        yield { type: 'text' as const, text: '嗯。' }
        yield { type: 'done' as const }
      },
    } as unknown as OpenAICompatibleRuntime

    const hub = createTestHub(database, 'mai', { runtime, compactor })
    const app = createApp({ hub })

    const history = Array.from({ length: 300 }, (_, index) => ({
      id: `m-${index}`,
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `第 ${index} 条消息，内容足够长，用来触发上下文预算。`,
      createdAt: 1_000 + index,
    }))

    const response = await app.request('/api/v1/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: 'conv-budget', messages: history }),
    })
    await response.text()

    // The base is only the system prompt plus framing; message tokens are the
    // compactor's job.
    expect(seenPreview).toBeGreaterThanOrEqual(0)
    expect(seenBase).toBeGreaterThan(500)
    expect(seenBase).toBeLessThan(4_000)
  })
})
