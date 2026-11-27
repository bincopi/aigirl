import { Hono } from 'hono'

import { character } from '../character'

import type { SqliteConversationStore } from '../conversation/sqlite-store'

export function createConversationRoute(conversationStore: SqliteConversationStore) {
  const route = new Hono()

  /**
   * Current conversation history as the server knows it.
   *
   * The browser is still the primary store; this is used to recover history
   * when local storage was cleared or is behind, instead of silently starting
   * over with no memory of the relationship.
   */
  route.get('/', (c) => {
    const latest = conversationStore.latestConversation(character.id)
    return c.json({
      conversationId: latest?.id ?? null,
      messages: latest?.messages ?? [],
    })
  })

  return route
}
