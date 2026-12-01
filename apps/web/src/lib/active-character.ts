/**
 * Which character the page is currently talking to.
 *
 * Every API call carries her id in a header: the server keeps no "active
 * character" state, so two tabs can talk to two different people and a reload
 * cannot silently land on the other persona. The store is the single writer and
 * `api.ts` reads it here, which keeps the header out of every call site.
 */
const STORAGE_KEY = 'aigirl:character:v1'

let activeCharacterId: string | null = null

function readStoredId(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY)
  }
  catch {
    return null
  }
}

export function setActiveCharacterId(id: string | null): void {
  activeCharacterId = id
  try {
    if (id)
      localStorage.setItem(STORAGE_KEY, id)
    else
      localStorage.removeItem(STORAGE_KEY)
  }
  catch {
    // Private mode / quota: the header still works for this page load.
  }
}

export function getActiveCharacterId(): string | null {
  return activeCharacterId
}

/**
 * The id chosen on a previous visit, adopted before the first request.
 *
 * Without this the page would always start on the server's default card and
 * then switch, which loads the wrong transcript for a moment and, if the
 * server is slow, flashes the wrong greeting.
 */
export function restoreActiveCharacterId(): string | null {
  if (!activeCharacterId)
    activeCharacterId = readStoredId()
  return activeCharacterId
}

/** Header to merge into a request; empty when no character is chosen yet. */
export function characterHeaders(): Record<string, string> {
  return activeCharacterId ? { 'X-Character-Id': activeCharacterId } : {}
}
