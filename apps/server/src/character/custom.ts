import { EMOTIONS } from '@aigirl/shared'
import type { CharacterCard } from '@aigirl/shared'

/**
 * User-created character cards, stored in SQLite and editable in the UI.
 * Also understands SillyTavern-style chara_card_v2 JSON so cards from other
 * tools can be imported; export writes both our fields and a v2-compatible
 * `data` block.
 */

export interface CustomCharacterInput {
  id?: string | undefined
  name: string
  nameEn?: string | undefined
  tagline?: string | undefined
  greeting?: string | undefined
  systemPrompt: string
  suggestions?: string[] | undefined
  defaultVoice?: string | undefined
  live2dModelId?: string | undefined
  timezone?: string | undefined
  boundaries?: string | undefined
}

export function slugifyCharacterId(name: string): string {
  const ascii = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return ascii || `char-${Math.abs(hashCode(name)).toString(36)}`
}

function hashCode(value: string): number {
  let hash = 0
  for (let index = 0; index < value.length; index += 1)
    hash = (hash * 31 + value.charCodeAt(index)) | 0
  return hash
}

export function buildCustomCard(input: CustomCharacterInput): CharacterCard {
  const id = (input.id?.trim() || slugifyCharacterId(input.name))
    .replace(/[^A-Za-z0-9_-]/g, '-')
    .slice(0, 64)
  const boundaries = input.boundaries?.trim()
  return {
    id,
    name: input.name.trim().slice(0, 40),
    nameEn: (input.nameEn?.trim() || input.name.trim()).slice(0, 60),
    tagline: (input.tagline?.trim() || '').slice(0, 120),
    greeting: (input.greeting?.trim() || '你好，今天想聊什么？').slice(0, 300),
    systemPrompt: [
      input.systemPrompt.trim().slice(0, 12000),
      boundaries ? `\n\n## 边界\n${boundaries.slice(0, 2000)}` : '',
      input.timezone ? `\n\n你所在的时区是 ${input.timezone}。` : '',
    ].join(''),
    emotionSlots: EMOTIONS,
    avatar: { kind: 'tachie', requiresTransparentImage: false },
    ...(input.suggestions?.length
      ? { suggestions: input.suggestions.map(item => item.slice(0, 120)).slice(0, 6) }
      : {}),
    ...(input.defaultVoice?.trim() ? { defaultVoice: input.defaultVoice.trim() } : {}),
    ...(input.live2dModelId?.trim() ? { live2dModelId: input.live2dModelId.trim() } : {}),
    ...(input.timezone?.trim() ? { timezone: input.timezone.trim() } : {}),
  }
}

/** Accept our export format or a SillyTavern chara_card_v2/v3 JSON. */
export function parseCharacterCardImport(raw: unknown): CustomCharacterInput | undefined {
  if (!raw || typeof raw !== 'object')
    return undefined
  const root = raw as Record<string, unknown>
  const data = (root.data && typeof root.data === 'object'
    ? root.data as Record<string, unknown>
    : root)
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  if (!name)
    return undefined
  const description = typeof data.description === 'string' ? data.description : ''
  const personality = typeof data.personality === 'string' ? data.personality : ''
  const scenario = typeof data.scenario === 'string' ? data.scenario : ''
  const systemPrompt = typeof data.systemPrompt === 'string' && data.systemPrompt.trim()
    ? data.systemPrompt
    : typeof data.system_prompt === 'string' && data.system_prompt.trim()
      ? data.system_prompt
      : [description, personality, scenario].filter(Boolean).join('\n\n')
  if (!systemPrompt.trim())
    return undefined
  const greeting = typeof data.greeting === 'string'
    ? data.greeting
    : typeof data.first_mes === 'string'
      ? data.first_mes
      : undefined
  return {
    ...(typeof data.id === 'string' ? { id: data.id } : {}),
    name,
    ...(typeof data.nameEn === 'string' ? { nameEn: data.nameEn } : {}),
    ...(typeof data.tagline === 'string'
      ? { tagline: data.tagline }
      : typeof data.creator_notes === 'string'
        ? { tagline: data.creator_notes.slice(0, 120) }
        : {}),
    ...(greeting ? { greeting } : {}),
    systemPrompt,
    ...(Array.isArray(data.suggestions)
      ? { suggestions: data.suggestions.filter((item): item is string => typeof item === 'string') }
      : {}),
    ...(typeof data.defaultVoice === 'string' ? { defaultVoice: data.defaultVoice } : {}),
    ...(typeof data.live2dModelId === 'string' ? { live2dModelId: data.live2dModelId } : {}),
    ...(typeof data.timezone === 'string' ? { timezone: data.timezone } : {}),
  }
}

export function exportCharacterCard(card: CharacterCard): Record<string, unknown> {
  return {
    format: 'aigirl-character',
    version: 1,
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      id: card.id,
      name: card.name,
      nameEn: card.nameEn,
      tagline: card.tagline,
      greeting: card.greeting,
      first_mes: card.greeting,
      description: card.tagline,
      systemPrompt: card.systemPrompt,
      system_prompt: card.systemPrompt,
      suggestions: card.suggestions ?? [],
      defaultVoice: card.defaultVoice ?? '',
      live2dModelId: card.live2dModelId ?? '',
      timezone: card.timezone ?? '',
    },
  }
}
