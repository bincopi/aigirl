import { Hono } from 'hono'
import { z } from 'zod'

import { estimateTokens, REQUEST_OVERHEAD_TOKENS } from '@aigirl/shared'

import { buildSystemPrompt } from '../prompt'
import { character } from '../character'
import { conversationContextSchema, historyMessageSchema } from './schemas'

import type { MemoryStore } from '@aigirl/shared'
import type { ContextCompactorLike } from '../context/compactor'

const compactSchema = z.object({
  messages: z.array(historyMessageSchema).min(1).max(300),
  context: conversationContextSchema.optional(),
  force: z.boolean().optional(),
})

export function createCompactRoute(
  memoryStore: MemoryStore,
  compactor: ContextCompactorLike,
) {
  const route = new Hono()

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

    const memories = await memoryStore.list()
    const baseSystemPrompt = buildSystemPrompt({
      character,
      memories,
    })
    // System prompt and framing only; the compactor counts the messages itself.
    const basePromptTokens = estimateTokens(baseSystemPrompt) + REQUEST_OVERHEAD_TOKENS

    try {
      const result = await compactor.compact({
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
