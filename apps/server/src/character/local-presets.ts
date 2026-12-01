import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { LifePreset, LifeTemplateSet } from '@aigirl/shared'

/**
 * Life templates this machine keeps out of the public repository.
 *
 * The published planner ships only the actress day. A local card may name
 * `office` (or any other preset) and carry the matching template set in a
 * git-ignored file; without it the planner falls back to the actress day, which
 * is still a coherent schedule rather than a crash.
 */
const LOCAL_MODULE = fileURLToPath(new URL('./life-presets.local.ts', import.meta.url))

let cached: Partial<Record<LifePreset, LifeTemplateSet>> | undefined

export async function loadLocalLifePresets(): Promise<Partial<Record<LifePreset, LifeTemplateSet>>> {
  if (cached)
    return cached

  if (!existsSync(LOCAL_MODULE)) {
    cached = {}
    return cached
  }

  const module = await import(pathToFileURL(LOCAL_MODULE).href) as {
    LOCAL_PRESETS?: Partial<Record<LifePreset, LifeTemplateSet>>
  }
  cached = module.LOCAL_PRESETS ?? {}
  return cached
}
