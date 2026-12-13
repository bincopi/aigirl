import type { ChatMessage, ConversationStore } from '@aigirl/shared'
import { isChatAttachment, normalizeAssistantText } from '@aigirl/shared'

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

/**
 * How many bubbles a reload paints right away.
 *
 * Rendering the full 300-message transcript on the first commit makes the log
 * thousands of pixels tall before the browser has laid out the first bubble, so
 * the opening frame shows the very first message and only then snaps down to
 * the newest one. A capped window paints one screenful, jumps to the bottom once,
 * and the rest arrives after the initial paint without being visible.
 */
export const INITIAL_RENDER_COUNT = 40

function isChatMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== 'object')
    return false
  const message = value as Record<string, unknown>
  return typeof message.id === 'string'
    && (message.role === 'user' || message.role === 'assistant')
    && typeof message.content === 'string'
    && typeof message.createdAt === 'number'
}

/**
 * Drop malformed attachments from a stored message.
 *
 * The slot is a plain localStorage string anyone can edit; a bad row must not
 * crash the bubble renderer.
 */
function sanitizeAttachments(message: ChatMessage): ChatMessage {
  if (!Array.isArray(message.attachments))
    return message
  const attachments = message.attachments.filter(isChatAttachment)
  if (attachments.length === (message.attachments as unknown[]).length)
    return message
  return attachments.length > 0 ? { ...message, attachments } : { ...message, attachments: undefined }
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
          ? parsed.filter(isChatMessage).map(message => sanitizeAttachments(
              message.role === 'assistant'
                ? { ...message, content: normalizeAssistantText(message.content) }
                : message.replyStatus === 'pending'
                  ? { ...message, replyStatus: 'failed' as const }
                  : message,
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

/**
 * Drop every character's local transcript, summary and conversation id.
 *
 * Used after importing a backup: the import replaced the database, but the
 * browser still holds its own copy and `hydrate()` prefers it, so the new
 * history would be invisible until the user cleared their chat by hand.
 * Removing the cache makes the next hydrate fall through to the server copy.
 * Keys are matched by name because the phone stores several characters' slots
 * and the import can replace all of them at once; `aigirl:settings` and the
 * character picker's slot do not contain "conversation" and are left alone.
 */
export function clearAllLocalConversations(): void {
  if (typeof localStorage === 'undefined')
    return
  const doomed: string[] = []
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (key?.startsWith('aigirl:') && key.includes('conversation'))
      doomed.push(key)
  }
  for (const key of doomed)
    localStorage.removeItem(key)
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
        ...(message.attachments?.length ? { attachments: message.attachments } : {}),
      }
    }),
  }
}
