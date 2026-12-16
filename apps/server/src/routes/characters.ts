import { Hono } from 'hono'
import { z } from 'zod'

import type { CharacterListResponse } from '@aigirl/shared'
import type { AppEnv, CharacterHubLike } from '../runtime'
import { exportCharacterCard, parseCharacterCardImport } from '../character/custom'

const cardSchema = z.object({
  id: z.string().trim().max(64).optional(),
  name: z.string().trim().min(1).max(40),
  nameEn: z.string().trim().max(60).optional(),
  tagline: z.string().trim().max(120).optional(),
  greeting: z.string().trim().max(300).optional(),
  systemPrompt: z.string().trim().min(1).max(12000),
  suggestions: z.array(z.string().trim().max(120)).max(6).optional(),
  defaultVoice: z.string().trim().max(80).optional(),
  live2dModelId: z.string().trim().max(80).optional(),
  timezone: z.string().trim().max(64).optional(),
  boundaries: z.string().trim().max(2000).optional(),
})

export function createCharacterListRoute(hub: CharacterHubLike) {
  const route = new Hono<AppEnv>()

  route.get('/', (c) => {
    const response: CharacterListResponse = {
      characters: hub.list(),
      defaultId: hub.defaultCharacter.id,
    }
    return c.json(response)
  })

  route.get('/custom', (c) => {
    return c.json({
      cards: (hub.customCards?.() ?? []).map(card => exportCharacterCard(card).data),
    })
  })

  route.post('/custom', async (c) => {
    const parsed = cardSchema.safeParse(await c.req.json().catch(() => undefined))
    if (!parsed.success || !hub.upsertCustomCard) {
      return c.json({
        error: { code: 'INVALID_CARD', message: '角色卡不完整：至少要有名字和人设。' },
      }, 400)
    }
    try {
      const card = hub.upsertCustomCard(parsed.data)
      return c.json({ card: exportCharacterCard(card).data }, 201)
    }
    catch (error) {
      return c.json({
        error: {
          code: 'CARD_SAVE_FAILED',
          message: error instanceof Error ? error.message : '保存失败。',
        },
      }, 400)
    }
  })

  route.post('/import', async (c) => {
    const raw = await c.req.json().catch(() => undefined)
    const input = parseCharacterCardImport(raw)
    if (!input || !hub.upsertCustomCard) {
      return c.json({
        error: { code: 'INVALID_CARD', message: '无法识别这张角色卡（支持 Aigirl 与 SillyTavern v2 JSON）。' },
      }, 400)
    }
    const card = hub.upsertCustomCard(input)
    return c.json({ card: exportCharacterCard(card).data }, 201)
  })

  route.get('/:id/export', (c) => {
    const card = hub.cardById?.(c.req.param('id'))
    if (!card) {
      return c.json({
        error: { code: 'CARD_NOT_FOUND', message: '没有这个角色。' },
      }, 404)
    }
    return new Response(JSON.stringify(exportCharacterCard(card), null, 2), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${card.id}-card.json"`,
      },
    })
  })

  route.delete('/custom/:id', (c) => {
    const removed = hub.deleteCustomCard?.(c.req.param('id')) ?? false
    return removed
      ? c.json({ ok: true })
      : c.json({ error: { code: 'CARD_NOT_FOUND', message: '没有这个自定义角色。' } }, 404)
  })

  return route
}
