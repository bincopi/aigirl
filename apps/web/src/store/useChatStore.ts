import { create } from 'zustand'

import type { CharacterCard, ChatMessage, ConversationContext, EmotionName } from '@aigirl/shared'

import {
  DEFAULT_CHARACTER_ID,
  DEFAULT_EMOTION,
  findCharacter,
  greetingForHour,
  normalizeAssistantText,
  pruneContext,
} from '@aigirl/shared'

import { compactContext, streamChat } from '../lib/api'
import { restoreActiveCharacterId, setActiveCharacterId } from '../lib/active-character'
import { createLocalConversationStore, recoverConversationFromServer } from '../lib/conversation'
import { createLocalConversationContextStore } from '../lib/conversation-context'
import { createConversationIdStore } from '../lib/conversation-id'
import { speakReply, stopReplySpeech } from '../lib/speech'
import { useMemoryStore } from './useMemoryStore'
import { useRelationshipStore } from './useRelationshipStore'
import { useSettingsStore } from './useSettingsStore'

function createMessage(role: ChatMessage['role'], content: string): ChatMessage {
  return {
    id: crypto.randomUUID(),
    role,
    content,
    createdAt: Date.now(),
  }
}

interface ChatSession {
  character: CharacterCard
  conversations: ReturnType<typeof createLocalConversationStore>
  contexts: ReturnType<typeof createLocalConversationContextStore>
  ids: ReturnType<typeof createConversationIdStore>
}

function createSession(character: CharacterCard): ChatSession {
  return {
    character,
    conversations: createLocalConversationStore(character.id),
    contexts: createLocalConversationContextStore(character.id),
    ids: createConversationIdStore(character.id),
  }
}

/**
 * Which character this tab is talking to.
 *
 * The page owns the choice (the picker); `/health` confirms it and corrects a
 * stale stored id. The card picked on a previous visit is adopted right here,
 * synchronously, so the first paint already shows her name and greeting instead
 * of the default card flashing first. Requests carry the id separately; this
 * module only keeps the right transcript/storage slots in sync with it.
 *
 * A locally kept card (one this public checkout does not know about) starts as
 * the built-in placeholder; `/health` replaces it with the server's card before
 * the first paint that matters.
 */
let session: ChatSession = createSession(findCharacter(restoreActiveCharacterId() ?? DEFAULT_CHARACTER_ID))

/**
 * Point the chat at the character the server reported.
 *
 * Called once per health load, and awaited: `hydrate()` starts right after, so
 * a switch that was not awaited could leave the transcript reading the previous
 * card's storage. A no-op when the id already matches, so a re-check of
 * `/health` does not wipe the transcript.
 */
export async function syncChatCharacter(
  characterId: string,
  character: CharacterCard = findCharacter(characterId),
): Promise<void> {
  if (characterId === session.character.id)
    return
  await useChatStore.getState().useCharacter(character)
}

function initialMessages(character: CharacterCard = session.character): ChatMessage[] {
  return [createMessage('assistant', greetingForHour(character))]
}

/**
 * Combine this tab's messages with anything newer written by another tab.
 *
 * localStorage is shared across tabs but nothing tells a tab that another one
 * appended. Without this, sending a message in an older tab overwrites the
 * newer tab's history. Ordering by createdAt and de-duplicating by id keeps
 * both sides' messages.
 */
async function mergeNewerLocalMessages(current: ChatMessage[]): Promise<ChatMessage[]> {
  const stored = await session.conversations.load().catch(() => [])
  if (stored.length === 0)
    return current

  const byId = new Map<string, ChatMessage>()
  for (const message of [...current, ...stored])
    byId.set(message.id, message)

  return [...byId.values()].sort((left, right) => left.createdAt - right.createdAt)
}

interface ChatState {
  messages: ChatMessage[]
  conversationId: string
  hydrated: boolean
  streaming: boolean
  speaking: boolean
  emotion: EmotionName
  toolStatus: string | null
  error: string | null
  context: ConversationContext | null
  compacting: boolean
  contextWarning: string | null
  /** The card this tab is talking to (from `/health`). */
  character: CharacterCard
  /** Adopt a different character and reload her transcript. */
  useCharacter: (character: CharacterCard) => Promise<void>
  hydrate: () => Promise<void>
  send: (content: string) => Promise<void>
  stop: () => void
  stopSpeech: () => void
  clearError: () => void
  compactNow: () => Promise<void>
  clearContextSummary: () => Promise<void>
  clearContextWarning: () => void
  clear: () => Promise<void>
  setEmotion: (emotion: EmotionName) => void
}

let abortController: AbortController | null = null
/** Guards against two callers hydrating the same character at once. */
let hydrating = false

export const useChatStore = create<ChatState>((set, get) => ({
  messages: [],
  conversationId: '',
  hydrated: false,
  streaming: false,
  speaking: false,
  emotion: DEFAULT_EMOTION,
  toolStatus: null,
  error: null,
  context: null,
  compacting: false,
  contextWarning: null,
  character: session.character,

  async useCharacter(character) {
    // Comparing against the store, not the module session: after hydration
    // starts the two are the same, but a second `/health` response must not
    // abort the in-flight hydrate of the same character.
    if (character.id === get().character.id) {
      setActiveCharacterId(character.id)
      return
    }
    abortController?.abort()
    abortController = null
    stopReplySpeech()
    session = createSession(character)
    // Every request from here on must be answered by the new character, not
    // whichever one the previous transcript belonged to.
    setActiveCharacterId(character.id)
    set({
      character,
      messages: [],
      conversationId: '',
      hydrated: false,
      streaming: false,
      speaking: false,
      emotion: DEFAULT_EMOTION,
      toolStatus: null,
      error: null,
      context: null,
      compacting: false,
      contextWarning: null,
    })
    // A hydrate started for the previous character may still be in flight; wait
    // for it to finish so this one is not silently dropped by the guard.
    while (hydrating)
      await new Promise(resolve => setTimeout(resolve, 10))
    await get().hydrate()
  },

  async hydrate() {
    // App hydrates after `/health`; a character switch may already have started
    // the same load. One in-flight hydration is enough for both callers.
    if (get().hydrated || hydrating)
      return
    hydrating = true
    // The character can switch while this is awaiting (a second /health load);
    // the writes below must land in the session the load started with, and a
    // stale load must not overwrite the new character's empty state.
    const current = session
    try {
      const [stored, loadedContext] = await Promise.all([
        current.conversations.load(),
        current.contexts.load(),
      ])
      let conversationId = current.ids.getOrCreate()
      let messages = stored.length > 0 ? stored : initialMessages(current.character)

      // Local storage is the primary store. When it has been cleared but the
      // server still holds this conversation, restore it instead of silently
      // starting over as if the two of you had never talked.
      if (stored.length === 0) {
        const recovered = await recoverConversationFromServer().catch(() => undefined)
        if (recovered && recovered.messages.length > 0) {
          messages = recovered.messages
          conversationId = recovered.conversationId
          current.ids.set(conversationId)
        }
      }
      if (current !== session)
        return

      // Drop covered ids for messages that are no longer persisted, so a legacy
      // oversized list cannot lock the chat into a permanent validation error.
      const context = pruneContext(loadedContext, messages) ?? null
      set({
        messages,
        conversationId,
        hydrated: true,
        emotion: messages.at(-1)?.emotion ?? DEFAULT_EMOTION,
        context,
      })
      await current.conversations.save(messages)
      if (context && context !== loadedContext)
        await current.contexts.save(context)
    }
    finally {
      hydrating = false
    }
  },

  async send(content) {
    const text = content.trim()
    if (!text || get().streaming || get().compacting)
      return

    // Another tab may have written since this tab last saved. Start from the
    // freshest copy so sending here does not silently drop what was said there.
    const mergedBase = await mergeNewerLocalMessages(get().messages)

    const userMessage: ChatMessage = {
      ...createMessage('user', text),
      replyStatus: 'pending',
    }
    const assistantMessage = createMessage('assistant', '')
    const history = [...mergedBase, userMessage]
      .filter(message => message.content.trim().length > 0)
      .slice(-300)
      .map(message => ({
        id: message.id,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt,
      }))

    set({
      messages: [...mergedBase, userMessage, assistantMessage],
      streaming: true,
      error: null,
      toolStatus: null,
      contextWarning: null,
    })
    await session.conversations.save(get().messages)

    const settings = useSettingsStore.getState()
    const controller = new AbortController()
    abortController = controller
    let assistantContent = ''
    let finalError: string | null = null
    let truncated = false
    let asleep = false

    const updateAssistant = (updater: (message: ChatMessage) => ChatMessage) => {
      set(state => ({
        messages: state.messages.map(message => (
          message.id === assistantMessage.id ? updater(message) : message
        )),
      }))
    }

    const updateUserStatus = (replyStatus: ChatMessage['replyStatus']) => {
      set(state => ({
        messages: state.messages.map(message => (
          message.id === userMessage.id ? { ...message, replyStatus } : message
        )),
      }))
    }

    const resetAssistant = () => {
      assistantContent = ''
      updateAssistant((message) => {
        const { emotion: _emotion, ...rest } = message
        return { ...rest, content: '' }
      })
    }

    const attempt = async (): Promise<boolean> => {
      let sawDone = false
      let attemptError: string | null = null
      truncated = false
      resetAssistant()

      try {
        await streamChat({
          messages: history,
          context: pruneContext(get().context, history) ?? null,
          conversationId: get().conversationId,
          assistantMessageId: assistantMessage.id,
          model: settings.modelOverride,
          temperature: settings.temperature,
          userName: settings.userName,
          autoCompact: settings.autoCompact,
          signal: controller.signal,
          onEvent: (event) => {
            if (event.type === 'text') {
              assistantContent = normalizeAssistantText(assistantContent + event.text)
              updateAssistant(message => ({
                ...message,
                content: assistantContent,
              }))
            }
            else if (event.type === 'emotion') {
              set({ emotion: event.emotion })
              updateAssistant(message => ({
                ...message,
                emotion: event.emotion,
              }))
            }
            else if (event.type === 'tool') {
              if (event.name === 'context_compaction') {
                if (event.status === 'start') {
                  set({ toolStatus: '正在整理较早的对话' })
                }
                else if (event.status === 'error') {
                  set({
                    toolStatus: null,
                    contextWarning: event.detail || '上下文整理失败，已继续使用最近对话。',
                  })
                }
                else {
                  set({ toolStatus: null })
                }
                return
              }

              set({
                toolStatus: event.status === 'start'
                  ? (event.name === 'write_memory' ? '正在记住这件事' : '正在整理记忆')
                  : null,
              })
            }
            else if (event.type === 'context-summary') {
              set({
                context: event.context,
                toolStatus: null,
              })
              void session.contexts.save(event.context).catch(() => {})
              if (event.factsSaved > 0)
                void useMemoryStore.getState().load()
            }
            else if (event.type === 'done') {
              sawDone = true
              if (event.truncated)
                truncated = true
              if (event.asleep)
                asleep = true
            }
            else if (event.type === 'error') {
              attemptError = event.message
            }
          },
        })
      }
      catch (error) {
        if (!controller.signal.aborted)
          attemptError = error instanceof Error ? error.message : '发送失败。'
        else
          return false
      }

      if (controller.signal.aborted)
        return false
      // A truncated reply already showed partial text; retrying would silently
      // rewrite what the user just read, so keep it and surface a soft notice.
      if (truncated) {
        finalError = attemptError || '回复在传输中断开了，可以重新发送。'
        return assistantContent.trim().length > 0
      }
      if (!sawDone && !attemptError)
        attemptError = '连接提前结束，没有收到完整回复。'
      if (!attemptError && sawDone && assistantContent.trim())
        return true

      finalError = attemptError || '模型没有返回内容。'
      return false
    }

    let succeeded = await attempt()
    // Never auto-retry a truncated reply: the second attempt would overwrite
    // text the user is already reading.
    if (!succeeded && !controller.signal.aborted && !truncated) {
      set({ error: null })
      await new Promise(resolve => setTimeout(resolve, 800))
      if (!controller.signal.aborted)
        succeeded = await attempt()
    }

    abortController = null
    set({ streaming: false, toolStatus: null })

    if (controller.signal.aborted) {
      updateUserStatus('stopped')
    }
    else if (succeeded) {
      updateUserStatus(asleep ? 'asleep' : 'answered')
      // Keep whatever the user saw, but make the cut-off visible.
      set({ error: truncated ? (finalError || '回复在传输中断开了，可以重新发送。') : null })
    }
    else {
      updateUserStatus('failed')
      set({ error: finalError || '模型没有返回内容。' })
    }

    if (!assistantContent.trim()) {
      set(state => ({
        messages: state.messages.filter(message => message.id !== assistantMessage.id),
      }))
    }

    await session.conversations.save(get().messages)

    if (succeeded && !controller.signal.aborted) {
      void useMemoryStore.getState().load()
      void useRelationshipStore.getState().load()
      setTimeout(() => { void useMemoryStore.getState().load() }, 1500)
      setTimeout(() => { void useRelationshipStore.getState().load() }, 1500)
      setTimeout(() => { void useMemoryStore.getState().load() }, 4500)
      setTimeout(() => { void useRelationshipStore.getState().load() }, 4500)
      if (settings.autoSpeak && !asleep) {
        set({ speaking: true })
        void speakReply(assistantContent, {
          engine: settings.speechEngine,
          voiceURI: settings.voiceURI,
          serverVoice: settings.serverVoices[session.character.id] ?? '',
          rate: settings.rate,
          pitch: settings.pitch,
          onEnd: () => set({ speaking: false }),
          onError: message => set({ speaking: false, error: message }),
        })
      }
    }
  },

  stop() {
    abortController?.abort()
    abortController = null
    stopReplySpeech()
    set({ streaming: false, speaking: false, toolStatus: null })
  },

  stopSpeech() {
    stopReplySpeech()
    set({ speaking: false })
  },

  clearError() {
    set({ error: null })
  },

  async compactNow() {
    if (get().streaming || get().compacting)
      return

    const messages = get().messages
      .filter(message => message.content.trim().length > 0)
      .map(message => ({
        id: message.id,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt,
      }))

    set({
      compacting: true,
      toolStatus: '正在整理较早的对话',
      contextWarning: null,
    })

    try {
      const result = await compactContext({
        messages,
        context: get().context,
        force: true,
      })
      set({
        context: result.context,
        compacting: false,
        toolStatus: null,
        contextWarning: result.warning ?? (result.compacted ? null : '当前没有可整理的较早对话。'),
      })
      await session.contexts.save(result.context)
      if (result.factsSaved > 0)
        await useMemoryStore.getState().load()
    }
    catch (error) {
      set({
        compacting: false,
        toolStatus: null,
        contextWarning: error instanceof Error ? error.message : '上下文整理失败。',
      })
    }
  },

  async clearContextSummary() {
    set({
      context: null,
      contextWarning: null,
    })
    await session.contexts.clear()
  },

  clearContextWarning() {
    set({ contextWarning: null })
  },

  async clear() {
    abortController?.abort()
    abortController = null
    stopReplySpeech()
    const messages = initialMessages(session.character)
    const conversationId = session.ids.reset()
    set({
      messages,
      conversationId,
      streaming: false,
      speaking: false,
      emotion: DEFAULT_EMOTION,
      toolStatus: null,
      error: null,
      context: null,
      compacting: false,
      contextWarning: null,
    })
    await session.conversations.clear()
    await session.contexts.clear()
    await session.conversations.save(messages)
  },

  setEmotion(emotion) {
    set({ emotion })
  },
}))
