import { create } from 'zustand'

import { EMOTIONS } from '@aigirl/shared'

import type { CharacterCard, HealthResponse } from '@aigirl/shared'

import { fetchCharacters, fetchHealth } from '../lib/api'
import { setActiveCharacterId } from '../lib/active-character'
import { isNativeShell } from '../lib/native'
import { apiBase } from '../lib/server-base'
import { syncChatCharacter, useChatStore } from './useChatStore'

import type { CharacterSummary } from '@aigirl/shared'

/**
 * The chat card for the character `/health` just described.
 *
 * The browser never loads the full card (system prompts stay on the server),
 * so this is the subset the page renders. `relationship` is filled in by the
 * relationship store, which only needs the two display fields below.
 */
export function characterFromHealth(health: HealthResponse): CharacterCard {
  return {
    id: health.character.id,
    name: health.character.name,
    nameEn: health.character.nameEn,
    tagline: health.character.tagline,
    greeting: health.character.greeting,
    systemPrompt: '',
    emotionSlots: EMOTIONS,
    avatar: { kind: 'tachie', requiresTransparentImage: health.character.hasArtwork },
    ...(health.character.hourlyGreetings ? { hourlyGreetings: health.character.hourlyGreetings } : {}),
    ...(health.character.suggestions ? { suggestions: health.character.suggestions } : {}),
    ...(health.character.stageGuide || health.character.stageLabels || health.character.stageNote
      ? {
          relationship: {
            ...(health.character.stageGuide ? { guide: health.character.stageGuide } : {}),
            ...(health.character.stageLabels ? { labels: health.character.stageLabels } : {}),
            ...(health.character.stageNote ? { note: health.character.stageNote } : {}),
          },
        }
      : {}),
  }
}

/**
 * What to tell the user when `/health` could not be reached.
 *
 * Inside the APK with no address saved, every request goes to the WebView's own
 * origin and comes back as a 404 or a network error. Left alone, the first
 * screen would read "请求失败（404）" with no way forward.
 */
function describeLoadError(error: unknown): string {
  if (isNativeShell() && !apiBase())
    return '还没有填写服务器地址。打开 设置 → 模型 → 服务器地址，填上电脑的地址。'
  return error instanceof Error ? error.message : '无法连接服务端。'
}

interface HealthState {
  health: HealthResponse | null
  /** Every card the picker may offer, from `/characters`. */
  characters: CharacterSummary[]
  defaultCharacterId: string
  loading: boolean
  error: string | null
  load: () => Promise<void>
  /**
   * Switch the page to another character.
   *
   * Only knows the id; the full card comes back with the fresh `/health`
   * answer, which also refreshes memory counts and the current relationship.
   */
  useCharacter: (id: string) => Promise<void>
}

export const useHealthStore = create<HealthState>((set, get) => ({
  health: null,
  characters: [],
  defaultCharacterId: 'mai',
  loading: false,
  error: null,
  async load() {
    set({ loading: true, error: null })
    try {
      const health = await fetchHealth()
      // The header told the server which card to answer with; the page adopts
      // it so a stale stored id that fell back to the default is corrected.
      setActiveCharacterId(health.character.id)
      // Switch the transcript to the confirmed card. Hydration is started by
      // App right after this resolves, and `useCharacter` consults the live
      // store, so a stale id has already been corrected by then.
      void syncChatCharacter(health.character.id, characterFromHealth(health))
      set({
        health,
        defaultCharacterId: health.characters.defaultId,
        loading: false,
      })
      // The catalogue is only needed once the server answers; a failure here
      // must not turn a working chat into an error screen.
      if (get().characters.length === 0) {
        void fetchCharacters()
          .then(list => set({ characters: list.characters }))
          .catch(() => {})
      }
    }
    catch (error) {
      set({
        loading: false,
        error: describeLoadError(error),
      })
    }
  },
  async useCharacter(id) {
    if (id === get().health?.character.id) {
      setActiveCharacterId(id)
      return
    }
    // Point the page at the new card first: the chat store rewrites its
    // transcript and storage slots, and `/health` must then be fetched with the
    // new id so counts, relationship and dialogue belong to her.
    setActiveCharacterId(id)
    await get().load()
    const health = get().health
    if (health && health.character.id === id)
      await useChatStore.getState().useCharacter(characterFromHealth(health))
  },
}))
