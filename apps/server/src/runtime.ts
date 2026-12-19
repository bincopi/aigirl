import type { SqlDatabase } from './db/types'

import { CHARACTERS } from '@aigirl/shared'

import { createOpenAICompatibleClient } from './chat/client'
import { OpenAICompatibleRuntime } from './chat/openai'
import { OpenAIContextCompactor } from './context/compactor'
import { SqliteConversationStore } from './conversation/sqlite-store'
import { LifeEngine } from './life/engine'
import { MemoryExtractor } from './memory/extractor'
import { SqliteMemoryStore } from './memory/sqlite-store'
import { SqliteRelationshipStore } from './relationship/sqlite-store'
import { SpeechService } from './speech/service'
import { ModelUsageStore } from './usage'
import { buildCustomCard } from './character/custom'
import type { CustomCharacterInput } from './character/custom'

import type { Context } from 'hono'

import type { CharacterCard, CharacterSummary, LifePreset, LifeTemplateSet } from '@aigirl/shared'
import type { AppConfig } from './config'
import type { AttachmentStoreLike } from './attachments/types'
import type { SpeechSynthesizer } from './speech/types'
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
  usageStore: ModelUsageStore
}

/** Per-request bundle the routes read. */
export interface AppRuntime extends CharacterRuntime {
  conversationStore: SqliteConversationStore
  attachmentStore: AttachmentStoreLike
  /** The settings this runtime was built from; routes read them from here. */
  config: AppConfig
  /**
   * The open database behind every store above.
   *
   * Only the backup route needs it: exporting and importing whole tables
   * cannot be expressed through the per-character stores without pretending
   * their scoping does not exist. Every other route keeps using the stores.
   */
  database: SqlDatabase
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
  customCards?(): CharacterCard[]
  upsertCustomCard?(input: CustomCharacterInput): CharacterCard
  deleteCustomCard?(id: string): boolean
  cardById?(id: string): CharacterCard | undefined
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
  private readonly database: SqlDatabase
  private readonly config: AppConfig
  private readonly legacyJsonPath: string | undefined
  private readonly runtimes = new Map<string, CharacterRuntime>()
  /** Built-in cards plus any local, unpublished ones. */
  private characters: CharacterCard[]
  private readonly lifePresets: Partial<Record<LifePreset, LifeTemplateSet>>
  private readonly conversationStore: SqliteConversationStore
  private readonly attachmentStore: AttachmentStoreLike
  private readonly speechProviders: readonly SpeechSynthesizer[]
  private readonly client: ReturnType<typeof createOpenAICompatibleClient>

  /** Card served when a request does not name one (`CHARACTER_ID`). */
  readonly defaultCharacter: CharacterCard

  constructor(options: {
    database: SqlDatabase
    config: AppConfig
    legacyJsonPath?: string | undefined
    /** Extra cards this machine keeps outside the repository. */
    localCharacters?: readonly CharacterCard[]
    /** Template sets a local card names; see `character/local-presets`. */
    localPresets?: Partial<Record<LifePreset, LifeTemplateSet>>
    /** Where uploaded files live. Required: the desktop uses a directory, the phone OPFS. */
    attachmentStore: AttachmentStoreLike
    /** A pre-built model client (the desktop adds a proxy to it). */
    client?: ReturnType<typeof createOpenAICompatibleClient>
    /**
     * Speech providers in preference order.
     *
     * Required: the desktop supplies `desktopSpeechProviders` from its entry,
     * the phone supplies its own. Leaving it unset means "browser voice only",
     * so this module never imports a provider and stays Worker-safe.
     */
    speechProviders?: readonly SpeechSynthesizer[]
  }) {
    this.database = options.database
    this.config = options.config
    this.legacyJsonPath = options.legacyJsonPath
    this.characters = [...CHARACTERS, ...(options.localCharacters ?? [])]
    this.loadCustomCards()
    this.lifePresets = options.localPresets ?? {}
    this.defaultCharacter = this.find(options.config.characterId)
    this.conversationStore = new SqliteConversationStore(options.database)
    this.attachmentStore = options.attachmentStore
    this.speechProviders = options.speechProviders ?? []
    this.client = options.client ?? createOpenAICompatibleClient({
      apiKey: options.config.openaiApiKey,
      baseURL: options.config.openaiBaseUrl,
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
    return { ...runtime, conversationStore: this.conversationStore, attachmentStore: this.attachmentStore, config: this.config, database: this.database }
  }

  /** Ids the picker may offer, in card order. */
  get availableIds(): string[] {
    return this.characters.map(character => character.id)
  }

  private loadCustomCards(): void {
    try {
      const rows = this.database.prepare(
        'SELECT card_json FROM custom_characters ORDER BY created_at ASC',
      ).all() as Array<{ card_json: string }>
      for (const row of rows) {
        try {
          const card = JSON.parse(row.card_json) as CharacterCard
          if (card?.id && card?.name && !this.characters.some(item => item.id === card.id))
            this.characters.push(card)
        }
        catch { /* skip malformed card */ }
      }
    }
    catch { /* table may not exist in hand-built test databases */ }
  }

  customCards(): CharacterCard[] {
    const builtin = new Set(CHARACTERS.map(card => card.id))
    return this.characters.filter(card => !builtin.has(card.id))
  }

  cardById(id: string): CharacterCard | undefined {
    return this.characters.find(card => card.id === id)
  }

  upsertCustomCard(input: CustomCharacterInput): CharacterCard {
    const card = buildCustomCard(input)
    if (CHARACTERS.some(item => item.id === card.id))
      throw new Error('内置角色不能覆盖，换个 id。')
    const now = Date.now()
    this.database.prepare(`
      INSERT INTO custom_characters (id, card_json, created_at, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET card_json = excluded.card_json, updated_at = excluded.updated_at
    `).run(card.id, JSON.stringify(card), now, now)
    const index = this.characters.findIndex(item => item.id === card.id)
    if (index >= 0)
      this.characters[index] = card
    else
      this.characters.push(card)
    // Drop cached runtime so the edited persona takes effect immediately.
    this.runtimes.delete(card.id)
    return card
  }

  deleteCustomCard(id: string): boolean {
    if (CHARACTERS.some(item => item.id === id))
      return false
    const existing = this.database.prepare(
      'SELECT id FROM custom_characters WHERE id = ?',
    ).get(id) as { id?: string } | undefined
    if (!existing)
      return false
    this.database.prepare('DELETE FROM custom_characters WHERE id = ?').run(id)
    this.characters = this.characters.filter(card => card.id !== id)
    this.runtimes.delete(id)
    return true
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
    for (const runtime of this.runtimes.values()) {
      runtime.memoryExtractor.close()
      runtime.speech.close()
    }
  }

  private create(character: CharacterCard): CharacterRuntime {
    const config = this.config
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
    const usageStore = new ModelUsageStore(this.database, character.id)
    const memoryExtractor = new MemoryExtractor({
      ...(this.client ? { client: this.client } : {}),
      model: config.memoryExtractionModel || config.openaiModel,
      memoryStore,
      enabled: config.memoryExtractionEnabled,
      maxCandidates: config.memoryExtractionMaxCandidates,
      batchSize: config.memoryExtractionBatchSize,
      idleMs: config.memoryExtractionIdleMs,
      relationshipStore,
      characterId: character.id,
      database: this.database,
      usageStore,
    })
    // Resume extraction jobs a previous process left pending/running.
    memoryExtractor.start()
    const speech = new SpeechService({
      provider: config.ttsProvider,
      defaultVoice: config.ttsVoice || character.defaultVoice || '',
      defaultStyle: config.ttsStyle,
      providers: this.speechProviders,
    })
    // Built per character so the memory tools and the summary/compaction
    // writes point at this character's rows, not whichever store the first
    // request happened to arrive with.
    const runtime = new OpenAICompatibleRuntime({
      ...(this.client ? { client: this.client } : {}),
      defaultModel: config.openaiModel,
      fallbackModel: config.fallbackModel,
      memoryStore,
      memoryToolsEnabled: config.enableMemoryTools,
      baseURL: config.openaiBaseUrl,
      usageStore,
    })
    const compactor = new OpenAIContextCompactor({
      ...(this.client ? { client: this.client } : {}),
      defaultModel: config.openaiModel,
      ...(config.summaryModel ? { summaryModel: config.summaryModel } : {}),
      memoryStore,
      autoCompact: config.autoCompact,
      budgetTokens: config.contextBudgetTokens,
      targetTokens: config.contextTargetTokens,
      keepRecentMessages: config.keepRecentMessages,
      summaryMaxTokens: config.summaryMaxTokens,
      usageStore,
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
      usageStore,
    }
  }
}
