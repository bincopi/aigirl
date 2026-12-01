import type { EmotionName } from './emotions'

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  emotion?: EmotionName
  replyStatus?: 'pending' | 'answered' | 'failed' | 'stopped' | 'asleep' | undefined
}

export interface ChatHistoryMessage {
  id?: string | undefined
  role: 'user' | 'assistant'
  content: string
  createdAt?: number | undefined
}

export interface ChatRequest {
  messages: ChatHistoryMessage[]
  context?: ConversationContext | undefined
  conversationId?: string | undefined
  assistantMessageId?: string | undefined
  model?: string
  temperature?: number
  userName?: string
  autoCompact?: boolean
}

export interface ConversationContext {
  summary: string
  coveredMessageIds: string[]
  version: number
  estimatedTokens: number
  updatedAt: number
}

export interface CompactRequest {
  messages: ChatHistoryMessage[]
  context?: ConversationContext | undefined
  model?: string | undefined
  force?: boolean
}

export interface CompactResponse {
  context: ConversationContext
  compacted: boolean
  compactedCount: number
  factsSaved: number
  warning?: string | undefined
}

export interface TextStreamEvent {
  type: 'text'
  text: string
}

export interface EmotionStreamEvent {
  type: 'emotion'
  emotion: EmotionName
  intensity: number
}

export interface DelayStreamEvent {
  type: 'delay'
  seconds: number
}

export interface ToolStreamEvent {
  type: 'tool'
  name: string
  status: 'start' | 'done' | 'error'
  detail?: string
}

export interface DoneStreamEvent {
  type: 'done'
  /**
   * True when the provider stopped mid-reply. The partial text is still shown
   * to the user, but callers must not persist it as a normal reply or extract
   * memories from it.
   */
  truncated?: boolean
  /**
   * True when this was not a model turn at all but the fixed "she's asleep"
   * notice. The UI uses it to render the reply differently and to skip TTS.
   */
  asleep?: boolean
}

export interface ErrorStreamEvent {
  type: 'error'
  message: string
  code?: string
}

export interface ContextSummaryStreamEvent {
  type: 'context-summary'
  context: ConversationContext
  compactedCount: number
  factsSaved: number
}

export type ChatStreamEvent =
  | TextStreamEvent
  | EmotionStreamEvent
  | DelayStreamEvent
  | ToolStreamEvent
  | ContextSummaryStreamEvent
  | DoneStreamEvent
  | ErrorStreamEvent

export const MEMORY_TYPES = [
  'identity',
  'preference',
  'event',
  'relationship',
  'boundary',
  'promise',
  'profile',
  'state',
  'other',
] as const

export type MemoryType = (typeof MEMORY_TYPES)[number]

export const MEMORY_STATUSES = [
  'candidate',
  'active',
  'superseded',
  'corrected',
  'deleted',
] as const

export type MemoryStatus = (typeof MEMORY_STATUSES)[number]

export type MemorySensitivity = 'normal' | 'sensitive'

export interface MemoryEntry {
  id: string
  type: MemoryType
  level: 0 | 1 | 2 | 3
  description: string
  body: string
  tags: string[]
  status: MemoryStatus
  confidence: number
  importance: number
  stability: number
  sensitivity: MemorySensitivity
  needsConfirmation: boolean
  sourceMessageIds: string[]
  validFrom?: number | undefined
  validUntil?: number | undefined
  lastAccessedAt?: number | undefined
  accessCount: number
  createdAt: number
  updatedAt: number
  supersededBy?: string | undefined
  version: number
}

export interface MemoryInput {
  id?: string | undefined
  type?: MemoryType | undefined
  level?: 0 | 1 | 2 | 3 | undefined
  description: string
  body: string
  tags?: string[] | undefined
  status?: MemoryStatus | undefined
  confidence?: number | undefined
  importance?: number | undefined
  stability?: number | undefined
  sensitivity?: MemorySensitivity | undefined
  needsConfirmation?: boolean | undefined
  sourceMessageIds?: string[] | undefined
  validFrom?: number | undefined
  validUntil?: number | undefined
  createdAt?: number | undefined
  updatedAt?: number | undefined
}

export interface MemoryListOptions {
  status?: MemoryStatus | 'all' | MemoryStatus[]
  types?: MemoryType[]
  limit?: number
}

export interface MemorySearchQuery {
  text?: string
  types?: MemoryType[]
  levels?: number[]
  limit?: number
  now?: number
}

export interface ScoredMemory {
  memory: MemoryEntry
  score: number
  relevance: number
  freshness: number
}

export interface MemoryStats {
  active: number
  candidates: number
  total: number
}

export interface RuntimeCapabilities {
  chat: boolean
  browserTts: boolean
  serverTts: boolean
  realtimeVoice: boolean
  live2d: boolean
  cloudSync: boolean
  memoryTools: boolean
  contextCompaction: boolean
  memoryCandidates: boolean
  memoryExtraction: boolean
  life: boolean
}

export interface ContextRuntimeConfig {
  autoCompact: boolean
  budgetTokens: number
  targetTokens: number
  keepRecentMessages: number
  summaryModel: string
}

export interface PublicModelConfig {
  configured: boolean
  baseUrl: string
  model: string
}

export interface SpeechRuntimeConfig {
  /** Provider the server will actually use this run. */
  provider: 'edge' | 'azure'
  /** Voice used when a request does not name one. */
  defaultVoice: string
}

export type SpeechProviderId = 'edge' | 'azure'

export interface SpeechVoice {
  /** Provider-specific voice id, e.g. `zh-CN-XiaoxiaoNeural`. */
  id: string
  label: string
  locale: string
  gender: 'female' | 'male' | 'unknown'
  /** Voice styles the provider advertises for this voice, if any. */
  styles: string[]
  provider: SpeechProviderId
}

export interface TtsVoicesResponse {
  defaultVoice: string
  activeProvider: SpeechProviderId
  voices: SpeechVoice[]
}

/**
 * One entry of the character picker.
 *
 * Only what the picker needs: the full card (including the whole system prompt)
 * stays on the server, the browser never has a reason to hold it.
 */
export interface CharacterSummary {
  id: string
  name: string
  nameEn: string
  tagline: string
  /** Whether the stage has matching transparent art / Live2D. */
  hasArtwork: boolean
}

export interface CharacterListResponse {
  characters: CharacterSummary[]
  /** Card this server starts with when a request names none. */
  defaultId: string
}

export interface HealthResponse {
  ok: boolean
  character: {
    id: string
    name: string
    nameEn: string
    tagline: string
    greeting: string
    /** Whether this card has matching art; without it the stage shows an initial. */
    hasArtwork: boolean
    /** Time-of-day openers the card defines. */
    hourlyGreetings?: Partial<Record<'morning' | 'noon' | 'afternoon' | 'evening', string>>
    /** Opener chips for an empty transcript. */
    suggestions?: string[]
    /** Per-stage one-line descriptions for the settings panel. */
    stageGuide?: Partial<Record<'distant' | 'familiar' | 'close' | 'lover' | 'devoted', string>>
    /** Per-stage label overrides (e.g. "恋人" renamed for a particular card). */
    stageLabels?: Partial<Record<'distant' | 'familiar' | 'close' | 'lover' | 'devoted', string>>
    /** Closing rules shown under the stage list. */
    stageNote?: string
  }
  capabilities: RuntimeCapabilities
  context: ContextRuntimeConfig
  model: PublicModelConfig
  speech: SpeechRuntimeConfig
  memoryCount: number
  candidateCount: number
  /**
   * Which character this response is about, and which one the server uses when
   * a request names none. The page needs both to decide whether a stale stored
   * id should be dropped.
   */
  characters: {
    defaultId: string
    available: string[]
  }
}
