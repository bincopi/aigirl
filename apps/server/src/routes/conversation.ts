import { Hono } from 'hono'

import type { AppEnv, AppRuntime } from '../runtime'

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

  async function deleteHistory(
    runtime: AppRuntime,
    conversationId?: string,
  ) {
    const deleted = runtime.conversationStore.deleteConversations(
      runtime.character.id,
      conversationId,
    )
    let attachmentFailures = 0
    for (const attachmentId of deleted.attachmentIds) {
      try {
        await runtime.attachmentStore.delete(runtime.character.id, attachmentId)
      }
      catch {
        attachmentFailures += 1
      }
    }
    return {
      ok: true,
      conversations: deleted.conversations,
      messages: deleted.messages,
      attachments: deleted.attachmentIds.length - attachmentFailures,
      attachmentFailures,
    }
  }

  /**
   * Thoroughly delete this character's server-side chat history.
   *
   * This is deliberately separate from starting a new conversation in the
   * page: that only changes the local transcript and leaves older server rows
   * recoverable. Here messages, conversations and attachment bytes all go.
   */
  route.delete('/', async (c) => {
    return c.json(await deleteHistory(c.get('runtime')))
  })

  route.delete('/:id', async (c) => {
    const result = await deleteHistory(c.get('runtime'), c.req.param('id'))
    if (result.conversations === 0) {
      return c.json({
        error: {
          code: 'CONVERSATION_NOT_FOUND',
          message: '没有找到这段对话。',
        },
      }, 404)
    }
    return c.json(result)
  })

  return route
}
