import type { ConversationContext, ConversationContextStore } from '@aigirl/shared'

const LEGACY_KEY = 'aigirl:conversation-meta:v1'

function keyFor(characterId: string): string {
  // The legacy slot predates multiple characters and holds 麻衣's summary.
  return characterId === 'mai' ? LEGACY_KEY : `aigirl:${characterId}:conversation-meta:v1`
}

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

export function createLocalConversationContextStore(characterId: string): ConversationContextStore {
  const key = keyFor(characterId)
  return {
    async load() {
      const raw = localStorage.getItem(key)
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
        localStorage.removeItem(key)
        return
      }
      localStorage.setItem(key, JSON.stringify(context))
    },

    async clear() {
      localStorage.removeItem(key)
    },
  }
}
