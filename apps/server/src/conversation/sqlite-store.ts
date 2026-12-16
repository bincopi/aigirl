import type { SqlDatabase } from '../db/types'

import type { ChatAttachment, ChatMessage, EmotionName } from '@aigirl/shared'
import { isChatAttachment, isEmotionName, normalizeAssistantText } from '@aigirl/shared'

interface MessageRow {
  id: string
  conversation_id: string
  role: string
  content: string
  attachments: string
  emotion: string | null
  created_at: number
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
  }

  listRecent(conversationId: string, limit = 40): ChatMessage[] {
    const rows = this.db.prepare(`
      SELECT id, conversation_id, role, content, attachments, emotion, created_at
      FROM messages
      WHERE conversation_id = ?
      ORDER BY created_at DESC
      LIMIT ?
    `).all(conversationId, limit) as unknown as MessageRow[]

    return rows.reverse().map((row) => {
      const emotion = row.emotion && isEmotionName(row.emotion) ? row.emotion : undefined
      const attachments = parseAttachments(row.attachments)
      return {
        id: row.id,
        role: row.role === 'assistant' ? 'assistant' : 'user',
        content: row.role === 'assistant' ? normalizeAssistantText(row.content) : row.content,
        createdAt: row.created_at,
        ...(emotion ? { emotion } : {}),
        ...(attachments.length ? { attachments } : {}),
      }
    })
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
      SELECT id, conversation_id, role, content, attachments, emotion, created_at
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
      messages: windowRows.map((row) => {
        const emotion = row.emotion && isEmotionName(row.emotion) ? row.emotion : undefined
        const attachments = parseAttachments(row.attachments)
        return {
          id: row.id,
          role: row.role === 'assistant' ? 'assistant' as const : 'user' as const,
          content: row.role === 'assistant' ? normalizeAssistantText(row.content) : row.content,
          createdAt: row.created_at,
          ...(emotion ? { emotion } : {}),
          ...(attachments.length ? { attachments } : {}),
        }
      }),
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
