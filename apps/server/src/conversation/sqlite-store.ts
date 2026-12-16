import type { SqlDatabase } from '../db/types'

import type { ChatAttachment, ChatMessage, ConversationContext, EmotionName } from '@aigirl/shared'
import { isChatAttachment, isEmotionName, normalizeAssistantText } from '@aigirl/shared'

import { memoryFtsQuery, memorySearchText } from '../memory/search-text'

interface MessageRow {
  id: string
  conversation_id: string
  role: string
  content: string
  attachments: string
  emotion: string | null
  created_at: number
  favorite?: number | null
}

function rowToMessage(row: MessageRow): ChatMessage {
  const emotion = row.emotion && isEmotionName(row.emotion) ? row.emotion : undefined
  const attachments = parseAttachments(row.attachments)
  return {
    id: row.id,
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: row.role === 'assistant' ? normalizeAssistantText(row.content) : row.content,
    createdAt: row.created_at,
    ...(emotion ? { emotion } : {}),
    ...(attachments.length ? { attachments } : {}),
    ...(row.favorite ? { favorite: true } : {}),
  }
}

export interface MessagePage {
  messages: ChatMessage[]
  total: number
  nextCursor: string | null
  conversationId: string | null
}

export function encodeMessageCursor(createdAt: number, id: string): string {
  return btoa(encodeURIComponent(`${createdAt}|${id}`))
    .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

export function decodeMessageCursor(cursor: string): { createdAt: number, id: string } | undefined {
  try {
    const padded = cursor.replaceAll('-', '+').replaceAll('_', '/')
      .padEnd(Math.ceil(cursor.length / 4) * 4, '=')
    const raw = decodeURIComponent(atob(padded))
    const split = raw.indexOf('|')
    if (split < 0)
      return undefined
    const createdAt = Number(raw.slice(0, split))
    const id = raw.slice(split + 1)
    return Number.isFinite(createdAt) && id ? { createdAt, id } : undefined
  }
  catch {
    return undefined
  }
}

function parseAttachments(raw: string | null): ChatAttachment[] {
  if (!raw)
    return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter(isChatAttachment) : []
  }
  catch {
    return []
  }
}

export interface StoredConversationMessage {
  id: string
  conversationId: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  emotion?: EmotionName | undefined
  attachments?: ChatAttachment[] | undefined
}

export class SqliteConversationStore {
  constructor(private readonly db: SqlDatabase) {}

  ensureConversation(id: string, characterId: string): void {
    const now = Date.now()
    this.db.prepare(`
      INSERT INTO conversations (id, character_id, created_at, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at
    `).run(id, characterId, now, now)
  }

  upsertMessage(message: StoredConversationMessage): void {
    const attachments = message.attachments?.length ? JSON.stringify(message.attachments) : '[]'
    this.db.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, attachments, emotion, created_at, stored_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        content = excluded.content,
        attachments = excluded.attachments,
        emotion = excluded.emotion,
        created_at = excluded.created_at,
        stored_at = excluded.stored_at
    `).run(
      message.id,
      message.conversationId,
      message.role,
      message.role === 'assistant' ? normalizeAssistantText(message.content) : message.content,
      attachments,
      message.emotion ?? null,
      message.createdAt,
      Date.now(),
    )
    this.indexMessage(message.id, message.conversationId, message.content)
  }

  private ftsAvailable(): boolean {
    const row = this.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'messages_fts'",
    ).get() as { name?: string } | undefined
    return Boolean(row)
  }

  private indexMessage(id: string, conversationId: string, content: string): void {
    if (!this.ftsAvailable())
      return
    this.db.prepare('DELETE FROM messages_fts WHERE message_id = ?').run(id)
    this.db.prepare(`
      INSERT INTO messages_fts (message_id, conversation_id, search_text)
      VALUES (?, ?, ?)
    `).run(id, conversationId, memorySearchText([content]))
  }

  private ensureFtsSync(): void {
    if (!this.ftsAvailable())
      return
    const messages = this.db.prepare('SELECT COUNT(*) AS count FROM messages').get() as { count?: number } | undefined
    const indexed = this.db.prepare('SELECT COUNT(*) AS count FROM messages_fts').get() as { count?: number } | undefined
    if (Number(messages?.count ?? 0) === Number(indexed?.count ?? 0))
      return
    const rows = this.db.prepare('SELECT id, conversation_id, content FROM messages')
      .all() as Array<{ id: string, conversation_id: string, content: string }>
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.exec('DELETE FROM messages_fts')
      for (const row of rows)
        this.indexMessage(row.id, row.conversation_id, row.content)
      this.db.exec('COMMIT')
    }
    catch (error) {
      try { this.db.exec('ROLLBACK') } catch { /* keep original */ }
      throw error
    }
  }

  listRecent(conversationId: string, limit = 40): ChatMessage[] {
    const rows = this.db.prepare(`
      SELECT id, conversation_id, role, content, attachments, emotion, created_at, favorite
      FROM messages
      WHERE conversation_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).all(conversationId, limit) as unknown as MessageRow[]

    return rows.reverse().map(rowToMessage)
  }

  /**
   * Surrounding messages for a memory's source ids, scoped to one character.
   * The first existing source id is the focus (extraction stores the evidence
   * message first); ids from deleted conversations are reported missing
   * instead of leaking another character's transcript.
   */
  sourceContext(
    characterId: string,
    messageIds: string[],
    radius = 4,
  ): {
    conversationId: string | null
    focusMessageId: string | null
    messages: ChatMessage[]
    missingMessageIds: string[]
  } {
    const uniqueIds = [...new Set(messageIds.filter(Boolean))].slice(0, 20)
    if (uniqueIds.length === 0) {
      return { conversationId: null, focusMessageId: null, messages: [], missingMessageIds: [] }
    }
    const placeholders = uniqueIds.map(() => '?').join(',')
    const found = this.db.prepare(`
      SELECT messages.id, messages.conversation_id
      FROM messages
      JOIN conversations ON conversations.id = messages.conversation_id
      WHERE conversations.character_id = ? AND messages.id IN (${placeholders})
    `).all(characterId, ...uniqueIds) as Array<{ id: string, conversation_id: string }>
    const byId = new Map(found.map(row => [row.id, row.conversation_id]))
    const focusMessageId = uniqueIds.find(id => byId.has(id)) ?? null
    const missingMessageIds = uniqueIds.filter(id => !byId.has(id))
    if (!focusMessageId) {
      return { conversationId: null, focusMessageId: null, messages: [], missingMessageIds }
    }
    const conversationId = byId.get(focusMessageId) as string
    const rows = this.db.prepare(`
      SELECT id, conversation_id, role, content, attachments, emotion, created_at, favorite
      FROM messages
      WHERE conversation_id = ?
      ORDER BY created_at ASC, stored_at ASC, id ASC
    `).all(conversationId) as unknown as MessageRow[]
    const focusIndex = rows.findIndex(row => row.id === focusMessageId)
    const safeRadius = Math.max(0, Math.min(20, Math.floor(radius)))
    const windowRows = rows.slice(
      Math.max(0, focusIndex - safeRadius),
      Math.min(rows.length, focusIndex + safeRadius + 1),
    )
    return {
      conversationId,
      focusMessageId,
      messages: windowRows.map(rowToMessage),
      missingMessageIds,
    }
  }

  countConversations(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM conversations').get() as { count?: number } | undefined
    return Number(row?.count ?? 0)
  }

  /**
   * Most recently updated conversation for a character, with its messages.
   *
   * Lets the browser recover its history when local storage is missing or has
   * fallen behind, so a wiped profile does not look like a brand-new person.
   */
  latestConversation(characterId: string): { id: string, messages: ChatMessage[] } | undefined {
    const conversation = this.db.prepare(`
      SELECT id FROM conversations
      WHERE character_id = ?
      ORDER BY updated_at DESC
      LIMIT 1
    `).get(characterId) as { id?: string } | undefined
    if (!conversation?.id)
      return undefined

    return {
      id: conversation.id,
      messages: this.listRecent(conversation.id, 300),
    }
  }


  listConversations(characterId: string): Array<{
    id: string
    messageCount: number
    firstAt: number | null
    lastAt: number | null
    updatedAt: number
  }> {
    const rows = this.db.prepare(`
      SELECT conversations.id, conversations.updated_at,
        COUNT(messages.id) AS message_count,
        MIN(messages.created_at) AS first_at,
        MAX(messages.created_at) AS last_at
      FROM conversations
      LEFT JOIN messages ON messages.conversation_id = conversations.id
      WHERE conversations.character_id = ?
      GROUP BY conversations.id
      ORDER BY conversations.updated_at DESC
    `).all(characterId) as Array<Record<string, unknown>>
    return rows.map(row => ({
      id: String(row.id),
      messageCount: Number(row.message_count ?? 0),
      firstAt: typeof row.first_at === 'number' ? row.first_at : null,
      lastAt: typeof row.last_at === 'number' ? row.last_at : null,
      updatedAt: Number(row.updated_at ?? 0),
    }))
  }

  /**
   * Cursor page of history. Default: latest page, then `before` cursor walks
   * older. With `query`, FTS search across this character's conversations.
   * With `fromAt`, the page starting at that date (date jump).
   */
  pageMessages(characterId: string, options: {
    conversationId?: string | undefined
    before?: string | undefined
    beforeAt?: number | undefined
    beforeId?: string | undefined
    limit?: number | undefined
    query?: string | undefined
    fromAt?: number | undefined
    favoriteOnly?: boolean | undefined
  } = {}): MessagePage {
    const limit = Math.max(1, Math.min(200, options.limit ?? 100))
    const clauses = ['conversations.character_id = ?']
    const values: Array<string | number> = [characterId]
    if (options.conversationId) {
      clauses.push('messages.conversation_id = ?')
      values.push(options.conversationId)
    }
    if (options.favoriteOnly)
      clauses.push('messages.favorite = 1')
    if (options.fromAt !== undefined) {
      clauses.push('messages.created_at >= ?')
      values.push(options.fromAt)
    }
    const cursor = options.before
      ? decodeMessageCursor(options.before)
      : options.beforeAt !== undefined && options.beforeId
        ? { createdAt: options.beforeAt, id: options.beforeId }
        : undefined
    if (cursor) {
      clauses.push('(messages.created_at < ? OR (messages.created_at = ? AND messages.id < ?))')
      values.push(cursor.createdAt, cursor.createdAt, cursor.id)
    }

    const ftsQuery = options.query ? memoryFtsQuery(options.query) : undefined
    if (options.query && !ftsQuery)
      return { messages: [], total: 0, nextCursor: null, conversationId: options.conversationId ?? null }

    let rows: MessageRow[]
    let total: number
    if (ftsQuery) {
      this.ensureFtsSync()
      const where = clauses.join(' AND ')
      const countRow = this.db.prepare(`
        SELECT COUNT(*) AS count
        FROM messages_fts
        JOIN messages ON messages.id = messages_fts.message_id
        JOIN conversations ON conversations.id = messages.conversation_id
        WHERE messages_fts MATCH ? AND ${where}
      `).get(ftsQuery, ...values) as { count?: number } | undefined
      total = Number(countRow?.count ?? 0)
      rows = this.db.prepare(`
        SELECT messages.id, messages.conversation_id, messages.role, messages.content,
          messages.attachments, messages.emotion, messages.created_at, messages.favorite
        FROM messages_fts
        JOIN messages ON messages.id = messages_fts.message_id
        JOIN conversations ON conversations.id = messages.conversation_id
        WHERE messages_fts MATCH ? AND ${where}
        ORDER BY messages.created_at DESC, messages.id DESC
        LIMIT ?
      `).all(ftsQuery, ...values, limit + 1) as unknown as MessageRow[]
    }
    else {
      const where = clauses.join(' AND ')
      const countRow = this.db.prepare(`
        SELECT COUNT(*) AS count
        FROM messages
        JOIN conversations ON conversations.id = messages.conversation_id
        WHERE ${where}
      `).get(...values) as { count?: number } | undefined
      total = Number(countRow?.count ?? 0)
      const order = options.fromAt !== undefined && !cursor
        ? 'messages.created_at ASC, messages.id ASC'
        : 'messages.created_at DESC, messages.id DESC'
      rows = this.db.prepare(`
        SELECT messages.id, messages.conversation_id, messages.role, messages.content,
          messages.attachments, messages.emotion, messages.created_at, messages.favorite
        FROM messages
        JOIN conversations ON conversations.id = messages.conversation_id
        WHERE ${where}
        ORDER BY ${order}
        LIMIT ?
      `).all(...values, limit + 1) as unknown as MessageRow[]
      if (options.fromAt !== undefined && !cursor) {
        const page = rows.slice(0, limit)
        return {
          messages: page.map(rowToMessage),
          total,
          nextCursor: null,
          conversationId: page[0]?.conversation_id ?? options.conversationId ?? null,
        }
      }
    }

    const hasMore = rows.length > limit
    const page = rows.slice(0, limit).reverse()
    const oldest = page[0]
    return {
      messages: page.map(rowToMessage),
      total,
      nextCursor: hasMore && oldest
        ? encodeMessageCursor(oldest.created_at, oldest.id)
        : null,
      conversationId: page[page.length - 1]?.conversation_id
        ?? options.conversationId
        ?? null,
    }
  }

  deleteMessage(characterId: string, messageId: string): { deleted: boolean, attachmentIds: string[] } {
    const row = this.db.prepare(`
      SELECT messages.id, messages.attachments FROM messages
      JOIN conversations ON conversations.id = messages.conversation_id
      WHERE messages.id = ? AND conversations.character_id = ?
    `).get(messageId, characterId) as { id: string, attachments: string } | undefined
    if (!row)
      return { deleted: false, attachmentIds: [] }
    const attachmentIds = parseAttachments(row.attachments).map(item => item.id)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const jobsTable = this.db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_extraction_jobs'",
      ).get() as { name?: string } | undefined
      if (jobsTable) {
        this.db.prepare(`
          DELETE FROM memory_extraction_jobs
          WHERE character_id = ? AND (user_message_id = ? OR assistant_message_id = ?)
        `).run(characterId, messageId, messageId)
      }
      if (this.ftsAvailable())
        this.db.prepare('DELETE FROM messages_fts WHERE message_id = ?').run(messageId)
      this.db.prepare('DELETE FROM messages WHERE id = ?').run(messageId)
      this.db.exec('COMMIT')
    }
    catch (error) {
      try { this.db.exec('ROLLBACK') } catch { /* keep original */ }
      throw error
    }
    return { deleted: true, attachmentIds }
  }

  setFavorite(characterId: string, messageId: string, favorite: boolean): boolean {
    const existing = this.db.prepare(`
      SELECT messages.id FROM messages
      JOIN conversations ON conversations.id = messages.conversation_id
      WHERE messages.id = ? AND conversations.character_id = ?
    `).get(messageId, characterId) as { id?: string } | undefined
    if (!existing)
      return false
    this.db.prepare('UPDATE messages SET favorite = ? WHERE id = ?')
      .run(favorite ? 1 : 0, messageId)
    return true
  }

  saveContext(characterId: string, conversationId: string, context: ConversationContext): void {
    this.db.prepare(`
      INSERT INTO conversation_contexts (
        character_id, conversation_id, summary, covered_message_ids,
        version, estimated_tokens, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(character_id) DO UPDATE SET
        conversation_id = excluded.conversation_id,
        summary = excluded.summary,
        covered_message_ids = excluded.covered_message_ids,
        version = excluded.version,
        estimated_tokens = excluded.estimated_tokens,
        updated_at = excluded.updated_at
      WHERE excluded.updated_at >= conversation_contexts.updated_at
    `).run(
      characterId,
      conversationId,
      context.summary ?? '',
      JSON.stringify(context.coveredMessageIds ?? []),
      context.version ?? 0,
      context.estimatedTokens ?? 0,
      context.updatedAt ?? Date.now(),
    )
  }

  loadContext(characterId: string): ConversationContext | undefined {
    const row = this.db.prepare(
      'SELECT * FROM conversation_contexts WHERE character_id = ?',
    ).get(characterId) as Record<string, unknown> | undefined
    if (!row || typeof row.summary !== 'string' || !row.summary)
      return undefined
    let covered: string[] = []
    try {
      const parsed = JSON.parse(String(row.covered_message_ids ?? '[]')) as unknown
      if (Array.isArray(parsed))
        covered = parsed.filter((item): item is string => typeof item === 'string')
    }
    catch { /* empty */ }
    return {
      summary: row.summary,
      coveredMessageIds: covered,
      version: Number(row.version ?? 0),
      estimatedTokens: Number(row.estimated_tokens ?? 0),
      updatedAt: Number(row.updated_at ?? 0),
    }
  }

  /**
   * Delete one conversation, or every conversation for a character.
   *
   * Returns the attachment ids referenced by the removed messages so the
   * caller can delete their bytes from the attachment store. Message rows are
   * removed by the foreign-key cascade; the explicit delete keeps the result
   * correct even if a database was created before that cascade existed.
   */
  deleteConversations(
    characterId: string,
    conversationId?: string,
  ): { conversations: number, messages: number, attachmentIds: string[] } {
    const conversationRows = (conversationId
      ? this.db.prepare('SELECT id FROM conversations WHERE character_id = ? AND id = ?')
          .all(characterId, conversationId)
      : this.db.prepare('SELECT id FROM conversations WHERE character_id = ?')
          .all(characterId)) as Array<{ id: string }>
    if (conversationRows.length === 0)
      return { conversations: 0, messages: 0, attachmentIds: [] }

    const ids = conversationRows.map(row => row.id)
    const placeholders = ids.map(() => '?').join(',')
    const messageRows = this.db.prepare(`
      SELECT id, attachments FROM messages WHERE conversation_id IN (${placeholders})
    `).all(...ids) as Array<{ id: string, attachments: string }>
    const attachmentIds = [...new Set(
      messageRows.flatMap(row => parseAttachments(row.attachments).map(attachment => attachment.id)),
    )]

    this.db.exec('BEGIN IMMEDIATE')
    try {
      // Extraction jobs copy the turn text while pending. Thorough deletion
      // must remove those copies too, or a queued job could recreate facts
      // from a conversation the user just deleted.
      const jobsTable = this.db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_extraction_jobs'",
      ).get() as { name?: string } | undefined
      if (jobsTable) {
        if (conversationId === undefined) {
          this.db.prepare('DELETE FROM memory_extraction_jobs WHERE character_id = ?').run(characterId)
        }
        else if (messageRows.length > 0) {
          const messageIds = messageRows.map(row => row.id)
          const messagePlaceholders = messageIds.map(() => '?').join(',')
          this.db.prepare(`
            DELETE FROM memory_extraction_jobs
            WHERE character_id = ?
              AND (user_message_id IN (${messagePlaceholders})
                OR assistant_message_id IN (${messagePlaceholders}))
          `).run(characterId, ...messageIds, ...messageIds)
        }
      }
      if (this.ftsAvailable())
        this.db.prepare(`DELETE FROM messages_fts WHERE conversation_id IN (${placeholders})`).run(...ids)
      this.db.prepare(`DELETE FROM messages WHERE conversation_id IN (${placeholders})`).run(...ids)
      this.db.prepare(`DELETE FROM conversations WHERE id IN (${placeholders})`).run(...ids)
      this.db.exec('COMMIT')
    }
    catch (error) {
      try {
        this.db.exec('ROLLBACK')
      }
      catch {
        // Preserve the original failure.
      }
      throw error
    }

    return {
      conversations: ids.length,
      messages: messageRows.length,
      attachmentIds,
    }
  }

  countMessages(conversationId: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM messages WHERE conversation_id = ?').get(conversationId) as { count?: number } | undefined
    return Number(row?.count ?? 0)
  }
}
