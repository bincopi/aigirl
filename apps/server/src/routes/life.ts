import { Hono } from 'hono'
import { z } from 'zod'

import type { AppEnv } from '../runtime'

const advanceSchema = z.object({
  now: z.number().int().positive().optional(),
})

export function createLifeRoute() {
  const route = new Hono<AppEnv>()

  route.get('/today', (c) => {
    return c.json(c.get('runtime').lifeEngine.getToday(new Date()))
  })

  route.post('/advance', async (c) => {
    const parsed = advanceSchema.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) {
      return c.json({
        error: {
          code: 'INVALID_LIFE_ADVANCE',
          message: '时间参数不正确。',
          issues: parsed.error.flatten(),
        },
      }, 400)
    }

    const now = parsed.data.now ? new Date(parsed.data.now) : new Date()
    return c.json(c.get('runtime').lifeEngine.getToday(now))
  })

  return route
}
