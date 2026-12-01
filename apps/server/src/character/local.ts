import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { CharacterCard } from '@aigirl/shared'

/**
 * Cards this machine keeps out of the public repository.
 *
 * The published app ships one card (麻衣). A personal card has no business in a
 * public repo — its prompt can quote real conversations — so it lives in a
 * git-ignored `characters.local.ts` next to this file instead of
 * `packages/shared`. A fresh clone and CI do not have that file, which is the
 * normal case: the server then serves only the built-in card.
 */
const LOCAL_MODULE = fileURLToPath(new URL('./characters.local.ts', import.meta.url))

export async function loadLocalCharacters(): Promise<readonly CharacterCard[]> {
  if (!existsSync(LOCAL_MODULE))
    return []

  // A present but broken file is the user's own; let the import error surface
  // at boot instead of silently dropping the card.
  const module = await import(pathToFileURL(LOCAL_MODULE).href) as { LOCAL_CHARACTERS?: readonly CharacterCard[] }
  return module.LOCAL_CHARACTERS ?? []
}
