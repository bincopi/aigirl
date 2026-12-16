/**
 * Composer drafts, one per character.
 *
 * A draft is part of the conversation the user was in the middle of, so it
 * survives a reload and switching characters. It is cleared only after the
 * message is handed to the chat store.
 */
const KEY_PREFIX = 'aigirl:chat-draft:v1:'

function key(characterId: string): string {
  return `${KEY_PREFIX}${characterId}`
}

export function loadChatDraft(characterId: string): string {
  try {
    return localStorage.getItem(key(characterId)) ?? ''
  }
  catch {
    return ''
  }
}

export function saveChatDraft(characterId: string, draft: string): void {
  try {
    if (draft)
      localStorage.setItem(key(characterId), draft)
    else
      localStorage.removeItem(key(characterId))
  }
  catch {
    // Private mode / quota: the draft still lives in component state.
  }
}

export function clearChatDraft(characterId: string): void {
  saveChatDraft(characterId, '')
}
