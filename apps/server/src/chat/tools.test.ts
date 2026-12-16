import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

import { openDatabase } from '../db/database'
import { SqliteMemoryStore } from '../memory/sqlite-store'
import { createMemoryTools, executeMemoryTool, MemoryAliasRegistry } from './tools'

const temporaryDirectories: string[] = []
const databases: DatabaseSync[] = []

afterEach(async () => {
  for (const database of databases.splice(0))
    database.close()
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function createStore() {
  const directory = await mkdtemp(join(tmpdir(), 'aigirl-tools-'))
  temporaryDirectories.push(directory)
  const database = openDatabase(join(directory, 'memory.db'))
  databases.push(database)
  return new SqliteMemoryStore(database)
}

describe('memory tools', () => {
  it('cannot bypass sensitive or confirmation policy', async () => {
    const store = await createStore()

    const secret = await executeMemoryTool(store, 'write_memory', JSON.stringify({
      entries: [{
        id: null,
        description: '联系方式',
        body: '13800138000',
        type: 'profile',
        confidence: 0.99,
        needs_confirmation: false,
      }],
    }))
    expect(secret).toContain('保存失败')
    expect(await store.list({ status: 'all' })).toEqual([])

    const identity = await executeMemoryTool(store, 'write_memory', JSON.stringify({
      entries: [{
        id: null,
        description: '用户是建筑工程师',
        body: '用户说自己是建筑工程师。',
        type: 'identity',
        confidence: 0.99,
        needs_confirmation: false,
      }],
    }))
    expect(identity).toContain('候选记忆')
    expect((await store.list({ status: 'all' }))[0]?.status).toBe('candidate')
  })

  it('forgetting through the tool purges the memory', async () => {
    const store = await createStore()
    const entry = await store.write({
      description: '喜欢乌龙茶',
      body: '用户喜欢无糖乌龙茶。',
    })

    const result = await executeMemoryTool(store, 'forget_memory', JSON.stringify({ id: entry.id }))
    expect(result).toContain('已忘记')
    expect(await store.read(entry.id)).toBeUndefined()
    expect(await store.isSuppressed(entry.description, entry.body)).toBe(true)
  })

  it('gates write tools and searches with short aliases', async () => {
    const store = await createStore()
    const entry = await store.write({
      description: '喜欢乌龙茶',
      body: '用户喜欢无糖乌龙茶，累了会喝。',
      tags: ['饮料'],
    })
    const readNames = createMemoryTools(store, [], 'read').map(tool => tool.type === 'function' ? tool.function.name : '')
    expect(readNames).toEqual(['search_memory', 'read_memory'])
    const writeNames = createMemoryTools(store, [], 'write').map(tool => tool.type === 'function' ? tool.function.name : '')
    expect(writeNames).toContain('write_memory')

    const aliases = new MemoryAliasRegistry()
    const found = await executeMemoryTool(
      store,
      'search_memory',
      JSON.stringify({ query: '乌龙茶' }),
      [],
      aliases,
    )
    expect(found).toContain('m1')
    expect(found).not.toContain(entry.id)
    const read = await executeMemoryTool(
      store,
      'read_memory',
      JSON.stringify({ ids: ['m1'] }),
      [],
      aliases,
    )
    expect(read).toContain('无糖乌龙茶')
    expect((await store.read(entry.id))?.accessCount).toBeGreaterThan(0)
  })
})
