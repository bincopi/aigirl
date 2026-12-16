import { Hono } from 'hono'
import { z } from 'zod'

import {
  MEMORY_RECURRENCE_FREQUENCIES,
  MEMORY_TEMPORAL_PRECISIONS,
  MEMORY_TEMPORAL_STATUSES,
  MEMORY_TYPES,
} from '@aigirl/shared'

import type { MemoryStatus, MemoryType } from '@aigirl/shared'
import type { AppEnv } from '../runtime'

const memoryWriteSchema = z.object({
  id: z.string().trim().min(1).optional(),
  type: z.enum(MEMORY_TYPES).optional(),
  level: z.number().int().min(0).max(3).transform(value => value as 0 | 1 | 2 | 3).optional(),
  description: z.string().trim().max(150).default(''),
  body: z.string().trim().min(1).max(2000),
  tags: z.array(z.string().trim().max(40)).max(8).optional(),
  status: z.enum(['candidate', 'active']).optional(),
  confidence: z.number().min(0).max(1).optional(),
  importance: z.number().min(0).max(1).optional(),
  stability: z.number().min(1).max(3650).optional(),
  sensitivity: z.enum(['normal', 'sensitive']).optional(),
  shared: z.boolean().optional(),
  needsConfirmation: z.boolean().optional(),
  sourceMessageIds: z.array(z.string()).max(20).optional(),
  validFrom: z.number().int().nonnegative().optional(),
  validUntil: z.number().int().nonnegative().optional(),
  eventAt: z.number().int().nonnegative().optional(),
  dueAt: z.number().int().nonnegative().optional(),
  temporalStatus: z.enum(MEMORY_TEMPORAL_STATUSES).optional(),
  temporalExpression: z.string().trim().max(80).optional(),
  temporalPrecision: z.enum(MEMORY_TEMPORAL_PRECISIONS).optional(),
  timezone: z.string().trim().max(64).optional(),
  recurrence: z.object({
    frequency: z.enum(MEMORY_RECURRENCE_FREQUENCIES),
    interval: z.number().int().min(1).max(365),
    until: z.number().int().nonnegative().optional(),
  }).optional(),
})

const correctionSchema = memoryWriteSchema.omit({
  id: true,
  status: true,
  confidence: true,
  importance: true,
  stability: true,
  sensitivity: true,
  needsConfirmation: true,
  sourceMessageIds: true,
}).extend({
  reason: z.string().trim().max(300).optional(),
})

const temporalStatusSchema = z.object({
  status: z.enum(MEMORY_TEMPORAL_STATUSES),
})

const QUERYABLE_STATUSES = ['candidate', 'active', 'superseded', 'corrected'] as const

function statusFromQuery(value: string | undefined): MemoryStatus | 'all' {
  if (value && (QUERYABLE_STATUSES as readonly string[]).includes(value))
    return value as MemoryStatus
  return 'all'
}

export function createMemoryRoute() {
  const route = new Hono<AppEnv>()

  route.get('/', async (c) => {
    const memoryStore = c.get('runtime').memoryStore
    const status = statusFromQuery(c.req.query('status'))
    const types = c.req.query('type')?.split(',').filter((type): type is MemoryType => (
      (MEMORY_TYPES as readonly string[]).includes(type)
    ))
    const limit = Math.min(500, Math.max(1, Number(c.req.query('limit') ?? 200) || 200))
    const offset = Math.max(0, Number(c.req.query('offset') ?? 0) || 0)
    const query = c.req.query('q')?.trim().slice(0, 200) || undefined
    const options = {
      status,
      ...(types?.length ? { types } : {}),
      ...(query ? { query } : {}),
    }
    const [entries, total] = await Promise.all([
      memoryStore.list({ ...options, limit, offset }),
      memoryStore.count(options),
    ])
    return c.json({ entries, total, limit, offset })
  })

  route.get('/usage', async (c) => {
    const days = Math.min(365, Math.max(1, Number(c.req.query('days') ?? 30) || 30))
    return c.json({ days, usage: c.get('runtime').usageStore.summary(days) })
  })

  route.get('/stats', async (c) => {
    return c.json(await c.get('runtime').memoryStore.stats())
  })

  route.get('/:id/source', async (c) => {
    const runtime = c.get('runtime')
    const entry = await runtime.memoryStore.read(c.req.param('id'))
    if (!entry) {
      return c.json({
        error: { code: 'MEMORY_NOT_FOUND', message: '没有找到这条记忆。' },
      }, 404)
    }
    const radius = Math.min(20, Math.max(0, Number(c.req.query('radius') ?? 4) || 0))
    const source = runtime.conversationStore.sourceContext(
      runtime.character.id,
      entry.sourceMessageIds,
      radius,
    )
    return c.json({
      memoryId: entry.id,
      ...(entry.evidence ? { evidence: entry.evidence } : {}),
      ...source,
    })
  })

  route.get('/follow-ups', async (c) => {
    const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 20)))
    return c.json({
      entries: await c.get('runtime').memoryStore.followUps(Date.now(), limit),
    })
  })

  route.post('/', async (c) => {
    const parsed = memoryWriteSchema.safeParse(await c.req.json().catch(() => undefined))
    if (!parsed.success) {
      return c.json({
        error: {
          code: 'INVALID_MEMORY',
          message: '记忆内容不能为空，且不能超过长度限制。',
          issues: parsed.error.flatten(),
        },
      }, 400)
    }

    try {
      const entry = await c.get('runtime').memoryStore.write({ ...parsed.data, source: 'manual', allowSuppressed: true })
      return c.json({ entry }, 201)
    }
    catch (error) {
      return c.json({
        error: {
          code: 'MEMORY_WRITE_FAILED',
          message: error instanceof Error ? error.message : '保存记忆失败。',
        },
      }, 400)
    }
  })

  route.post('/:id/confirm', async (c) => {
    const entry = await c.get('runtime').memoryStore.confirm(c.req.param('id'))
    return entry
      ? c.json({ entry })
      : c.json({ error: { code: 'MEMORY_NOT_FOUND', message: '没有找到这条候选记忆。' } }, 404)
  })

  route.post('/:id/reject', async (c) => {
    const removed = await c.get('runtime').memoryStore.reject(c.req.param('id'))
    return removed
      ? c.json({ ok: true })
      : c.json({ error: { code: 'MEMORY_NOT_FOUND', message: '没有找到这条候选记忆。' } }, 404)
  })

  route.post('/:id/correct', async (c) => {
    const parsed = correctionSchema.safeParse(await c.req.json().catch(() => undefined))
    if (!parsed.success) {
      return c.json({
        error: {
          code: 'INVALID_CORRECTION',
          message: '纠正内容格式不正确。',
          issues: parsed.error.flatten(),
        },
      }, 400)
    }

    const entry = await c.get('runtime').memoryStore.correct(
      c.req.param('id'),
      {
        description: parsed.data.description || parsed.data.body.slice(0, 80),
        body: parsed.data.body,
        ...(parsed.data.type ? { type: parsed.data.type } : {}),
        ...(parsed.data.level !== undefined ? { level: parsed.data.level as 0 | 1 | 2 | 3 } : {}),
        ...(parsed.data.tags ? { tags: parsed.data.tags } : {}),
        ...(parsed.data.validFrom ? { validFrom: parsed.data.validFrom } : {}),
        ...(parsed.data.validUntil ? { validUntil: parsed.data.validUntil } : {}),
        ...(parsed.data.eventAt ? { eventAt: parsed.data.eventAt } : {}),
        ...(parsed.data.dueAt ? { dueAt: parsed.data.dueAt } : {}),
        ...(parsed.data.temporalStatus ? { temporalStatus: parsed.data.temporalStatus } : {}),
        ...(parsed.data.temporalExpression ? { temporalExpression: parsed.data.temporalExpression } : {}),
        ...(parsed.data.temporalPrecision ? { temporalPrecision: parsed.data.temporalPrecision } : {}),
        ...(parsed.data.timezone ? { timezone: parsed.data.timezone } : {}),
        ...(parsed.data.recurrence ? { recurrence: parsed.data.recurrence } : {}),
        source: 'manual',
        allowSuppressed: true,
      },
      parsed.data.reason || 'user correction',
    )
    return entry
      ? c.json({ entry })
      : c.json({ error: { code: 'MEMORY_NOT_FOUND', message: '没有找到这条记忆。' } }, 404)
  })

  route.post('/:id/temporal', async (c) => {
    const parsed = temporalStatusSchema.safeParse(await c.req.json().catch(() => undefined))
    if (!parsed.success) {
      return c.json({
        error: {
          code: 'INVALID_TEMPORAL_STATUS',
          message: '时间状态不正确。',
        },
      }, 400)
    }
    const entry = await c.get('runtime').memoryStore.setTemporalStatus(
      c.req.param('id'),
      parsed.data.status,
    )
    return entry
      ? c.json({ entry })
      : c.json({ error: { code: 'MEMORY_NOT_FOUND', message: '没有找到这条记忆。' } }, 404)
  })

  route.delete('/', async (c) => {
    await c.get('runtime').memoryStore.clear()
    return c.json({ ok: true })
  })

  route.delete('/:id', async (c) => {
    const removed = await c.get('runtime').memoryStore.forget(c.req.param('id'))
    if (!removed) {
      return c.json({
        error: {
          code: 'MEMORY_NOT_FOUND',
          message: '没有找到这条记忆。',
        },
      }, 404)
    }
    return c.json({ ok: true })
  })

  return route
}
