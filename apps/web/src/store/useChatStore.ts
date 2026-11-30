import { create } from 'zustand'

import type { ChatMessage, ConversationContext, EmotionName } from '@aigirl/shared'

import { DEFAULT_EMOTION, MAI_CHARACTER, greetingForHour, normalizeAssistantText, pruneContext } from '@aigirl/shared'

import { compactContext, streamChat } from '../lib/api'
import { localConversationStore, recoverConversationFromServer } from '../lib/conversation'
import { localConversationContextStore } from '../lib/conversation-context'
import { getOrCreateConversationId, resetConversationId, setConversationId } from '../lib/conversation-id'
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

function initialMessages(): ChatMessage[] {
  return [createMessage('assistant', greetingForHour(MAI_CHARACTER))]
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
  const stored = await localConversationStore.load().catch(() => [])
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

  async hydrate() {
    if (get().hydrated)
      return
    const [stored, loadedContext] = await Promise.all([
      localConversationStore.load(),
      localConversationContextStore.load(),
    ])
    let conversationId = getOrCreateConversationId()
    let messages = stored.length > 0 ? stored : initialMessages()

    // Local storage is the primary store. When it has been cleared but the
    // server still holds this conversation, restore it instead of silently
    // starting over as if the two of you had never talked.
    if (stored.length === 0) {
      const recovered = await recoverConversationFromServer().catch(() => undefined)
      if (recovered && recovered.messages.length > 0) {
        messages = recovered.messages
        conversationId = recovered.conversationId
        setConversationId(conversationId)
      }
    }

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
    await localConversationStore.save(messages)
    if (context && context !== loadedContext)
      await localConversationContextStore.save(context)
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
    await localConversationStore.save(get().messages)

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
              void localConversationContextStore.save(event.context).catch(() => {})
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

    await localConversationStore.save(get().messages)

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
          serverVoice: settings.serverVoice,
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
      await localConversationContextStore.save(result.context)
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
    await localConversationContextStore.clear()
  },

  clearContextWarning() {
    set({ contextWarning: null })
  },

  async clear() {
    abortController?.abort()
    abortController = null
    stopReplySpeech()
    const messages = initialMessages()
    const conversationId = resetConversationId()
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
    await localConversationStore.clear()
    await localConversationContextStore.clear()
    await localConversationStore.save(messages)
  },

  setEmotion(emotion) {
    set({ emotion })
  },
}))
