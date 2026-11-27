const STORAGE_KEY = 'aigirl:conversation-id:v1'

export function getOrCreateConversationId(): string {
  const existing = localStorage.getItem(STORAGE_KEY)
  if (existing)
    return existing

  const created = crypto.randomUUID()
  localStorage.setItem(STORAGE_KEY, created)
  return created
}

/** Adopt an id created elsewhere, e.g. a conversation recovered from the server. */
export function setConversationId(id: string): void {
  localStorage.setItem(STORAGE_KEY, id)
}

export function resetConversationId(): string {
  const created = crypto.randomUUID()
  localStorage.setItem(STORAGE_KEY, created)
  return created
}
