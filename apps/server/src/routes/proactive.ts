import { Hono } from 'hono'

import type { AppEnv } from '../runtime'

export interface ProactiveItem {
  id: string
  kind: 'followup' | 'life' | 'date'
  text: string
  at: number
}

/**
 * "有事才来" proactive candidates: due follow-ups, shareable life events that
 * already happened, and important dates within a day. No random presence
 * pings. The client applies daily cap, quiet hours, type switches and
 * de-duplication before showing anything.
 */
export function createProactiveRoute() {
  const route = new Hono<AppEnv>()

  route.get('/', async (c) => {
    const runtime = c.get('runtime')
    const now = Date.now()
    const items: ProactiveItem[] = []

    const followUps = await runtime.memoryStore.followUps(now, 10)
    for (const entry of followUps) {
      const at = entry.dueAt ?? entry.eventAt ?? now
      if (at > now + 24 * 60 * 60 * 1000)
        continue
      items.push({
        id: `followup:${entry.id}:${at}`,
        kind: entry.type === 'event' ? 'date' : 'followup',
        text: at <= now
          ? `你之前说的「${entry.description}」，到时间了，后来怎么样了？`
          : `提醒一下，明天有「${entry.description}」。`,
        at,
      })
    }

    const today = runtime.lifeEngine.getToday(new Date(now))
    for (const event of today.recentEvents) {
      if (event.importance < 0.5)
        continue
      items.push({
        id: `life:${event.id}`,
        kind: 'life',
        text: event.summary || event.title,
        at: event.endAt,
      })
    }

    items.sort((left, right) => left.at - right.at)
    return c.json({ items: items.slice(0, 10), generatedAt: now })
  })

  return route
}
