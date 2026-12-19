import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  ArrowDown,
  Copy,
  Mic,
  Quote,
  RefreshCw,
  Trash2,
  FileText,
  LoaderCircle,
  Paperclip,
  RotateCcw,
  Send,
  Square as StopSquare,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'

import type { ChatAttachment } from '@aigirl/shared'

import { attachmentUrl, uploadAttachment } from '../lib/api'
import { clearChatDraft, loadChatDraft, saveChatDraft } from '../lib/chat-draft'
import { isPhoneBuild } from '../lib/phone-build'
import { startVoiceInput, voiceInputSupported } from '../lib/voice-input'
import type { VoiceInputSession } from '../lib/voice-input'
import { checkProactive } from '../lib/proactive'
import type { ProactiveItem } from '../lib/proactive'
import { unlockAudioPlayback } from '../lib/server-speech'
import { useAttachmentUrl } from '../lib/use-attachment-url'
import { useChatStore } from '../store/useChatStore'
import { useHealthStore } from '../store/useHealthStore'
import { useSettingsStore } from '../store/useSettingsStore'

/**
 * How close to the bottom still counts as "following along".
 *
 * Inside this band new messages scroll into view automatically, like any chat
 * app; outside it the user is reading history and must not be yanked down.
 */
const NEAR_BOTTOM_PX = 72

/** Matches the server's limits so a rejected file is caught before uploading. */
const MAX_ATTACHMENTS = 4
const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024

function formatFileSize(size: number): string {
  if (size < 1024)
    return `${size} B`
  if (size < 1024 * 1024)
    return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

/** One file chosen in the composer, before and after it reaches the server. */
interface PendingAttachment {
  localId: string
  name: string
  size: number
  isImage: boolean
  previewUrl?: string
  uploading: boolean
  attachment?: ChatAttachment
  error?: string
}

function attachmentFromFile(file: File): PendingAttachment {
  const isImage = file.type.startsWith('image/')
  return {
    localId: crypto.randomUUID(),
    name: file.name,
    size: file.size,
    isImage,
    ...(isImage && file.type !== 'image/svg+xml' ? { previewUrl: URL.createObjectURL(file) } : {}),
    uploading: true,
  }
}

/** A file chip or image thumbnail inside a sent message. */
function MessageAttachments({ characterId, attachments }: {
  characterId: string
  attachments: ChatAttachment[]
}) {
  return (
    <div className="message-attachments">
      {attachments.map(attachment => (
        <MessageAttachment key={attachment.id} characterId={characterId} attachment={attachment} />
      ))}
    </div>
  )
}

/**
 * One attachment.
 *
 * A component of its own because the phone build has to fetch the bytes into a
 * blob URL (see `useAttachmentUrl`), and hooks cannot be called in a loop.
 */
function MessageAttachment({ characterId, attachment }: {
  characterId: string
  attachment: ChatAttachment
}) {
  const objectUrl = useAttachmentUrl(characterId, attachment)
  // The browser build has a real URL; the phone gets a blob URL once fetched.
  const href = objectUrl ?? attachmentUrl(characterId, attachment)

  if (attachment.kind === 'image') {
    return (
      <a
        className="message-image"
        href={href}
        target="_blank"
        rel="noreferrer"
        aria-label={`查看图片 ${attachment.name}`}
      >
        <img src={href} alt={attachment.name} loading="lazy" />
      </a>
    )
  }

  return (
    <a
      className="message-file"
      href={href}
      download={attachment.name}
    >
      <FileText size={14} />
      <span className="message-file-name">{attachment.name}</span>
      <small>{formatFileSize(attachment.size)}</small>
    </a>
  )
}

function dateLabel(at: number): string {
  const date = new Date(at)
  const today = new Date()
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000)
  const sameDay = (left: Date, right: Date) =>
    left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate()
  if (sameDay(date, today))
    return '今天'
  if (sameDay(date, yesterday))
    return '昨天'
  return date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' })
}

function sameDayLabel(left: number, right: number): boolean {
  return dateLabel(left) === dateLabel(right)
    && new Date(left).toDateString() === new Date(right).toDateString()
}

/** Long assistant replies read as 1-2 short bubbles instead of a wall. */
function splitBubbles(content: string): string[] {
  const paragraphs = content.split(/\n{2,}/).map(part => part.trim()).filter(Boolean)
  if (paragraphs.length >= 2)
    return [paragraphs[0]!, paragraphs.slice(1).join('\n\n')]
  if (content.length > 180) {
    const sentences = content.split(/(?<=[。！？!?])/)
    if (sentences.length >= 3) {
      const half = Math.ceil(sentences.length / 2)
      return [sentences.slice(0, half).join(''), sentences.slice(half).join('')]
    }
  }
  return [content]
}

/**
 * The transcript, docked to the bottom of the screen.
 *
 * There is no header any more: her name and mood live on the stage, settings
 * sit in the top corner, and her listening state sits right above the input.
 * The dock is only the conversation plus the box you type in.
 */
export function ChatPanel() {
  const character = useChatStore(state => state.character)
  const messages = useChatStore(state => state.messages)
  const streaming = useChatStore(state => state.streaming)
  const speaking = useChatStore(state => state.speaking)
  const toolStatus = useChatStore(state => state.toolStatus)
  const error = useChatStore(state => state.error)
  const context = useChatStore(state => state.context)
  const contextWarning = useChatStore(state => state.contextWarning)
  const send = useChatStore(state => state.send)
  const retryFailed = useChatStore(state => state.retryFailed)
  const stop = useChatStore(state => state.stop)
  const stopSpeech = useChatStore(state => state.stopSpeech)
  const truncatedHistory = useChatStore(state => state.truncatedHistory)
  const highlightedMessageId = useChatStore(state => state.highlightedMessageId)
  const clearHighlightedMessage = useChatStore(state => state.clearHighlightedMessage)
  const compacting = useChatStore(state => state.compacting)
  const revealEarlierMessages = useChatStore(state => state.revealEarlierMessages)
  const toggleFavorite = useChatStore(state => state.toggleFavorite)
  const queuedCount = useChatStore(state => state.queuedCount)
  const regenerateLast = useChatStore(state => state.regenerateLast)
  const editAndResend = useChatStore(state => state.editAndResend)
  const deleteSingleMessage = useChatStore(state => state.deleteSingleMessage)
  const voiceAutoSend = useSettingsStore(state => state.voiceAutoSend)
  const [listening, setListening] = useState(false)
  const [proactiveItem, setProactiveItem] = useState<ProactiveItem | null>(null)
  const voiceSessionRef = useRef<VoiceInputSession | null>(null)
  const draftBeforeVoiceRef = useRef('')
  const clearError = useChatStore(state => state.clearError)
  const clearContextWarning = useChatStore(state => state.clearContextWarning)
  const health = useHealthStore(state => state.health)
  const healthError = useHealthStore(state => state.error)
  const healthLoading = useHealthStore(state => state.loading)
  const reloadHealth = useHealthStore(state => state.load)
  const autoSpeak = useSettingsStore(state => state.autoSpeak)
  const setAutoSpeak = useSettingsStore(state => state.setAutoSpeak)
  const [draft, setDraft] = useState(() => loadChatDraft(character.id))
  const [draggingFiles, setDraggingFiles] = useState(false)
  const [pending, setPending] = useState<PendingAttachment[]>([])
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [pinnedToBottom, setPinnedToBottom] = useState(true)
  /* Height of everything below the log, so the "最新" chip can float just above
   * the composer even after the input grows. */
  const [composerOffset, setComposerOffset] = useState(96)
  const scrollRef = useRef<HTMLDivElement>(null)
  const composerWrapRef = useRef<HTMLElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Each character keeps her own unfinished sentence.
  useEffect(() => {
    setDraft(loadChatDraft(character.id))
    setPending((state) => {
      for (const item of state) {
        if (item.previewUrl)
          URL.revokeObjectURL(item.previewUrl)
      }
      return []
    })
    setAttachmentError(null)
  }, [character.id])

  useEffect(() => {
    let cancelled = false
    const run = () => {
      void checkProactive().then((item) => {
        if (!cancelled && item)
          setProactiveItem(item)
      })
    }
    const first = window.setTimeout(run, 4000)
    const timer = window.setInterval(run, 30 * 60 * 1000)
    return () => {
      cancelled = true
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [character.id])

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const element = scrollRef.current
    if (!element)
      return
    element.scrollTo({ top: element.scrollHeight, behavior })
    setPinnedToBottom(true)
  }, [])

  /*
   * Settle at the bottom again after layout can still change under us.
   *
   * A reload replays the transcript and every bubble carries a 460ms entrance
   * animation; revealing earlier history prepends a screenful at once. Either
   * way the log's final height is known only a moment after the first paint, so
   * two delayed corrections keep the newest message flush with the composer.
   */
  useLayoutEffect(() => {
    if (!pinnedToBottom)
      return
    const timers = [120, 520].map(delay => setTimeout(() => scrollToBottom('auto'), delay))
    return () => {
      for (const timer of timers)
        clearTimeout(timer)
    }
  }, [messages, pinnedToBottom, scrollToBottom])

  /*
   * Follow new messages only while the user is already near the bottom.
   *
   * Layout effect, not effect: a reload must land at the newest message before
   * the first paint, or the opening frame shows the very first message and then
   * snaps down. The jump is instant on purpose: with smooth scrolling the
   * browser keeps animating toward the old bottom while the reply and composer
   * grow, which reads as the log drifting mid-typing.
   */
  useLayoutEffect(() => {
    if (pinnedToBottom)
      scrollToBottom('auto')
  }, [messages, streaming, toolStatus, pinnedToBottom, scrollToBottom])

  /*
   * Sizing the textarea and staying pinned happen in one layout effect, in that
   * order.
   *
   * Splitting them left a frame where the scroll ran against the old composer
   * height; the log then sat a line short of the bottom the whole time the user
   * typed. Sizing first means the scroll already sees the final height.
   */
  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (textarea) {
      textarea.style.height = '0px'
      textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`
    }
    if (pinnedToBottom)
      scrollToBottom('auto')
  }, [draft, pinnedToBottom, scrollToBottom])

  // A memory source jump lands here: unpin from the bottom, scroll the
  // original message into view, and let the highlight fade on its own.
  useEffect(() => {
    if (!highlightedMessageId)
      return
    setPinnedToBottom(false)
    const frame = requestAnimationFrame(() => {
      scrollRef.current
        ?.querySelector(`[data-message-id="${CSS.escape(highlightedMessageId)}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
    const timer = setTimeout(clearHighlightedMessage, 5000)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [highlightedMessageId, messages, clearHighlightedMessage])

  const handleScroll = useCallback(() => {
    const element = scrollRef.current
    if (!element)
      return
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight
    setPinnedToBottom(distance <= NEAR_BOTTOM_PX)
  }, [])

  // The composer is the only thing between the log and the bottom edge, and it
  // changes height as the input wraps — measure instead of guessing.
  useEffect(() => {
    const wrap = composerWrapRef.current
    if (!wrap)
      return
    const measure = () => setComposerOffset(wrap.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(wrap)
    return () => observer.disconnect()
  }, [])

  const configured = health?.capabilities.chat !== false
  const lastMessage = messages.at(-1)
  const readyAttachments = pending.flatMap(item => item.attachment ? [item.attachment] : [])
  const uploadingAttachments = pending.some(item => item.uploading)
  const canSend = (draft.trim().length > 0 || readyAttachments.length > 0)
    && !uploadingAttachments
    && configured
  const coveredIds = new Set(context?.coveredMessageIds ?? [])
  const lastCoveredIndex = messages.reduce(
    (latest, message, index) => coveredIds.has(message.id) ? index : latest,
    -1,
  )

  async function submit() {
    const text = draft.trim()
    if ((!text && readyAttachments.length === 0) || uploadingAttachments || !configured)
      return
    // Sending is a user gesture. Use it to unlock audio playback so the reply's
    // first sentence is allowed to start on iOS without a second tap.
    unlockAudioPlayback()
    setDraft('')
    clearChatDraft(character.id)
    setPending((state) => {
      for (const item of state) {
        if (item.previewUrl)
          URL.revokeObjectURL(item.previewUrl)
      }
      return []
    })
    await send(text, readyAttachments.length > 0 ? readyAttachments : undefined)
  }

  function toggleVoiceInput() {
    if (listening) {
      voiceSessionRef.current?.stop()
      return
    }
    if (!voiceInputSupported()) {
      setAttachmentError('这个浏览器不支持语音输入，可以用系统输入法的语音转文字。')
      return
    }
    draftBeforeVoiceRef.current = draft
    const session = startVoiceInput({
      onInterim: (text) => {
        const base = draftBeforeVoiceRef.current
        setDraft(base ? `${base}${text}` : text)
      },
      onFinal: (text) => {
        const base = draftBeforeVoiceRef.current
        const full = base ? `${base}${text}` : text
        setDraft(full)
        saveChatDraft(character.id, full)
        if (voiceAutoSend) {
          setDraft('')
          clearChatDraft(character.id)
          void send(full)
        }
      },
      onError: message => setAttachmentError(message),
      onEnd: () => {
        setListening(false)
        voiceSessionRef.current = null
      },
    })
    if (session) {
      voiceSessionRef.current = session
      setListening(true)
    }
  }

  function removePending(localId: string) {
    setPending((state) => {
      const target = state.find(item => item.localId === localId)
      if (target?.previewUrl)
        URL.revokeObjectURL(target.previewUrl)
      return state.filter(item => item.localId !== localId)
    })
  }

  async function handleFiles(files: Iterable<File> | null) {
    if (!files)
      return
    const chosenFiles = [...files]
    if (chosenFiles.length === 0)
      return
    setAttachmentError(null)

    const chosen = chosenFiles
    const room = MAX_ATTACHMENTS - pending.length
    if (room <= 0) {
      setAttachmentError(`一条消息最多 ${MAX_ATTACHMENTS} 个文件。`)
      return
    }
    if (chosen.length > room)
      setAttachmentError(`一条消息最多 ${MAX_ATTACHMENTS} 个文件，多出的没有加入。`)

    const accepted: Array<{ file: File, item: PendingAttachment }> = []
    for (const file of chosen.slice(0, room)) {
      if (file.size === 0) {
        setAttachmentError(`「${file.name}」是空文件。`)
        continue
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        setAttachmentError(`「${file.name}」超过 ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB。`)
        continue
      }
      accepted.push({ file, item: attachmentFromFile(file) })
    }
    if (accepted.length === 0)
      return

    setPending(state => [...state, ...accepted.map(entry => entry.item)])
    // Uploads run one by one: a slow link with four files would otherwise
    // compete with itself and make every progress indicator stall.
    for (const { file, item } of accepted) {
      try {
        const attachment = await uploadAttachment(file)
        setPending(state => state.map(pendingItem => (
          pendingItem.localId === item.localId
            ? { ...pendingItem, uploading: false, attachment }
            : pendingItem
        )))
      }
      catch (error) {
        setPending(state => state.map(pendingItem => (
          pendingItem.localId === item.localId
            ? {
                ...pendingItem,
                uploading: false,
                error: error instanceof Error ? error.message : '上传失败。',
              }
            : pendingItem
        )))
      }
    }
  }

  function toggleSpeech() {
    if (autoSpeak)
      stopSpeech()
    setAutoSpeak(!autoSpeak)
  }

  return (
    <section className="chat-panel" aria-label={`和${character.name}聊天`}>
      <div className="chat-dock">

      {healthError && (
        <div className="inline-banner is-error">
          <span>{healthError}</span>
          <button type="button" onClick={() => void reloadHealth()}>
            重新连接
          </button>
        </div>
      )}

      {health && !health.capabilities.chat && (
        <div className="inline-banner is-warning">
          <span>
            {isPhoneBuild()
              ? <>还没有配置模型。请在 设置 → 模型 里填写 API Key 和接口地址。</>
              : <>
                  还没有配置模型。请在根目录 <code>.env</code> 设置 <code>OPENAI_API_KEY</code>，然后重启服务。
                </>}
          </span>
          {!isPhoneBuild() && (
            <button type="button" onClick={() => void reloadHealth()} disabled={healthLoading}>
              {healthLoading ? '检测中' : '重新检测'}
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="inline-banner is-error">
          <span>{error}</span>
          <button type="button" onClick={clearError}>知道了</button>
        </div>
      )}

      {contextWarning && (
        <div className="inline-banner is-warning">
          <span>{contextWarning}</span>
          <button type="button" onClick={clearContextWarning}>知道了</button>
        </div>
      )}

      {proactiveItem && (
        <div className="inline-banner proactive-banner">
          <span>{proactiveItem.text}</span>
          <button type="button" onClick={() => setProactiveItem(null)}>知道了</button>
        </div>
      )}
      {queuedCount > 0 && (
        <div className="inline-banner is-warning">
          <span>已排队 {queuedCount} 条，她回复完会一起理解。</span>
        </div>
      )}

      <div
        ref={scrollRef}
        className="chat-scroll"
        aria-live="polite"
        onScroll={handleScroll}
      >
        {(truncatedHistory || messages.length >= 20) && (
          <button
            type="button"
            className="load-earlier"
            onClick={() => void revealEarlierMessages()}
          >
            显示更早的消息
          </button>
        )}

        {context?.summary && lastCoveredIndex === -1 && (
          <div className="context-divider">
            <span>较早的 {context.coveredMessageIds.length} 条对话已整理为摘要</span>
          </div>
        )}

        {messages.map((message, index) => {
          const isAssistant = message.role === 'assistant'
          const isLast = index === messages.length - 1
          const content = message.content.trim()

          const previous = messages[index - 1]
          const showDate = !previous || !sameDayLabel(previous.createdAt, message.createdAt)
          return (
            <Fragment key={message.id}>
              {showDate && (
                <div className="context-divider date-divider">
                  <span>{dateLabel(message.createdAt)}</span>
                </div>
              )}
              <article
                data-message-id={message.id}
                className={`message ${isAssistant ? 'assistant' : 'user'} ${message.id === highlightedMessageId ? 'is-highlighted' : ''}`}
              >
                {message.attachments && message.attachments.length > 0 && (
                  <MessageAttachments characterId={character.id} attachments={message.attachments} />
                )}
                {(content || (streaming && isLast)) && (
                  content && isAssistant && !(streaming && isLast)
                    ? splitBubbles(content).map((bubble, bubbleIndex) => (
                        <div key={bubbleIndex} className="message-text">{bubble}</div>
                      ))
                    : (
                        <div className={`message-text ${content ? '' : 'is-empty'}`}>
                          {content
                            ? content
                            : (
                                <span className="thinking">
                                  <i />
                                  <i />
                                  <i />
                                </span>
                              )}
                          {streaming && isLast && content && <span className="stream-cursor" aria-hidden="true" />}
                        </div>
                      )
                )}
                {content && (
                  <button
                    type="button"
                    className={`message-favorite ${message.favorite ? 'is-on' : ''}`}
                    onClick={() => void toggleFavorite(message.id)}
                    aria-label={message.favorite ? '取消收藏' : '收藏这条消息'}
                    title={message.favorite ? '取消收藏' : '收藏'}
                  >
                    {message.favorite ? '★' : '☆'}
                  </button>
                )}
                {content && !streaming && (
                  <div className="message-actions">
                    <button
                      type="button"
                      title="复制"
                      aria-label="复制消息"
                      onClick={() => void navigator.clipboard?.writeText(content).catch(() => undefined)}
                    >
                      <Copy size={11} />
                    </button>
                    <button
                      type="button"
                      title="引用回复"
                      aria-label="引用回复"
                      onClick={() => {
                        const quote = `> ${content.slice(0, 80).replaceAll('\n', ' ')}\n`
                        setDraft(quote)
                        saveChatDraft(character.id, quote)
                        textareaRef.current?.focus()
                      }}
                    >
                      <Quote size={11} />
                    </button>
                    {message.role === 'user' && (
                      <button
                        type="button"
                        title="编辑并重发"
                        aria-label="编辑并重发"
                        onClick={() => {
                          const edited = window.prompt('编辑这条消息并重新发送（后面的回复会被替换）：', content)
                          if (edited?.trim())
                            void editAndResend(message.id, edited)
                        }}
                      >
                        ✎
                      </button>
                    )}
                    {isAssistant && isLast && (
                      <button
                        type="button"
                        title="重新生成"
                        aria-label="重新生成回复"
                        onClick={() => void regenerateLast()}
                      >
                        <RefreshCw size={11} />
                      </button>
                    )}
                    <button
                      type="button"
                      title="删除这条"
                      aria-label="删除这条消息"
                      onClick={() => {
                        if (window.confirm('删除这条消息？服务端记录和待提取的记忆任务会一起删除；已记住的事实请到记忆页处理。'))
                          void deleteSingleMessage(message.id)
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                )}
                {message.role === 'user' && message.replyStatus && message.replyStatus !== 'answered' && (
                  <div className={`message-status is-${message.replyStatus}`}>
                    <span>
                      {message.replyStatus === 'pending'
                        ? '等待回复…'
                        : message.replyStatus === 'failed'
                          ? '未收到回复'
                          : message.replyStatus === 'asleep'
                            ? '她睡了，明早会看到'
                            : '已停止'}
                    </span>
                    {/* Only the newest message can be resent. An older failure is
                     * already part of the following turn's history; resending it
                     * makes her answer the same thing twice. */}
                    {(message.replyStatus === 'failed' || message.replyStatus === 'stopped')
                      && isLast
                      && !streaming
                      && !compacting
                      && configured && (
                        <button
                          type="button"
                          className="retry-button"
                          onClick={() => void retryFailed(message.id)}
                          aria-label="重新发送这条消息"
                          title="重新发送这条消息"
                        >
                          <RotateCcw size={10} />
                          重发
                        </button>
                      )}
                  </div>
                )}
              </article>
              {context?.summary && index === lastCoveredIndex && (
                <div className="context-divider">
                  <span>较早的 {context.coveredMessageIds.length} 条对话已整理为摘要</span>
                </div>
              )}
            </Fragment>
          )
        })}

        {messages.length <= 1 && !streaming && (character.suggestions?.length ?? 0) > 0 && (
          <div className="suggestions">
            <p>如果不知道说什么，可以这样开口。</p>
            {(character.suggestions ?? []).map(suggestion => (
              <button
                key={suggestion}
                type="button"
                className="suggestion"
                onClick={() => {
                  setDraft(suggestion)
                  textareaRef.current?.focus()
                }}
              >
                {suggestion}
              </button>
            ))}
          </div>
        )}

        {toolStatus && (
          <div className="tool-status">
            <LoaderCircle size={14} className="spin" />
            {toolStatus}
          </div>
        )}
      </div>

      {/* Scrolled up into history: show the way back, the way a chat app does. */}
      {!pinnedToBottom && (
        <button
          type="button"
          className="scroll-to-latest"
          style={{ '--composer-offset': `${composerOffset}px` } as CSSProperties}
          onClick={() => scrollToBottom('smooth')}
          aria-label="回到最新消息"
        >
          <ArrowDown size={15} />
          <span>最新</span>
        </button>
      )}

      <footer className="composer-wrap" ref={composerWrapRef}>
        {/* The row is always rendered so the composer never changes height when
         * a reply starts; only its contents come and go. It used to read "在听
         * 你说话" while idle, which was untrue — there is no voice input, so
         * nothing was listening. */}
        <div className={`presence ${streaming || speaking ? 'is-active' : ''} ${speaking ? 'is-speaking' : ''}`}>
          <span className="presence-wave" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
          {listening ? '正在听你说话…' : streaming ? '正在回复' : speaking ? '正在说话' : null}
        </div>

        <div
          className={`composer ${streaming ? 'is-streaming' : ''} ${draggingFiles ? 'is-dragging' : ''}`}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files'))
              return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
            setDraggingFiles(true)
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null))
              setDraggingFiles(false)
          }}
          onDrop={(event) => {
            if (event.dataTransfer.files.length === 0)
              return
            event.preventDefault()
            setDraggingFiles(false)
            void handleFiles(event.dataTransfer.files)
          }}
        >
          {attachmentError && (
            <div className="attachment-error">
              <span>{attachmentError}</span>
              <button type="button" onClick={() => setAttachmentError(null)} aria-label="关闭提示">
                <X size={12} />
              </button>
            </div>
          )}

          {pending.length > 0 && (
            <div className="attachment-pending">
              {pending.map(item => (
                <div
                  key={item.localId}
                  className={`attachment-chip ${item.isImage ? 'is-image' : ''} ${item.error ? 'is-error' : ''}`}
                >
                  {item.previewUrl
                    ? <img src={item.previewUrl} alt="" />
                    : <FileText size={15} />}
                  <div className="attachment-chip-body">
                    <span className="attachment-chip-name">{item.name}</span>
                    <small>
                      {item.error ?? (item.uploading ? '上传中…' : formatFileSize(item.size))}
                    </small>
                  </div>
                  <button type="button" onClick={() => removePending(item.localId)} aria-label={`移除 ${item.name}`}>
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value)
              saveChatDraft(character.id, event.target.value)
            }}
            onPaste={(event) => {
              if (event.clipboardData.files.length === 0)
                return
              event.preventDefault()
              void handleFiles(event.clipboardData.files)
            }}
            onKeyDown={(event) => {
              // Enter confirms an IME candidate while composing; it must not
              // also send the half-finished sentence. keyCode 229 covers
              // browsers that report composition only that way.
              if (event.nativeEvent.isComposing || event.keyCode === 229)
                return
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void submit()
              }
            }}
            placeholder={configured ? `对${character.name}说点什么……` : '配置模型后就可以开始聊天'}
            disabled={!configured}
            rows={1}
            aria-label="消息输入框"
          />

          <div className="composer-actions">
            <div className="composer-tools">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="visually-hidden"
                onChange={(event) => {
                  void handleFiles(event.target.files)
                  // Reset so choosing the same file twice still fires a change.
                  event.target.value = ''
                }}
              />
              <button
                type="button"
                className="tool-button"
                onClick={() => fileInputRef.current?.click()}
                disabled={!configured || streaming}
                aria-label="发送图片或文件"
                title="发送图片或文件"
              >
                <Paperclip size={17} />
              </button>
              <button
                type="button"
                className={`tool-button ${listening ? 'is-on is-listening' : ''}`}
                onClick={toggleVoiceInput}
                disabled={!configured}
                aria-pressed={listening}
                aria-label={listening ? '停止语音输入' : '语音输入'}
                title={listening ? '停止语音输入' : '按一下说话，再按停止'}
              >
                <Mic size={17} />
              </button>
              <button
                type="button"
                className={`tool-button ${autoSpeak ? 'is-on' : ''}`}
                onClick={toggleSpeech}
                aria-pressed={autoSpeak}
                aria-label={autoSpeak ? '关闭语音朗读' : '开启语音朗读'}
                title={autoSpeak ? '关闭语音朗读' : '开启语音朗读'}
              >
                {autoSpeak ? <Volume2 size={17} /> : <VolumeX size={17} />}
              </button>
            </div>

            {streaming && !draft.trim()
              ? (
                  <button type="button" className="send-button is-stop" onClick={stop} aria-label="停止生成">
                    <StopSquare size={15} fill="currentColor" />
                  </button>
                )
              : (
                  <button
                    type="button"
                    className="send-button"
                    onClick={() => void submit()}
                    disabled={!canSend}
                    aria-label="发送消息"
                  >
                    <Send size={17} />
                  </button>
                )}
          </div>
        </div>

        <div className="composer-note">
          <span>Enter 发送 · Shift + Enter 换行 · 可粘贴或拖入文件</span>
          <span>{lastMessage?.role === 'assistant' ? '文字会被朗读' : '点麦克风语音输入'}</span>
        </div>
      </footer>
      </div>
    </section>
  )
}
