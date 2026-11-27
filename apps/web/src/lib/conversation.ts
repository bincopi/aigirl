import type { ChatMessage, ConversationStore } from '@aigirl/shared'
import { normalizeAssistantText } from '@aigirl/shared'

const STORAGE_KEY = 'aigirl:conversation:v1'
const LAST_WRITE_KEY = 'aigirl:conversation-written-at:v1'

function isChatMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== 'object')
    return false
  const message = value as Record<string, unknown>
  return typeof message.id === 'string'
    && (message.role === 'user' || message.role === 'assistant')
    && typeof message.content === 'string'
    && typeof message.createdAt === 'number'
}

function readWrittenAt(): number {
  const raw = localStorage.getItem(LAST_WRITE_KEY)
  const value = raw ? Number(raw) : 0
  return Number.isFinite(value) ? value : 0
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
    localStorage.setItem(LAST_WRITE_KEY, String(Date.now()))
  },

  async clear() {
    localStorage.removeItem(STORAGE_KEY)
    localStorage.removeItem(LAST_WRITE_KEY)
  },
}

/** Timestamp of the last local write, used to detect a newer tab or tab loss. */
export function localConversationWrittenAt(): number {
  if (typeof localStorage === 'undefined')
    return 0
  return readWrittenAt()
}

/** Whether local storage still holds a conversation at all. */
export function hasLocalConversation(): boolean {
  return typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEY) !== null
}

const EMOTION_SET = new Set([
  'neutral', 'happy', 'sad', 'angry', 'think', 'surprised', 'awkward', 'question', 'curious',
])

/**
 * Rebuild chat messages from the server copy of the conversation.
 *
 * The server only keeps text + emotion; reply status is a UI concern and is
 * marked answered because a stored assistant message is by definition complete.
 */
export async function recoverConversationFromServer(): Promise<{
  conversationId: string
  messages: ChatMessage[]
} | undefined> {
  const { fetchConversationHistory } = await import('./api')
  const body = await fetchConversationHistory()
  if (!body.conversationId || body.messages.length === 0)
    return undefined

  return {
    conversationId: body.conversationId,
    messages: body.messages.map((message): ChatMessage => {
      const emotion = message.emotion && EMOTION_SET.has(message.emotion)
        ? message.emotion as ChatMessage['emotion']
        : undefined
      return {
        id: message.id,
        role: message.role,
        content: message.role === 'assistant'
          ? normalizeAssistantText(message.content)
          : message.content,
        createdAt: message.createdAt,
        ...(emotion ? { emotion } : {}),
        ...(message.role === 'user' ? { replyStatus: 'answered' as const } : {}),
      }
    }),
  }
}
