import type { ChatMessage, ConversationStore } from '@aigirl/shared'
import { normalizeAssistantText } from '@aigirl/shared'

const STORAGE_KEY = 'aigirl:conversation:v1'

function isChatMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== 'object')
    return false
  const message = value as Record<string, unknown>
  return typeof message.id === 'string'
    && (message.role === 'user' || message.role === 'assistant')
    && typeof message.content === 'string'
    && typeof message.createdAt === 'number'
}

export const localConversationStore: ConversationStore = {
  async load() {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw)
      return []
    try {
      const parsed = JSON.parse(raw) as unknown
      return Array.isArray(parsed)
        ? parsed.filter(isChatMessage).map(message => (
            message.role === 'assistant'
              ? { ...message, content: normalizeAssistantText(message.content) }
              : message.replyStatus === 'pending'
                ? { ...message, replyStatus: 'failed' as const }
                : message
          ))
        : []
    }
    catch {
      return []
    }
  },

  async save(messages) {
    const normalized = messages.map(message => (
      message.role === 'assistant'
        ? { ...message, content: normalizeAssistantText(message.content) }
        : message
    ))
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized.slice(-300)))
  },

  async clear() {
    localStorage.removeItem(STORAGE_KEY)
  },
}
