import type { DatabaseSync } from 'node:sqlite'

import { CHARACTERS } from '@aigirl/shared'

import { createOpenAICompatibleClient } from './chat/client'
import { OpenAICompatibleRuntime } from './chat/openai'
import { OpenAIContextCompactor } from './context/compactor'
import { SqliteConversationStore } from './conversation/sqlite-store'
import { env } from './env'
import { LifeEngine } from './life/engine'
import { MemoryExtractor } from './memory/extractor'
import { SqliteMemoryStore } from './memory/sqlite-store'
import { SqliteRelationshipStore } from './relationship/sqlite-store'
import { SpeechService } from './speech/service'

import type { Context } from 'hono'

import type { CharacterCard, CharacterSummary, LifePreset, LifeTemplateSet } from '@aigirl/shared'
import type { ContextCompactorLike } from './context/compactor'

/**
 * Header the client uses to say which character a request is about.
 *
 * The picker lives in the browser, so the choice travels per request instead of
 * as server-side mutable state: two tabs can talk to two different characters
 * without fighting, and a reload cannot silently land on the other persona. A
 * request without the header resolves to the server's `CHARACTER_ID` card.
 */
export const CHARACTER_HEADER = 'X-Character-Id'

/**
 * Everything one character's requests need.
 *
 * Every store below is keyed by character id, so one bundle per character is
 * both correct and cheap: one card's memory store physically cannot read
 * another's rows, which is the property that matters. The model client and the
 * conversation store are character-agnostic and live on the hub.
 */
export interface CharacterRuntime {
  character: CharacterCard
  memoryStore: SqliteMemoryStore
  memoryExtractor: MemoryExtractor
  relationshipStore: SqliteRelationshipStore
  lifeEngine: LifeEngine
  speech: SpeechService
  runtime: OpenAICompatibleRuntime
  compactor: ContextCompactorLike
}

/** Per-request bundle the routes read. */
export interface AppRuntime extends CharacterRuntime {
  conversationStore: SqliteConversationStore
}

export interface AppEnv {
  Variables: {
    runtime: AppRuntime
  }
}

/**
 * The part of the hub the app needs.
 *
 * A narrow interface so tests can hand `createApp` a hub that resolves to
 * hand-built stores instead of opening a database per assertion.
 */
export interface CharacterHubLike {
  readonly defaultCharacter: CharacterCard
  readonly availableIds: string[]
  /** What the picker shows: one summary per card, built-in and local. */
  list(): CharacterSummary[]
  resolve(characterId: string | null | undefined): AppRuntime
  close?(): void
}

/**
 * Resolve a request's runtime, falling back to the configured default card.
 *
 * Shared by the app middleware and the tests so both exercise the same path.
 */
export function resolveRequestRuntime(hub: CharacterHubLike, header: string | undefined): AppRuntime {
  return hub.resolve(header)
}

/** Read the per-request bundle a route was handed. */
export function runtimeOf(c: Context<AppEnv>): AppRuntime {
  return c.get('runtime')
}

/**
 * Lazily builds and caches one runtime per character id.
 *
 * A runtime is created on first use rather than for every card at boot: a
 * persona nobody opens should not open Edge sockets or run the legacy memory
 * migration.
 */
export class CharacterHub implements CharacterHubLike {
  private readonly database: DatabaseSync
  private readonly legacyJsonPath: string | undefined
  private readonly runtimes = new Map<string, CharacterRuntime>()
  /** Built-in cards plus any local, unpublished ones. */
  private readonly characters: readonly CharacterCard[]
  private readonly lifePresets: Partial<Record<LifePreset, LifeTemplateSet>>
  private readonly conversationStore: SqliteConversationStore
  private readonly client: ReturnType<typeof createOpenAICompatibleClient>

  /** Card served when a request does not name one (`CHARACTER_ID`). */
  readonly defaultCharacter: CharacterCard

  constructor(options: {
    database: DatabaseSync
    legacyJsonPath?: string | undefined
    characterId: string
    /** Extra cards this machine keeps outside the repository. */
    localCharacters?: readonly CharacterCard[]
    /** Template sets a local card names; see `character/local-presets`. */
    localPresets?: Partial<Record<LifePreset, LifeTemplateSet>>
  }) {
    this.database = options.database
    this.legacyJsonPath = options.legacyJsonPath
    this.characters = [...CHARACTERS, ...(options.localCharacters ?? [])]
    this.lifePresets = options.localPresets ?? {}
    this.defaultCharacter = this.find(options.characterId)
    this.conversationStore = new SqliteConversationStore(options.database)
    this.client = createOpenAICompatibleClient({
      apiKey: env.OPENAI_API_KEY,
      baseURL: env.OPENAI_BASE_URL,
      ...(env.OPENAI_PROXY_URL?.trim() ? { proxyUrl: env.OPENAI_PROXY_URL.trim() } : {}),
    })
  }

  /**
   * Resolve a request's character id.
   *
   * An unknown id (a stale stored slot, a typo) falls back to the configured
   * default instead of failing the request, so a page with an old selection
   * still works rather than looking broken.
   */
  resolve(characterId: string | null | undefined): AppRuntime {
    const id = characterId?.trim()
    const character = id ? this.find(id) : this.defaultCharacter
    let runtime = this.runtimes.get(character.id)
    if (!runtime) {
      runtime = this.create(character)
      this.runtimes.set(character.id, runtime)
    }
    return { ...runtime, conversationStore: this.conversationStore }
  }

  /** Ids the picker may offer, in card order. */
  get availableIds(): string[] {
    return this.characters.map(character => character.id)
  }

  list(): CharacterSummary[] {
    return this.characters.map(character => ({
      id: character.id,
      name: character.name,
      nameEn: character.nameEn,
      tagline: character.tagline,
      hasArtwork: character.avatar.requiresTransparentImage,
    }))
  }

  private find(id: string): CharacterCard {
    return this.characters.find(character => character.id === id) ?? this.defaultCharacter
  }

  /** Speech services own Edge sockets / Azure token caches; close them all. */
  close(): void {
    for (const runtime of this.runtimes.values())
      runtime.speech.close()
  }

  private create(character: CharacterCard): CharacterRuntime {
    const memoryStore = new SqliteMemoryStore(this.database, {
      ...(this.legacyJsonPath ? { legacyJsonPath: this.legacyJsonPath } : {}),
      characterId: character.id,
    })
    const relationshipStore = new SqliteRelationshipStore(this.database, {
      ...(character.relationship?.initialAffinity !== undefined
        ? { initialAffinity: character.relationship.initialAffinity }
        : {}),
      ...(character.relationship?.labels ? { labels: character.relationship.labels } : {}),
    })
    const lifeEngine = new LifeEngine(
      this.database,
      character.id,
      1,
      character.lifePreset,
      character.lifeTemplate
        ?? (character.lifePreset ? this.lifePresets[character.lifePreset] : undefined),
    )
    const memoryExtractor = new MemoryExtractor({
      ...(this.client ? { client: this.client } : {}),
      model: env.MEMORY_EXTRACTION_MODEL || env.OPENAI_MODEL,
      memoryStore,
      enabled: env.MEMORY_EXTRACTION_ENABLED,
      maxCandidates: env.MEMORY_EXTRACTION_MAX_CANDIDATES,
      relationshipStore,
      characterId: character.id,
    })
    const speech = new SpeechService({
      provider: env.TTS_PROVIDER,
      defaultVoice: env.TTS_VOICE || character.defaultVoice || '',
      defaultStyle: env.TTS_STYLE,
      azureKey: env.AZURE_SPEECH_KEY,
      azureRegion: env.AZURE_SPEECH_REGION,
    })
    // Built per character so the memory tools and the summary/compaction
    // writes point at this character's rows, not whichever store the first
    // request happened to arrive with.
    const runtime = new OpenAICompatibleRuntime({
      ...(this.client ? { client: this.client } : {}),
      defaultModel: env.OPENAI_MODEL,
      memoryStore,
      memoryToolsEnabled: env.ENABLE_MEMORY_TOOLS,
      baseURL: env.OPENAI_BASE_URL,
    })
    const compactor = new OpenAIContextCompactor({
      ...(this.client ? { client: this.client } : {}),
      defaultModel: env.OPENAI_MODEL,
      ...(env.SUMMARY_MODEL ? { summaryModel: env.SUMMARY_MODEL } : {}),
      memoryStore,
      autoCompact: env.AUTO_COMPACT,
      budgetTokens: env.CONTEXT_BUDGET_TOKENS,
      targetTokens: env.CONTEXT_TARGET_TOKENS,
      keepRecentMessages: env.KEEP_RECENT_MESSAGES,
      summaryMaxTokens: env.SUMMARY_MAX_TOKENS,
    })

    return {
      character,
      memoryStore,
      memoryExtractor,
      relationshipStore,
      lifeEngine,
      speech,
      runtime,
      compactor,
    }
  }
}
