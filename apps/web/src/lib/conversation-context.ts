import type { ConversationContext, ConversationContextStore } from '@aigirl/shared'

const STORAGE_KEY = 'aigirl:conversation-meta:v1'

function isConversationContext(value: unknown): value is ConversationContext {
  if (!value || typeof value !== 'object')
    return false

  const context = value as Record<string, unknown>
  return typeof context.summary === 'string'
    && Array.isArray(context.coveredMessageIds)
    && context.coveredMessageIds.every(item => typeof item === 'string')
    && typeof context.version === 'number'
    && typeof context.estimatedTokens === 'number'
    && typeof context.updatedAt === 'number'
}

export const localConversationContextStore: ConversationContextStore = {
  async load() {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw)
      return null
    try {
      const parsed = JSON.parse(raw) as unknown
      return isConversationContext(parsed) ? parsed : null
    }
    catch {
      return null
    }
  },

  async save(context) {
    if (!context) {
      localStorage.removeItem(STORAGE_KEY)
      return
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(context))
  },

  async clear() {
    localStorage.removeItem(STORAGE_KEY)
  },
}
