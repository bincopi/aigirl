import type { DatabaseSync } from 'node:sqlite'

import type { ChatMessage, EmotionName } from '@aigirl/shared'
import { isEmotionName, normalizeAssistantText } from '@aigirl/shared'

interface MessageRow {
  id: string
  conversation_id: string
  role: string
  content: string
  emotion: string | null
  created_at: number
}

export interface StoredConversationMessage {
  id: string
  conversationId: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  emotion?: EmotionName | undefined
}

export class SqliteConversationStore {
  constructor(private readonly db: DatabaseSync) {}

  ensureConversation(id: string, characterId: string): void {
    const now = Date.now()
    this.db.prepare(`
      INSERT INTO conversations (id, character_id, created_at, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at
    `).run(id, characterId, now, now)
  }

  upsertMessage(message: StoredConversationMessage): void {
    this.db.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, emotion, created_at, stored_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        content = excluded.content,
        emotion = excluded.emotion,
        created_at = excluded.created_at,
        stored_at = excluded.stored_at
    `).run(
      message.id,
      message.conversationId,
      message.role,
      message.role === 'assistant' ? normalizeAssistantText(message.content) : message.content,
      message.emotion ?? null,
      message.createdAt,
      Date.now(),
    )
  }

  listRecent(conversationId: string, limit = 40): ChatMessage[] {
    const rows = this.db.prepare(`
      SELECT id, conversation_id, role, content, emotion, created_at
      FROM messages
      WHERE conversation_id = ?
      ORDER BY created_at DESC
      LIMIT ?
    `).all(conversationId, limit) as unknown as MessageRow[]

    return rows.reverse().map((row) => {
      const emotion = row.emotion && isEmotionName(row.emotion) ? row.emotion : undefined
      return {
        id: row.id,
        role: row.role === 'assistant' ? 'assistant' : 'user',
        content: row.role === 'assistant' ? normalizeAssistantText(row.content) : row.content,
        createdAt: row.created_at,
        ...(emotion ? { emotion } : {}),
      }
    })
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

  countMessages(conversationId: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM messages WHERE conversation_id = ?').get(conversationId) as { count?: number } | undefined
    return Number(row?.count ?? 0)
  }
}
