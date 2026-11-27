const STORAGE_KEY = 'aigirl:conversation-id:v1'

export function getOrCreateConversationId(): string {
  const existing = localStorage.getItem(STORAGE_KEY)
  if (existing)
    return existing

  const created = crypto.randomUUID()
  localStorage.setItem(STORAGE_KEY, created)
  return created
}

export function resetConversationId(): string {
  const created = crypto.randomUUID()
  localStorage.setItem(STORAGE_KEY, created)
  return created
}
