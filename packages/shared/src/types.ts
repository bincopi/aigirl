import type { EmotionName } from './emotions'

export const CHAT_ATTACHMENT_KINDS = ['image', 'text', 'file'] as const

export type ChatAttachmentKind = (typeof CHAT_ATTACHMENT_KINDS)[number]

/**
 * One file the user sent with a message.
 *
 * Only metadata travels in the chat payload; the bytes live on the server under
 * `data/attachments/<character id>/<id>`. A data URL would bloat localStorage
 * (about 5 MB total for the whole origin) and be re-sent with every request.
 */
export interface ChatAttachment {
  id: string
  kind: ChatAttachmentKind
  name: string
  mimeType: string
  size: number
}

export function isChatAttachment(value: unknown): value is ChatAttachment {
  if (!value || typeof value !== 'object')
    return false
  const attachment = value as Record<string, unknown>
  return typeof attachment.id === 'string'
    && attachment.id.length > 0
    && CHAT_ATTACHMENT_KINDS.includes(attachment.kind as ChatAttachmentKind)
    && typeof attachment.name === 'string'
    && typeof attachment.mimeType === 'string'
    && typeof attachment.size === 'number'
    && Number.isFinite(attachment.size)
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  emotion?: EmotionName
  replyStatus?: 'pending' | 'answered' | 'failed' | 'stopped' | 'asleep' | undefined
  /** Files sent with this message; see `ChatAttachment`. */
  attachments?: ChatAttachment[] | undefined
  favorite?: boolean | undefined
}

export interface ChatHistoryMessage {
  id?: string | undefined
  role: 'user' | 'assistant'
  content: string
  createdAt?: number | undefined
  attachments?: ChatAttachment[] | undefined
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

export const MEMORY_TEMPORAL_STATUSES = ['scheduled', 'done', 'cancelled', 'expired'] as const
export type MemoryTemporalStatus = (typeof MEMORY_TEMPORAL_STATUSES)[number]

export const MEMORY_TEMPORAL_PRECISIONS = ['exact', 'day', 'month', 'year', 'approx'] as const
export type MemoryTemporalPrecision = (typeof MEMORY_TEMPORAL_PRECISIONS)[number]

export const MEMORY_RECURRENCE_FREQUENCIES = ['daily', 'weekly', 'monthly', 'yearly'] as const
export type MemoryRecurrenceFrequency = (typeof MEMORY_RECURRENCE_FREQUENCIES)[number]

export interface MemoryRecurrence {
  frequency: MemoryRecurrenceFrequency
  interval: number
  until?: number | undefined
}

/** What an extracted fact should do to the memories that already exist. */
export const MEMORY_EXTRACTION_ACTIONS = [
  'create',
  'update',
  'correct',
  'merge',
  'ignore',
  'conflict',
] as const

export type MemoryExtractionAction = (typeof MEMORY_EXTRACTION_ACTIONS)[number]

/**
 * A replacement that is waiting for the user to confirm the new fact.
 *
 * The old memory stays active while the candidate is pending. Confirming the
 * candidate applies this action in the same transaction, so the two versions
 * never both count as current facts.
 */
export interface MemoryPendingAction {
  action: Exclude<MemoryExtractionAction, 'create' | 'ignore'>
  targetMemoryId?: string | undefined
  relatedMemoryIds: string[]
  reason?: string | undefined
}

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
  /** Exact user wording that produced this memory, when extraction supplied it. */
  evidence?: string | undefined
  /** Replacement/conflict resolution to apply if this candidate is confirmed. */
  pendingAction?: MemoryPendingAction | undefined
  validFrom?: number | undefined
  validUntil?: number | undefined
  /** When an event happens/happened, distinct from when the fact was learned. */
  eventAt?: number | undefined
  /** When a promise/reminder is due. */
  dueAt?: number | undefined
  temporalStatus?: MemoryTemporalStatus | undefined
  /** Original wording such as “下周二” or “去年”, kept for auditability. */
  temporalExpression?: string | undefined
  temporalPrecision?: MemoryTemporalPrecision | undefined
  timezone?: string | undefined
  recurrence?: MemoryRecurrence | undefined
  temporalCompletedAt?: number | undefined
  lastAccessedAt?: number | undefined
  accessCount: number
  createdAt: number
  updatedAt: number
  supersededBy?: string | undefined
  version: number
  /** User explicitly marked this basic profile fact shareable across characters. */
  shared?: boolean | undefined
}

export type MemoryWriteSource = 'manual' | 'extractor' | 'tool' | 'compactor' | 'system'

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
  shared?: boolean | undefined
  needsConfirmation?: boolean | undefined
  sourceMessageIds?: string[] | undefined
  evidence?: string | undefined
  pendingAction?: MemoryPendingAction | undefined
  validFrom?: number | undefined
  validUntil?: number | undefined
  eventAt?: number | undefined
  dueAt?: number | undefined
  temporalStatus?: MemoryTemporalStatus | undefined
  temporalExpression?: string | undefined
  temporalPrecision?: MemoryTemporalPrecision | undefined
  timezone?: string | undefined
  recurrence?: MemoryRecurrence | undefined
  temporalCompletedAt?: number | undefined
  createdAt?: number | undefined
  updatedAt?: number | undefined
  /** Internal provenance used by the server-side write policy; not accepted from the memory API. */
  source?: MemoryWriteSource | undefined
  /** The user explicitly asked for this fact to be remembered. */
  explicitUserRequest?: boolean | undefined
  /** A person re-adding a forgotten fact by hand overrides its suppression fingerprint. */
  allowSuppressed?: boolean | undefined
}

export interface MemoryListOptions {
  status?: MemoryStatus | 'all' | MemoryStatus[]
  types?: MemoryType[]
  limit?: number
  offset?: number | undefined
  /** Full-text query over description/body/tags/evidence. */
  query?: string | undefined
  /** Reference time for lazy temporal-status transitions. */
  now?: number | undefined
}

export interface MemorySearchQuery {
  text?: string
  /** Recent conversation context, weighted below the latest message. */
  contextText?: string | undefined
  types?: MemoryType[]
  levels?: number[]
  limit?: number
  now?: number
  /** Search itself never reinforces; only actual reads/use do. */
  reinforce?: boolean | undefined
  /** Include done/cancelled/expired temporal memories at full weight. */
  includeTemporalHistory?: boolean | undefined
  /** Explicit memory search may surface weak FTS matches chat recall rejects. */
  includeWeakMatches?: boolean | undefined
}

export type MemoryRecallLayer = 'core' | 'followup' | 'topic' | 'experience'

export interface ScoredMemory {
  memory: MemoryEntry
  score: number
  relevance: number
  freshness: number
  layer?: MemoryRecallLayer | undefined
}

export interface MemorySourceContext {
  memoryId: string
  evidence?: string | undefined
  conversationId: string | null
  focusMessageId: string | null
  messages: ChatMessage[]
  missingMessageIds: string[]
}

export interface MemoryStats {
  active: number
  candidates: number
  total: number
  followUps?: number | undefined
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
  provider: SpeechProviderId
  /** Voice used when a request does not name one. */
  defaultVoice: string
}

/**
 * Which engine produced (or will produce) the audio.
 *
 * The two built-ins are the ones the server ships; the open string lets a
 * phone build plug in a third-party HTTP provider without the client having to
 * be rebuilt to know its name.
 */
export type SpeechProviderId = 'edge' | 'azure' | (string & {})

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
