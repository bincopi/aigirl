import type { EmotionName } from './emotions'
import type {
  ChatHistoryMessage,
  ChatStreamEvent,
  ConversationContext,
  MemoryEntry,
  MemoryInput,
  MemoryListOptions,
  MemorySearchQuery,
  MemoryStats,
  MemoryTemporalStatus,
  RuntimeCapabilities,
  ScoredMemory,
} from './types'

export interface ChatProvider {
  readonly id: string
  readonly label: string
  readonly capabilities: {
    streaming: boolean
    tools: boolean
    realtime: boolean
  }
  stream(input: {
    systemPrompt: string
    messages: ChatHistoryMessage[]
    tools?: unknown
    signal: AbortSignal
  }): AsyncIterable<ChatStreamEvent>
}

export interface SpeechProvider {
  readonly id: string
  readonly label: string
  readonly capabilities: {
    streaming: boolean
    ssml: boolean
    voiceSelection: boolean
  }
  isAvailable(): boolean
  speak(text: string, signal?: AbortSignal): Promise<void>
  stop(): void
}

export interface RealtimeVoiceAdapter {
  readonly id: string
  readonly available: boolean
  connect(): Promise<void>
  disconnect(): Promise<void>
}

export interface AvatarRenderer {
  readonly kind: 'tachie' | 'live2d' | 'vrm' | 'spine'
  setEmotion(emotion: EmotionName, intensity?: number): void
  setSpeaking(speaking: boolean): void
  dispose(): void
}

export interface MemoryStore {
  list(options?: MemoryListOptions): Promise<MemoryEntry[]>
  read(id: string): Promise<MemoryEntry | undefined>
  write(input: MemoryInput): Promise<MemoryEntry>
  /** Synchronous write for use inside `transaction`. */
  writeNow(input: MemoryInput): MemoryEntry
  readNow(id: string): MemoryEntry | undefined
  isSuppressedNow(description: string, body: string): boolean
  search(query: MemorySearchQuery): Promise<ScoredMemory[]>
  confirm(id: string): Promise<MemoryEntry | undefined>
  reject(id: string): Promise<boolean>
  correct(id: string, input: MemoryInput, reason?: string): Promise<MemoryEntry | undefined>
  forget(id: string): Promise<boolean>
  /** Mark an old fact as replaced by a newer one, keeping it as history. */
  supersede(
    id: string,
    replacementId: string,
    relation?: 'supersedes' | 'corrects' | 'merged_into' | 'conflicts_with',
    status?: 'superseded' | 'corrected',
  ): Promise<boolean>
  supersedeNow(
    id: string,
    replacementId: string,
    relation: 'supersedes' | 'corrects' | 'merged_into' | 'conflicts_with',
    status: 'superseded' | 'corrected',
  ): boolean
  /** Run synchronous store writes atomically; nested calls join the outer unit. */
  transaction<T>(work: () => T): T
  isSuppressed(description: string, body: string): Promise<boolean>
  clear(): Promise<void>
  stats(): Promise<MemoryStats>
  setTemporalStatus(
    id: string,
    status: MemoryTemporalStatus,
    now?: number,
  ): Promise<MemoryEntry | undefined>
  /** Scheduled events/promises that are overdue or due within the window. */
  followUps(now?: number, limit?: number): Promise<MemoryEntry[]>
  /** Apply due temporal transitions; returns how many memories changed. */
  refreshTemporalStatuses(now?: number): Promise<number>
  /** Reinforce only memories that were actually read or injected as used. */
  reinforce(ids: string[], now?: number): Promise<void>
}

export interface ConversationStore {
  load(): Promise<import('./types').ChatMessage[]>
  save(messages: import('./types').ChatMessage[]): Promise<void>
  clear(): Promise<void>
}

export interface ConversationContextStore {
  load(): Promise<ConversationContext | null>
  save(context: ConversationContext | null): Promise<void>
  clear(): Promise<void>
}

export interface PlatformAdapter {
  readonly capabilities: RuntimeCapabilities
  readonly conversationStore: ConversationStore
  readonly conversationContextStore: ConversationContextStore
}
