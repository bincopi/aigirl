import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type OpenAI from 'openai'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

import type { ChatHistoryMessage } from '@aigirl/shared'

import { openDatabase } from '../db/database'
import { SqliteMemoryStore } from '../memory/sqlite-store'
import { OpenAIContextCompactor } from './compactor'
import { parseSummaryPayload } from './summary'

const temporaryDirectories: string[] = []
const databases: DatabaseSync[] = []

afterEach(async () => {
  for (const database of databases.splice(0))
    database.close()
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

function makeMessages(count: number): ChatHistoryMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `msg-${index}`,
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `第 ${index} 条消息，内容足够长，用来触发上下文预算。`,
    createdAt: index,
  }))
}

async function createStore() {
  const directory = await mkdtemp(join(tmpdir(), 'aigirl-context-'))
  temporaryDirectories.push(directory)
  const database = openDatabase(join(directory, 'memory.db'))
  databases.push(database)
  return new SqliteMemoryStore(database)
}

function createFakeClient(payload: unknown, calls: { count: number }) {
  return {
    chat: {
      completions: {
        create: async () => {
          calls.count += 1
          return {
            choices: [{
              message: {
                content: JSON.stringify(payload),
              },
            }],
          }
        },
      },
    },
  } as unknown as OpenAI
}

describe('OpenAIContextCompactor', () => {
  it('summarizes older messages and keeps the recent window exact', async () => {
    const memoryStore = await createStore()
    const calls = { count: 0 }
    const compactor = new OpenAIContextCompactor({
      client: createFakeClient({
        summary: '用户最近在准备考试，情绪有些疲惫。',
        facts: [{
          description: '用户最近在准备考试',
          body: '用户提到最近在准备考试，压力比较大。',
        }],
        openThreads: ['考试结束后想一起庆祝'],
        relationshipState: '关系亲密，用户愿意向麻衣倾诉压力。',
      }, calls),
      defaultModel: 'test-model',
      memoryStore,
      autoCompact: true,
      budgetTokens: 100,
      targetTokens: 50,
      keepRecentMessages: 12,
      summaryMaxTokens: 600,
    })

    const messages = makeMessages(30)
    const inspected = compactor.inspect({
      messages,
      basePromptTokens: 20,
    })
    expect(inspected.shouldCompact).toBe(true)
    expect(inspected.compactableCount).toBe(18)

    const result = await compactor.compact({
      messages,
      basePromptTokens: 20,
    })

    expect(result.compacted).toBe(true)
    expect(result.compactedCount).toBe(18)
    expect(result.context.coveredMessageIds).toHaveLength(18)
    expect(result.context.summary).toContain('准备考试')
    expect(result.context.summary).toContain('未完成的话题')
    expect(result.factsSaved).toBe(1)

    const memories = await memoryStore.list({ status: 'all' })
    expect(memories).toHaveLength(1)
    expect(memories[0]?.description).toBe('用户最近在准备考试')
    expect(memories[0]?.status).toBe('candidate')
    expect(calls.count).toBe(1)

    const second = compactor.inspect({
      messages,
      context: result.context,
      basePromptTokens: 20,
    })
    expect(second.compactableCount).toBe(0)
    expect(second.shouldCompact).toBe(false)
  })

  it('does not save sensitive facts', async () => {
    const memoryStore = await createStore()
    const calls = { count: 0 }
    const compactor = new OpenAIContextCompactor({
      client: createFakeClient({
        summary: '聊了一些日常。',
        facts: [{
          description: '用户的 API Key',
          body: '用户说了一串口令，API Key 也不要保存。',
        }],
        openThreads: [],
        relationshipState: '',
      }, calls),
      defaultModel: 'test-model',
      memoryStore,
      autoCompact: true,
      budgetTokens: 50,
      targetTokens: 20,
      keepRecentMessages: 2,
      summaryMaxTokens: 600,
    })

    const result = await compactor.compact({
      messages: makeMessages(8),
      basePromptTokens: 20,
    })
    expect(result.compacted).toBe(true)
    expect(result.factsSaved).toBe(0)
    expect(await memoryStore.list()).toHaveLength(0)
  })

  it('keeps the old summary when the provider fails', async () => {
    const memoryStore = await createStore()
    const failingClient = {
      chat: {
        completions: {
          create: async () => {
            throw new Error('provider unavailable')
          },
        },
      },
    } as unknown as OpenAI
    const compactor = new OpenAIContextCompactor({
      client: failingClient,
      defaultModel: 'test-model',
      memoryStore,
      autoCompact: true,
      budgetTokens: 50,
      targetTokens: 20,
      keepRecentMessages: 2,
      summaryMaxTokens: 600,
    })

    const result = await compactor.compact({
      messages: makeMessages(8),
      basePromptTokens: 20,
    })
    expect(result.compacted).toBe(false)
    expect(result.warning).toContain('上下文整理失败')
    expect(result.context.summary).toBe('')
  })
})

describe('parseSummaryPayload', () => {
  it('accepts fenced JSON', () => {
    const parsed = parseSummaryPayload('```json\n{"summary":"摘要","facts":[],"openThreads":[],"relationshipState":""}\n```')
    expect(parsed.summary).toBe('摘要')
  })
})
