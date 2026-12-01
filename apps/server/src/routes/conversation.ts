import { Hono } from 'hono'

import type { AppEnv } from '../runtime'

export function createConversationRoute() {
  const route = new Hono<AppEnv>()

  /**
   * Current conversation history as the server knows it.
   *
   * The browser is still the primary store; this is used to recover history
   * when local storage was cleared or is behind, instead of silently starting
   * over with no memory of the relationship.
   */
  route.get('/', (c) => {
    const runtime = c.get('runtime')
    const latest = runtime.conversationStore.latestConversation(runtime.character.id)
    return c.json({
      conversationId: latest?.id ?? null,
      messages: latest?.messages ?? [],
    })
  })

  return route
}
