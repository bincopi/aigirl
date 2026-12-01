import { Hono } from 'hono'
import { z } from 'zod'

import { estimateTokens, REQUEST_OVERHEAD_TOKENS } from '@aigirl/shared'

import { buildSystemPrompt } from '../prompt'
import { conversationContextSchema, historyMessageSchema } from './schemas'

import type { AppEnv } from '../runtime'

const compactSchema = z.object({
  messages: z.array(historyMessageSchema).min(1).max(300),
  context: conversationContextSchema.optional(),
  force: z.boolean().optional(),
})

export function createCompactRoute() {
  const route = new Hono<AppEnv>()

  route.post('/', async (c) => {
    const parsed = compactSchema.safeParse(await c.req.json().catch(() => undefined))
    if (!parsed.success) {
      return c.json({
        error: {
          code: 'INVALID_COMPACT_REQUEST',
          message: '上下文整理请求格式不正确。',
          issues: parsed.error.flatten(),
        },
      }, 400)
    }

    const runtime = c.get('runtime')
    const memories = await runtime.memoryStore.list()
    const baseSystemPrompt = buildSystemPrompt({
      character: runtime.character,
      stickerStyle: runtime.character.stickerStyle,
      memories,
    })
    // System prompt and framing only; the compactor counts the messages itself.
    const basePromptTokens = estimateTokens(baseSystemPrompt) + REQUEST_OVERHEAD_TOKENS

    try {
      const result = await runtime.compactor.compact({
        messages: parsed.data.messages,
        context: parsed.data.context,
        basePromptTokens,
        force: parsed.data.force ?? true,
        autoCompact: true,
      })
      return c.json(result)
    }
    catch (error) {
      return c.json({
        error: {
          code: 'COMPACT_FAILED',
          message: error instanceof Error ? error.message : '上下文整理失败。',
        },
      }, 500)
    }
  })

  return route
}
