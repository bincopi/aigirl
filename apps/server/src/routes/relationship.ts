import { Hono } from 'hono'

import { character } from '../character'

import type { SqliteRelationshipStore } from '../relationship/sqlite-store'

export function createRelationshipRoute(relationshipStore: SqliteRelationshipStore) {
  const route = new Hono()

  route.get('/', (c) => {
    return c.json(relationshipStore.get(character.id))
  })

  return route
}
