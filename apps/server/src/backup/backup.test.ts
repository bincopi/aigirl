import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

import { exportBackup, parseBackup } from './backup'
import { createApp } from '../app'
import { AttachmentStore } from '../attachments/store'
import { parseAppConfig } from '../config'
import { openDatabase } from '../db/database'
import { CharacterHub } from '../runtime'

const temporaryDirectories: string[] = []
const databases: DatabaseSync[] = []

afterEach(async () => {
  for (const database of databases.splice(0))
    database.close()
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function openTempDatabase(): Promise<DatabaseSync> {
  const directory = await mkdtemp(join(tmpdir(), 'aigirl-backup-'))
  temporaryDirectories.push(directory)
  const database = openDatabase(join(directory, 'memory.db'))
  databases.push(database)
  return database
}

function createAppOn(database: DatabaseSync) {
  const hub = new CharacterHub({
    database: database as never,
    config: parseAppConfig({}),
    attachmentStore: new AttachmentStore(join(tmpdir(), 'aigirl-backup-unused')),
  })
  return createApp({ hub })
}

function form(data: string) {
  const body = new FormData()
  body.append('file', new File([data], 'backup.json', { type: 'application/json' }))
  return body
}

describe('backup export/import', () => {
  it('round-trips every table through the HTTP routes', async () => {
    const source = await openTempDatabase()
    const sourceApp = createAppOn(source)

    // Something in every family: a memory, a relationship, a conversation.
    await sourceApp.request('/api/v1/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'profile', body: '她在备份测试里记得这件事。', description: '备份测试' }),
    })
    await sourceApp.request('/api/v1/life/today')
    await sourceApp.request('/api/v1/conversation', { headers: { 'X-Character-Id': 'mai' } })
    // Write a conversation row directly: the chat route needs a model, and the
    // export only cares that rows exist.
    source.prepare("INSERT INTO conversations (id, character_id, created_at, updated_at) VALUES ('c1', 'mai', 1, 1)").run()
    source.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, attachments, emotion, created_at, stored_at)
      VALUES ('m1', 'c1', 'user', '在吗', '[]', NULL, 1, 1)
    `).run()

    const exported = await sourceApp.request('/api/v1/backup/export')
    expect(exported.status).toBe(200)
    expect(exported.headers.get('content-disposition')).toContain('aigirl-backup-')
    const text = await exported.text()
    const envelope = parseBackup(text)
    expect(envelope.characters).toContain('mai')

    const target = await openTempDatabase()
    const targetApp = createAppOn(target)

    const inspected = await targetApp.request('/api/v1/backup/inspect', { method: 'POST', body: form(text) })
    expect(inspected.status).toBe(200)
    const inspection = await inspected.json() as { counts: { messages: number, memories: number } }
    expect(inspection.counts.messages).toBe(1)
    expect(inspection.counts.memories).toBe(1)

    const imported = await targetApp.request('/api/v1/backup/import', { method: 'POST', body: form(text) })
    expect(imported.status).toBe(200)
    const result = await imported.json() as { rows: number, characters: string[] }
    expect(result.rows).toBeGreaterThan(0)
    expect(result.characters).toEqual(['mai'])

    const memories = await targetApp.request('/api/v1/memory')
    const list = await memories.json() as { entries: Array<{ body: string }> }
    expect(list.entries.map(entry => entry.body)).toContain('她在备份测试里记得这件事。')

    const conversation = await targetApp.request('/api/v1/conversation', { headers: { 'X-Character-Id': 'mai' } })
    const history = await conversation.json() as { conversationId: string | null, messages: Array<{ content: string }> }
    expect(history.conversationId).toBe('c1')
    expect(history.messages.map(message => message.content)).toContain('在吗')
  })

  it('replaces rather than merges, so the phone does not end up with two histories', async () => {
    const target = await openTempDatabase()
    const app = createAppOn(target)

    await app.request('/api/v1/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'profile', body: '手机上原有的记忆。', description: '旧' }),
    })

    const source = await openTempDatabase()
    const sourceApp = createAppOn(source)
    await sourceApp.request('/api/v1/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'profile', body: '电脑上的记忆。', description: '新' }),
    })
    const text = await (await sourceApp.request('/api/v1/backup/export')).text()

    expect((await app.request('/api/v1/backup/import', { method: 'POST', body: form(text) })).status).toBe(200)
    const list = await (await app.request('/api/v1/memory')).json() as { entries: Array<{ body: string }> }
    expect(list.entries.map(entry => entry.body)).toEqual(['电脑上的记忆。'])
  })

  it('rejects files that are not a backup and leaves the database untouched', async () => {
    const database = await openTempDatabase()
    const app = createAppOn(database)

    const notJson = await app.request('/api/v1/backup/import', { method: 'POST', body: form('hello') })
    expect(notJson.status).toBe(400)

    const wrongFormat = await app.request('/api/v1/backup/import', {
      method: 'POST',
      body: form(JSON.stringify({ format: 'something-else', version: 1, tables: {} })),
    })
    expect(wrongFormat.status).toBe(400)

    const tooNew = await app.request('/api/v1/backup/import', {
      method: 'POST',
      body: form(JSON.stringify({ format: 'aigirl-backup', version: 99, tables: {} })),
    })
    expect(tooNew.status).toBe(400)

    // Still able to write normally: no half-imported state.
    const stats = await app.request('/api/v1/memory/stats')
    expect((await stats.json() as { total: number }).total).toBe(0)
  })

  it('keeps rows for characters this build does not know', async () => {
    const source = await openTempDatabase()
    source.prepare(`
      INSERT INTO memories (
        id, character_id, type, level, description, body, tags, status,
        confidence, importance, stability, sensitivity, needs_confirmation,
        source_message_ids, access_count, created_at, updated_at, version
      ) VALUES (
        'x1', 'ghost', 'profile', 1, '陌生人', '不属于这个版本的角色。', '[]', 'active',
        0.9, 0.5, 30, 'normal', 0, '[]', 0, 1, 1, 1
      )
    `).run()
    const text = JSON.stringify(exportBackup(source))

    const target = await openTempDatabase()
    const app = createAppOn(target)
    const response = await app.request('/api/v1/backup/import', { method: 'POST', body: form(text) })
    const result = await response.json() as { characters: string[], unknownCharacters: string[] }
    expect(result.characters).toEqual(['ghost'])
    expect(result.unknownCharacters).toEqual(['ghost'])

    const row = target.prepare("SELECT body FROM memories WHERE id = 'x1'").get() as { body?: string } | undefined
    expect(row?.body).toBe('不属于这个版本的角色。')
  })
  it('exports suppression fingerprints without forgotten plaintext', async () => {
    const source = await openTempDatabase()
    const app = createAppOn(source)
    const created = await app.request('/api/v1/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'event',
        description: '用户去法院提交资料',
        body: '用户今天去法院提交资料。',
      }),
    })
    const { entry } = await created.json() as { entry: { id: string } }
    await app.request(`/api/v1/memory/${entry.id}`, { method: 'DELETE' })

    const text = await (await app.request('/api/v1/backup/export')).text()
    expect(text).not.toContain('法院')
    const envelope = parseBackup(text)
    expect(envelope.tables.memories).toEqual([])
    expect(envelope.tables.memory_versions).toEqual([])
    expect(envelope.tables.memory_suppressions).toHaveLength(1)
  })

  it('strips deleted plaintext from an older backup on import', async () => {
    const target = await openTempDatabase()
    const app = createAppOn(target)
    const oldBackup = JSON.stringify({
      format: 'aigirl-backup',
      version: 1,
      exportedAt: 1,
      characters: ['mai'],
      tables: {
        memories: [{
          id: 'deleted-1',
          character_id: 'mai',
          type: 'event',
          level: 2,
          description: '已经删除的事实',
          body: '这段明文不该被导入。',
          tags: '[]',
          status: 'deleted',
          confidence: 0.9,
          importance: 0.5,
          stability: 30,
          sensitivity: 'normal',
          needs_confirmation: 0,
          source_message_ids: '[]',
          access_count: 0,
          created_at: 1,
          updated_at: 1,
          version: 2,
        }],
        memory_versions: [{
          id: 'version-1',
          memory_id: 'deleted-1',
          version: 1,
          snapshot: '{"body":"这段明文不该被导入。"}',
          reason: 'forget',
          created_at: 1,
        }],
      },
    })

    const imported = await app.request('/api/v1/backup/import', {
      method: 'POST',
      body: form(oldBackup),
    })
    expect(imported.status).toBe(200)
    expect(target.prepare('SELECT COUNT(*) AS count FROM memories').get()).toMatchObject({ count: 0 })
    expect(target.prepare('SELECT COUNT(*) AS count FROM memory_versions').get()).toMatchObject({ count: 0 })
  })


  it('merge import keeps local rows, conflict preview counts, rollback restores', async () => {
    const target = await openTempDatabase()
    const app = createAppOn(target)
    await app.request('/api/v1/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'profile', body: '本机原有记忆。', description: '本机' }),
    })

    const source = await openTempDatabase()
    const sourceApp = createAppOn(source)
    await sourceApp.request('/api/v1/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'profile', body: '另一台设备的记忆。', description: '远端' }),
    })
    const exported = await (await sourceApp.request('/api/v1/backup/export')).text()

    const inspected = await app.request('/api/v1/backup/inspect', { method: 'POST', body: form(exported) })
    const inspection = await inspected.json() as { conflicts: Array<{ table: string, conflicting: number }> }
    expect(Array.isArray(inspection.conflicts)).toBe(true)

    const merged = await app.request('/api/v1/backup/import?mode=merge', { method: 'POST', body: form(exported) })
    expect(merged.status).toBe(200)
    const bodies = (target.prepare('SELECT body FROM memories').all() as Array<{ body: string }>)
      .map(row => row.body)
    expect(bodies).toContain('本机原有记忆。')
    expect(bodies).toContain('另一台设备的记忆。')

    // Rollback returns to the pre-merge snapshot.
    const rolled = await app.request('/api/v1/backup/rollback', { method: 'POST' })
    expect(rolled.status).toBe(200)
    const after = (target.prepare('SELECT body FROM memories').all() as Array<{ body: string }>)
      .map(row => row.body)
    expect(after).toContain('本机原有记忆。')
    expect(after).not.toContain('另一台设备的记忆。')
  })

  it('carries attachment bytes through export and import', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aigirl-backup-att-'))
    temporaryDirectories.push(directory)
    const source = await openTempDatabase()
    const sourceStore = new AttachmentStore(join(directory, 'source'))
    const saved = await sourceStore.save('mai', {
      name: 'note.txt',
      mimeType: 'text/plain',
      bytes: new TextEncoder().encode('附件内容'),
    })
    source.prepare("INSERT INTO conversations (id, character_id, created_at, updated_at) VALUES ('c1', 'mai', 1, 1)").run()
    source.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, attachments, emotion, created_at, stored_at)
      VALUES ('m1', 'c1', 'user', '看附件', ?, NULL, 1, 1)
    `).run(JSON.stringify([saved]))
    const hub = new CharacterHub({
      database: source as never,
      config: parseAppConfig({}),
      attachmentStore: sourceStore,
    })
    const sourceApp = createApp({ hub })
    const exported = await (await sourceApp.request('/api/v1/backup/export')).text()
    const envelope = parseBackup(exported)
    expect(envelope.attachments).toHaveLength(1)

    const target = await openTempDatabase()
    const targetStore = new AttachmentStore(join(directory, 'target'))
    const targetHub = new CharacterHub({
      database: target as never,
      config: parseAppConfig({}),
      attachmentStore: targetStore,
    })
    const targetApp = createApp({ hub: targetHub })
    const imported = await targetApp.request('/api/v1/backup/import', { method: 'POST', body: form(exported) })
    expect(imported.status).toBe(200)
    const result = await imported.json() as { attachmentsRestored: number }
    expect(result.attachmentsRestored).toBe(1)
    const loaded = await targetStore.load('mai', saved.id)
    expect(new TextDecoder().decode(loaded?.bytes)).toBe('附件内容')
  })
})
