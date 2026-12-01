import { Hono } from 'hono'

import type { AppEnv } from '../runtime'

export function createRelationshipRoute() {
  const route = new Hono<AppEnv>()

  route.get('/', (c) => {
    const runtime = c.get('runtime')
    return c.json(runtime.relationshipStore.get(runtime.character.id))
  })

  return route
}
