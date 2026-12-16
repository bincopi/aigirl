import { create } from 'zustand'

import type { CharacterCard, ChatAttachment, ChatMessage, ConversationContext, EmotionName } from '@aigirl/shared'

import {
  DEFAULT_CHARACTER_ID,
  DEFAULT_EMOTION,
  findCharacter,
  greetingForHour,
  normalizeAssistantText,
  pruneContext,
} from '@aigirl/shared'

import { compactContext, deleteConversationHistory, streamChat } from '../lib/api'
import { restoreActiveCharacterId, setActiveCharacterId } from '../lib/active-character'
import { createLocalConversationStore, INITIAL_RENDER_COUNT, recoverConversationFromServer } from '../lib/conversation'
import { createLocalConversationContextStore } from '../lib/conversation-context'
import { createConversationIdStore } from '../lib/conversation-id'
import { speakReply, stopReplySpeech } from '../lib/speech'
import { useMemoryStore } from './useMemoryStore'
import { useRelationshipStore } from './useRelationshipStore'
import { useSettingsStore } from './useSettingsStore'

function createMessage(
  role: ChatMessage['role'],
  content: string,
  attachments?: ChatAttachment[],
): ChatMessage {
  return {
    id: crypto.randomUUID(),
    role,
    content,
    createdAt: Date.now(),
    ...(attachments?.length ? { attachments } : {}),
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
 * The rest of a long transcript, kept out of the first paint.
 *
 * The list is the same array that would have been rendered; it is held here
 * rather than in the store so the cap costs no extra storage pass and a
 * character switch can drop it without touching React.
 */
let heldMessages: ChatMessage[] | undefined

function holdEarlier(earlier: ChatMessage[]): void {
  heldMessages = earlier.length > 0 ? earlier : undefined
}

function takeHeldMessages(): ChatMessage[] | undefined {
  const earlier = heldMessages
  heldMessages = undefined
  return earlier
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
  /**
   * The reload painted only the tail of a long transcript.
   *
   * The full history is still in storage; this flag just tells the panel to ask
   * for the older messages so they can be prepended in one batch.
   */
  truncatedHistory: boolean
  /** Message a memory source jump wants the panel to highlight. */
  highlightedMessageId: string | null
  /** Prepend the messages that were left out of the first paint. */
  revealEarlierMessages: () => Promise<void>
  toggleFavorite: (messageId: string) => Promise<void>
  queuedCount: number
  regenerateLast: () => Promise<void>
  editAndResend: (messageId: string, content: string) => Promise<void>
  deleteSingleMessage: (messageId: string) => Promise<void>
  /** Locate a source message in the current transcript; false if it is elsewhere. */
  jumpToMessage: (messageId: string) => boolean
  clearHighlightedMessage: () => void
  /** Adopt a different character and reload her transcript. */
  useCharacter: (character: CharacterCard) => Promise<void>
  hydrate: () => Promise<void>
  send: (content: string, attachments?: ChatAttachment[]) => Promise<void>
  /**
   * Send a user message again when it never got a reply.
   *
   * Only the newest message qualifies: an older failure was already part of the
   * history of the turn that followed it, and sending it again is exactly what
   * makes her answer "你怎么发了好几遍".
   */
  retryFailed: (messageId: string) => Promise<void>
  stop: () => void
  stopSpeech: () => void
  clearError: () => void
  compactNow: () => Promise<void>
  clearContextSummary: () => Promise<void>
  clearContextWarning: () => void
  /** Start a fresh local transcript; older server conversations remain recoverable. */
  startNewConversation: () => Promise<void>
  /** Delete this character's server history and attachments, then start fresh locally. */
  deleteHistory: () => Promise<{ attachmentFailures: number }>
  /** @deprecated Use startNewConversation; kept for existing callers. */
  clear: () => Promise<void>
  setEmotion: (emotion: EmotionName) => void
}

let abortController: AbortController | null = null
/** Guards against two callers hydrating the same character at once. */
let hydrating = false

/**
 * Set synchronously while a turn is being handed to the server.
 *
 * `streaming` only flips after the history merge awaits storage, so a double
 * click or a fast retry could otherwise start two turns inside that window.
 */
let dispatchBusy = false
/** Messages sent while she is still replying; merged into one next turn. */
const queuedSends: Array<{ content: string, attachments?: ChatAttachment[] | undefined }> = []

export const useChatStore = create<ChatState>((set, get) => {
  /**
   * Send one user message and stream her reply, detached from the caller.
   *
   * The composer and the retry button hand the message over and keep rendering;
   * the reply updates the store as it arrives. A retry passes the message that is
   * already in the list so it is not appended twice and keeps its id — the
   * server upserts by id, so sending it again cannot leave two copies in her
   * history.
   */
  async function runSend(input: {
    content: string
    attachments?: ChatAttachment[] | undefined
    resend?: ChatMessage | undefined
  }): Promise<void> {
    const text = input.content.trim()
    const files = input.attachments?.length ? input.attachments : undefined
    if ((!text && !files) || get().streaming || get().compacting)
      return

    // Another tab may have written since this tab last saved. Start from the
    // freshest copy so sending here does not silently drop what was said there.
    const mergedBase = await mergeNewerLocalMessages(get().messages)
    // A different character may have been picked while storage was read.
    if (get().streaming || get().compacting)
      return

    const userMessage: ChatMessage = input.resend
      ? { ...input.resend, replyStatus: 'pending' }
      : { ...createMessage('user', text, files), replyStatus: 'pending' }
    const assistantMessage = createMessage('assistant', '')
    // The retried message is already stored in the merged base; replacing it in
    // place keeps its position and avoids a duplicate bubble.
    const base = mergedBase.filter(message => message.id !== userMessage.id)
    const history = [...base, userMessage]
      .filter(message => message.content.trim().length > 0 || (message.attachments?.length ?? 0) > 0)
      .slice(-300)
      .map(message => ({
        id: message.id,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt,
        ...(message.attachments?.length ? { attachments: message.attachments } : {}),
      }))

    set({
      messages: [...base, userMessage, assistantMessage],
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

    // A stop button, a character switch or another turn already took over; the
    // new owner of `streaming` must not have its state cleared from here.
    if (abortController !== controller)
      return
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
  }

  return {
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
    truncatedHistory: false,
    queuedCount: 0,
    highlightedMessageId: null,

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
      heldMessages = undefined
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
        truncatedHistory: false,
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
        // Only a screenful is painted on the first commit; a 300-bubble log is
        // laid out before the browser can scroll, which is what makes a reload
        // start at the top and then jump. The rest is prepended on demand.
        const visible = messages.length > INITIAL_RENDER_COUNT
          ? messages.slice(-INITIAL_RENDER_COUNT)
          : messages
        holdEarlier(messages.slice(0, -INITIAL_RENDER_COUNT))
        set({
          messages: visible,
          conversationId,
          hydrated: true,
          truncatedHistory: visible.length < messages.length,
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

    async revealEarlierMessages() {
      if (hydrating || get().streaming)
        return
      const earlier = takeHeldMessages()
      if (earlier) {
        const earlierIds = new Set(earlier.map(message => message.id))
        set(state => ({
          messages: [...earlier, ...state.messages.filter(message => !earlierIds.has(message.id))],
          truncatedHistory: true,
        }))
        return
      }
      // Beyond the local 300: page older history from the server by cursor.
      const oldest = get().messages[0]
      if (!oldest)
        return
      try {
        const { fetchMessagePage } = await import('../lib/api')
        const page = await fetchMessagePage({
          conversationId: get().conversationId || undefined,
          beforeAt: oldest.createdAt,
          beforeId: oldest.id,
          limit: 100,
        })
        if (page.messages.length === 0) {
          set({ truncatedHistory: false })
          return
        }
        const known = new Set(get().messages.map(message => message.id))
        set(state => ({
          messages: [
            ...page.messages.filter(message => !known.has(message.id)),
            ...state.messages,
          ],
          truncatedHistory: page.nextCursor !== null,
        }))
      }
      catch {
        set({ truncatedHistory: false })
      }
    },

    async toggleFavorite(messageId) {
      const message = get().messages.find(item => item.id === messageId)
      if (!message)
        return
      const favorite = !message.favorite
      set(state => ({
        messages: state.messages.map(item => item.id === messageId
          ? { ...item, favorite }
          : item),
      }))
      try {
        const { setMessageFavorite } = await import('../lib/api')
        await setMessageFavorite(messageId, favorite)
      }
      catch {
        set(state => ({
          messages: state.messages.map(item => item.id === messageId
            ? { ...item, favorite: !favorite }
            : item),
        }))
      }
    },

    jumpToMessage(messageId) {
      if (get().messages.some(message => message.id === messageId)) {
        set({ highlightedMessageId: messageId })
        return true
      }
      const earlier = heldMessages
      if (earlier?.some(message => message.id === messageId)) {
        const earlierIds = new Set(earlier.map(message => message.id))
        heldMessages = undefined
        set(state => ({
          messages: [...earlier, ...state.messages.filter(message => !earlierIds.has(message.id))],
          truncatedHistory: false,
          highlightedMessageId: messageId,
        }))
        return true
      }
      return false
    },

    clearHighlightedMessage() {
      set({ highlightedMessageId: null })
    },

    async send(content, attachments) {
      if (dispatchBusy || get().streaming || get().compacting) {
        // Consecutive messages merge into one understood turn instead of
        // being dropped while she replies.
        if (content.trim() || attachments?.length) {
          queuedSends.push({ content, ...(attachments?.length ? { attachments } : {}) })
          set({ queuedCount: queuedSends.length })
        }
        return
      }
      dispatchBusy = true
      try {
        await runSend({ content, ...(attachments?.length ? { attachments } : {}) })
        while (queuedSends.length > 0 && !get().streaming) {
          const queued = queuedSends.splice(0)
          set({ queuedCount: 0 })
          const merged = queued.map(item => item.content.trim()).filter(Boolean).join('\n')
          const files = queued.flatMap(item => item.attachments ?? [])
          await runSend({ content: merged, ...(files.length ? { attachments: files } : {}) })
        }
      }
      finally {
        dispatchBusy = false
      }
    },

    async regenerateLast() {
      if (dispatchBusy || get().streaming || get().compacting)
        return
      const messages = get().messages
      const lastUserIndex = messages.map(message => message.role).lastIndexOf('user')
      if (lastUserIndex < 0)
        return
      const userMessage = messages[lastUserIndex]!
      const kept = messages.slice(0, lastUserIndex + 1)
      set({ messages: kept })
      await session.conversations.save(kept)
      dispatchBusy = true
      try {
        await runSend({
          content: userMessage.content,
          ...(userMessage.attachments?.length ? { attachments: userMessage.attachments } : {}),
          resend: { ...userMessage, replyStatus: 'pending' },
        })
      }
      finally {
        dispatchBusy = false
      }
    },

    async editAndResend(messageId, content) {
      if (dispatchBusy || get().streaming || get().compacting || !content.trim())
        return
      const messages = get().messages
      const index = messages.findIndex(message => message.id === messageId)
      const original = messages[index]
      if (!original || original.role !== 'user')
        return
      const edited = { ...original, content: content.trim(), replyStatus: 'pending' as const }
      const kept = [...messages.slice(0, index), edited]
      set({ messages: kept })
      await session.conversations.save(kept)
      dispatchBusy = true
      try {
        await runSend({
          content: edited.content,
          ...(edited.attachments?.length ? { attachments: edited.attachments } : {}),
          resend: edited,
        })
      }
      finally {
        dispatchBusy = false
      }
    },

    async deleteSingleMessage(messageId) {
      const next = get().messages.filter(message => message.id !== messageId)
      set({ messages: next })
      await session.conversations.save(next)
      try {
        const { deleteMessage } = await import('../lib/api')
        await deleteMessage(messageId)
      }
      catch { /* local copy already removed; server row may already be gone */ }
    },

    async retryFailed(messageId) {
      if (dispatchBusy || get().streaming || get().compacting)
        return
      const messages = get().messages
      const index = messages.findIndex(message => message.id === messageId)
      const message = messages[index]
      if (!message || message.role !== 'user')
        return
      // Retrying anything but the newest turn would replay a message the model
      // already answered, which is how she ends up saying "you sent that twice".
      if (index !== messages.length - 1)
        return
      if (message.replyStatus !== 'failed' && message.replyStatus !== 'stopped')
        return

      dispatchBusy = true
      try {
        await runSend({
          content: message.content,
          ...(message.attachments?.length ? { attachments: message.attachments } : {}),
          resend: message,
        })
      }
      finally {
        dispatchBusy = false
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
        .filter(message => message.content.trim().length > 0 || (message.attachments?.length ?? 0) > 0)
        .map(message => ({
          id: message.id,
          role: message.role,
          content: message.content,
          createdAt: message.createdAt,
          ...(message.attachments?.length ? { attachments: message.attachments } : {}),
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

    async startNewConversation() {
      abortController?.abort()
      abortController = null
      stopReplySpeech()
      heldMessages = undefined
      const messages = initialMessages(session.character)
      const conversationId = session.ids.reset()
      set({
        messages,
        conversationId,
        hydrated: true,
        streaming: false,
        speaking: false,
        emotion: DEFAULT_EMOTION,
        toolStatus: null,
        error: null,
        context: null,
        compacting: false,
        contextWarning: null,
        truncatedHistory: false,
      })
      await session.conversations.clear()
      await session.contexts.clear()
      await session.conversations.save(messages)
    },

    async deleteHistory() {
      // Server first: if the request fails, the local transcript stays put
      // instead of looking deleted while the recoverable copy survives.
      const result = await deleteConversationHistory()
      await get().startNewConversation()
      return { attachmentFailures: result.attachmentFailures }
    },

    async clear() {
      await get().startNewConversation()
    },

    setEmotion(emotion) {
      set({ emotion })
    },
  }
})
