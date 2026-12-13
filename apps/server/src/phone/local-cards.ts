/// <reference types="vite/client" />

/**
 * Local character cards, compiled into the Worker bundle.
 *
 * The desktop reads `character/*.local.ts` from disk; a phone has no disk, and
 * the cards cannot be sent from the page either: they contain functions (the
 * life templates build their titles with template literals), and a function is
 * not structured-cloneable. So they are bundled here, where they are used.
 *
 * `import.meta.glob` is expanded by Vite and only matches files that exist, so
 * a clone without a local card bundles an empty object.
 */

import type { CharacterCard, LifePreset, LifeTemplateSet } from '@aigirl/shared'

type CardModule = { LOCAL_CHARACTERS?: readonly CharacterCard[] }
type PresetModule = { LOCAL_PRESETS?: Partial<Record<LifePreset, LifeTemplateSet>> }

const cardModules = import.meta.glob<CardModule>('../character/characters.local.ts', { eager: true })
const presetModules = import.meta.glob<PresetModule>('../character/life-presets.local.ts', { eager: true })

export interface BundledLocalCards {
  characters: readonly CharacterCard[]
  presets: Partial<Record<LifePreset, LifeTemplateSet>>
}

export function loadBundledLocalCards(): BundledLocalCards {
  const characters = Object.values(cardModules).flatMap(module => module.LOCAL_CHARACTERS ?? [])
  const presets = Object.assign({}, ...Object.values(presetModules).map(module => module.LOCAL_PRESETS ?? {}))
  return { characters, presets }
}
