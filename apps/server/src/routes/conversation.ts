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
      context: runtime.conversationStore.loadContext(runtime.character.id) ?? null,
    })
  })

  route.get('/list', (c) => {
    const runtime = c.get('runtime')
    return c.json({
      conversations: runtime.conversationStore.listConversations(runtime.character.id),
    })
  })

  /** Cursor pagination + FTS search + date jump + favorites. */
  route.get('/messages', (c) => {
    const runtime = c.get('runtime')
    const date = c.req.query('date')?.trim()
    let fromAt: number | undefined
    if (date) {
      const parsed = Date.parse(`${date}T00:00:00+08:00`)
      if (Number.isFinite(parsed))
        fromAt = parsed
    }
    const page = runtime.conversationStore.pageMessages(runtime.character.id, {
      conversationId: c.req.query('conversationId')?.trim() || undefined,
      before: c.req.query('before')?.trim() || undefined,
      beforeAt: Number(c.req.query('beforeAt')) || undefined,
      beforeId: c.req.query('beforeId')?.trim() || undefined,
      limit: Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 100) || 100)),
      query: c.req.query('q')?.trim().slice(0, 200) || undefined,
      fromAt,
      favoriteOnly: c.req.query('favorite') === '1',
    })
    return c.json(page)
  })

  route.post('/messages/:id/favorite', async (c) => {
    const runtime = c.get('runtime')
    const body = await c.req.json().catch(() => ({})) as { favorite?: unknown }
    const favorite = body.favorite !== false
    const ok = runtime.conversationStore.setFavorite(
      runtime.character.id,
      c.req.param('id'),
      favorite,
    )
    return ok
      ? c.json({ ok: true, favorite })
      : c.json({ error: { code: 'MESSAGE_NOT_FOUND', message: '没有找到这条消息。' } }, 404)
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
  route.delete('/messages/:id', async (c) => {
    const runtime = c.get('runtime')
    const result = runtime.conversationStore.deleteMessage(
      runtime.character.id,
      c.req.param('id'),
    )
    if (!result.deleted) {
      return c.json({
        error: { code: 'MESSAGE_NOT_FOUND', message: '没有找到这条消息。' },
      }, 404)
    }
    for (const attachmentId of result.attachmentIds) {
      try {
        await runtime.attachmentStore.delete(runtime.character.id, attachmentId)
      }
      catch { /* message already gone */ }
    }
    return c.json({ ok: true })
  })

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
