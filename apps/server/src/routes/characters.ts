import { Hono } from 'hono'

import type { CharacterListResponse } from '@aigirl/shared'
import type { AppEnv, CharacterHubLike } from '../runtime'

/**
 * The character picker's data source.
 *
 * Only the fields the picker shows are exposed; the full cards (system prompts
 * included) stay on the server. The default id is reported so the page knows
 * what a request without a selection will resolve to.
 */
export function createCharacterListRoute(hub: CharacterHubLike) {
  const route = new Hono<AppEnv>()

  route.get('/', (c) => {
    const response: CharacterListResponse = {
      characters: hub.list(),
      defaultId: hub.defaultCharacter.id,
    }
    return c.json(response)
  })

  return route
}
