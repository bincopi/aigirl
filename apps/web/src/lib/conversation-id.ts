const LEGACY_KEY = 'aigirl:conversation-id:v1'

export function createConversationIdStore(characterId: string) {
  // 麻衣 keeps the original slot so her existing server-side conversations
  // stay linked after this change; other characters get their own.
  const key = characterId === 'mai' ? LEGACY_KEY : `aigirl:${characterId}:conversation-id:v1`

  return {
    getOrCreate(): string {
      const existing = localStorage.getItem(key)
      if (existing)
        return existing
      const created = crypto.randomUUID()
      localStorage.setItem(key, created)
      return created
    },
    /** Adopt an id created elsewhere, e.g. a conversation recovered from the server. */
    set(id: string): void {
      localStorage.setItem(key, id)
    },
    reset(): string {
      const created = crypto.randomUUID()
      localStorage.setItem(key, created)
      return created
    },
  }
}
