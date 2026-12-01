import type { ChatMessage, ConversationStore } from '@aigirl/shared'
import { normalizeAssistantText } from '@aigirl/shared'

/**
 * Per-character storage keys.
 *
 * Each character has her own transcript, rolling summary and conversation id.
 * Sharing one set of slots would mean switching characters and finding the old
 * partner's messages attached to the new persona in the browser.
 */
const LEGACY_KEY = 'aigirl:conversation:v1'
const LEGACY_LAST_WRITE_KEY = 'aigirl:conversation-written-at:v1'

function messageKey(characterId: string): string {
  return `aigirl:${characterId}:conversation:v1`
}

function lastWriteKey(characterId: string): string {
  return `aigirl:${characterId}:conversation-written-at:v1`
}

/**
 * Legacy slots belong to 麻衣: they were written before characters existed.
 * New characters start from a clean transcript instead of inheriting hers.
 */
function keysFor(characterId: string): { messages: string, lastWrite: string } {
  if (characterId === 'mai')
    return { messages: LEGACY_KEY, lastWrite: LEGACY_LAST_WRITE_KEY }
  return { messages: messageKey(characterId), lastWrite: lastWriteKey(characterId) }
}

function isChatMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== 'object')
    return false
  const message = value as Record<string, unknown>
  return typeof message.id === 'string'
    && (message.role === 'user' || message.role === 'assistant')
    && typeof message.content === 'string'
    && typeof message.createdAt === 'number'
}

function readWrittenAt(key: string): number {
  const raw = localStorage.getItem(key)
  const value = raw ? Number(raw) : 0
  return Number.isFinite(value) ? value : 0
}

export function createLocalConversationStore(characterId: string): ConversationStore {
  const keys = keysFor(characterId)
  return {
    async load() {
      const raw = localStorage.getItem(keys.messages)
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
      localStorage.setItem(keys.messages, JSON.stringify(normalized.slice(-300)))
      localStorage.setItem(keys.lastWrite, String(Date.now()))
    },

    async clear() {
      localStorage.removeItem(keys.messages)
      localStorage.removeItem(keys.lastWrite)
    },
  }
}

/** Timestamp of the last local write, used to detect a newer tab or tab loss. */
export function localConversationWrittenAt(characterId: string): number {
  if (typeof localStorage === 'undefined')
    return 0
  return readWrittenAt(keysFor(characterId).lastWrite)
}

/** Whether local storage still holds a conversation at all. */
export function hasLocalConversation(characterId: string): boolean {
  if (typeof localStorage === 'undefined')
    return false
  return localStorage.getItem(keysFor(characterId).messages) !== null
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
