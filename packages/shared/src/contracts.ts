import type { EmotionName } from './emotions'
import type {
  ChatHistoryMessage,
  ChatStreamEvent,
  CharacterAsset,
  ConversationContext,
  MemoryEntry,
  MemoryInput,
  MemoryListOptions,
  MemorySearchQuery,
  MemoryStats,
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
  search(query: MemorySearchQuery): Promise<ScoredMemory[]>
  confirm(id: string): Promise<MemoryEntry | undefined>
  reject(id: string): Promise<boolean>
  correct(id: string, input: MemoryInput, reason?: string): Promise<MemoryEntry | undefined>
  forget(id: string): Promise<boolean>
  clear(): Promise<void>
  stats(): Promise<MemoryStats>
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

export interface AssetStore {
  list(characterId: string): Promise<CharacterAsset[]>
  put(asset: CharacterAsset): Promise<void>
  delete(characterId: string, emotion: EmotionName): Promise<void>
  clear(characterId: string): Promise<void>
}

export interface PlatformAdapter {
  readonly capabilities: RuntimeCapabilities
  readonly assetStore: AssetStore
  readonly conversationStore: ConversationStore
  readonly conversationContextStore: ConversationContextStore
}
