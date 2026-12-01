import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  ArrowDown,
  LoaderCircle,
  Mic,
  Send,
  Square as StopSquare,
  Volume2,
  VolumeX,
} from 'lucide-react'

import { unlockAudioPlayback } from '../lib/server-speech'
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
  const stop = useChatStore(state => state.stop)
  const stopSpeech = useChatStore(state => state.stopSpeech)
  const clearError = useChatStore(state => state.clearError)
  const clearContextWarning = useChatStore(state => state.clearContextWarning)
  const health = useHealthStore(state => state.health)
  const healthError = useHealthStore(state => state.error)
  const healthLoading = useHealthStore(state => state.loading)
  const reloadHealth = useHealthStore(state => state.load)
  const autoSpeak = useSettingsStore(state => state.autoSpeak)
  const setAutoSpeak = useSettingsStore(state => state.setAutoSpeak)
  const [draft, setDraft] = useState('')
  const [pinnedToBottom, setPinnedToBottom] = useState(true)
  /* Height of everything below the log, so the "最新" chip can float just above
   * the composer even after the input grows. */
  const [composerOffset, setComposerOffset] = useState(96)
  const scrollRef = useRef<HTMLDivElement>(null)
  const composerWrapRef = useRef<HTMLElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const element = scrollRef.current
    if (!element)
      return
    element.scrollTo({ top: element.scrollHeight, behavior })
    setPinnedToBottom(true)
  }, [])

  // Follow new messages only while the user is already near the bottom. Scrolled
  // up into history, a reply must not yank the view away from what is being read.
  useEffect(() => {
    if (pinnedToBottom)
      scrollToBottom()
  }, [messages, streaming, toolStatus, pinnedToBottom, scrollToBottom])

  // The composer grows upward as a draft gets longer, which shortens the log;
  // stay pinned when that happens.
  useEffect(() => {
    if (pinnedToBottom)
      scrollToBottom()
  }, [draft, pinnedToBottom, scrollToBottom])

  const handleScroll = useCallback(() => {
    const element = scrollRef.current
    if (!element)
      return
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight
    setPinnedToBottom(distance <= NEAR_BOTTOM_PX)
  }, [])

  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea)
      return
    textarea.style.height = '0px'
    textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`
  }, [draft])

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
  const canSend = draft.trim().length > 0 && !streaming && configured
  const coveredIds = new Set(context?.coveredMessageIds ?? [])
  const lastCoveredIndex = messages.reduce(
    (latest, message, index) => coveredIds.has(message.id) ? index : latest,
    -1,
  )

  async function submit() {
    const text = draft.trim()
    if (!text || streaming || !configured)
      return
    // Sending is a user gesture. Use it to unlock audio playback so the reply's
    // first sentence is allowed to start on iOS without a second tap.
    unlockAudioPlayback()
    setDraft('')
    await send(text)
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
            还没有配置模型。请在根目录 <code>.env</code> 设置 <code>OPENAI_API_KEY</code>，然后重启服务。
          </span>
          <button type="button" onClick={() => void reloadHealth()} disabled={healthLoading}>
            {healthLoading ? '检测中' : '重新检测'}
          </button>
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

      <div
        ref={scrollRef}
        className="chat-scroll"
        aria-live="polite"
        onScroll={handleScroll}
      >
        {context?.summary && lastCoveredIndex === -1 && (
          <div className="context-divider">
            <span>较早的 {context.coveredMessageIds.length} 条对话已整理为摘要</span>
          </div>
        )}

        {messages.map((message, index) => {
          const isAssistant = message.role === 'assistant'
          const isLast = index === messages.length - 1
          const content = message.content.trim()

          return (
            <Fragment key={message.id}>
              <article className={`message ${isAssistant ? 'assistant' : 'user'}`}>
                <div className={`message-text ${content ? '' : 'is-empty'}`}>
                  {content
                    ? content
                    : streaming && isLast
                      ? (
                          <span className="thinking">
                            <i />
                            <i />
                            <i />
                          </span>
                        )
                      : ''}
                  {streaming && isLast && content && <span className="stream-cursor" aria-hidden="true" />}
                </div>
                {message.role === 'user' && message.replyStatus && message.replyStatus !== 'answered' && (
                  <div className={`message-status is-${message.replyStatus}`}>
                    {message.replyStatus === 'pending'
                      ? '等待回复…'
                      : message.replyStatus === 'failed'
                        ? '未收到回复'
                        : message.replyStatus === 'asleep'
                          ? '她睡了，明早会看到'
                          : '已停止'}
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
        {/* Her listening state sits directly above the box you type in, which
         * is where the eye already is while writing. */}
        <div className={`presence ${speaking ? 'is-speaking' : ''}`}>
          <span className="presence-wave" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
          {streaming ? '正在回复' : speaking ? '正在说话' : '在听你说话'}
        </div>

        <div className={`composer ${streaming ? 'is-streaming' : ''}`}>
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={(event) => {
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
              <button
                type="button"
                className="tool-button is-reserved"
                disabled
                aria-label="实时语音将在 App 版支持"
                title="实时语音将在 App 版支持"
              >
                <Mic size={17} />
              </button>
            </div>

            {streaming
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
          <span>Enter 发送 · Shift + Enter 换行</span>
          <span>{lastMessage?.role === 'assistant' ? '文字会被朗读' : '语音将在 App 版开放'}</span>
        </div>
      </footer>
      </div>
    </section>
  )
}
