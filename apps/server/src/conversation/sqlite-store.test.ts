import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

import { openDatabase } from '../db/database'
import { SqliteConversationStore } from './sqlite-store'

const directories: string[] = []
const databases: DatabaseSync[] = []

afterEach(async () => {
  for (const database of databases.splice(0))
    database.close()
  await Promise.all(directories.splice(0).map(directory =>
    rm(directory, { recursive: true, force: true })))
})

async function openStore(): Promise<SqliteConversationStore> {
  const directory = await mkdtemp(join(tmpdir(), 'aigirl-history-'))
  directories.push(directory)
  const database = openDatabase(join(directory, 'memory.db'))
  databases.push(database)
  return new SqliteConversationStore(database as never)
}

describe('history pagination, search, date jump, favorites', () => {
  it('pages beyond 300 messages, searches, jumps by date, and favorites', async () => {
    const store = await openStore()
    store.ensureConversation('c1', 'mai')
    const base = Date.parse('2026-01-01T09:00:00+08:00')
    for (let index = 0; index < 350; index += 1) {
      store.upsertMessage({
        id: `m-${index}`,
        conversationId: 'c1',
        role: index % 2 ? 'assistant' : 'user',
        content: index === 7 ? '我们聊过下周二面试的事' : `日常消息 ${index}`,
        createdAt: base + index * 60_000,
      })
    }

    const latest = store.pageMessages('mai', { limit: 100 })
    expect(latest.total).toBe(350)
    expect(latest.messages[0]?.id).toBe('m-250')
    expect(latest.nextCursor).toBeTruthy()

    const older = store.pageMessages('mai', { limit: 100, before: latest.nextCursor ?? undefined })
    expect(older.messages[0]?.id).toBe('m-150')
    const oldest = store.pageMessages('mai', { limit: 100, before: older.nextCursor ?? undefined })
    expect(oldest.messages[0]?.id).toBe('m-50')
    const first = store.pageMessages('mai', { limit: 100, before: oldest.nextCursor ?? undefined })
    expect(first.messages[0]?.id).toBe('m-0')
    expect(first.nextCursor).toBeNull()

    const found = store.pageMessages('mai', { query: '面试' })
    expect(found.messages.map(message => message.id)).toEqual(['m-7'])

    const jumped = store.pageMessages('mai', { fromAt: base + 10 * 60_000, limit: 5 })
    expect(jumped.messages.map(message => message.id))
      .toEqual(['m-10', 'm-11', 'm-12', 'm-13', 'm-14'])

    expect(store.setFavorite('mai', 'm-7', true)).toBe(true)
    expect(store.setFavorite('other', 'm-7', true)).toBe(false)
    const favorites = store.pageMessages('mai', { favoriteOnly: true })
    expect(favorites.messages[0]?.favorite).toBe(true)

    const conversations = store.listConversations('mai')
    expect(conversations[0]?.messageCount).toBe(350)
  })

  it('round-trips the rolling context summary', async () => {
    const store = await openStore()
    store.saveContext('mai', 'c1', {
      summary: '摘要内容',
      coveredMessageIds: ['m-1'],
      version: 2,
      estimatedTokens: 100,
      updatedAt: 123,
    })
    expect(store.loadContext('mai')?.summary).toBe('摘要内容')
    // Older write must not overwrite newer summary.
    store.saveContext('mai', 'c1', {
      summary: '旧摘要',
      coveredMessageIds: [],
      version: 1,
      estimatedTokens: 10,
      updatedAt: 100,
    })
    expect(store.loadContext('mai')?.summary).toBe('摘要内容')
  })

  it('deletes a single message with its FTS row', async () => {
    const store = await openStore()
    store.ensureConversation('c1', 'mai')
    store.upsertMessage({
      id: 'm-1', conversationId: 'c1', role: 'user',
      content: '要删掉的面试消息', createdAt: 1000,
    })
    expect(store.deleteMessage('other', 'm-1').deleted).toBe(false)
    expect(store.deleteMessage('mai', 'm-1').deleted).toBe(true)
    expect(store.pageMessages('mai', { query: '面试' }).messages).toEqual([])
  })
})
