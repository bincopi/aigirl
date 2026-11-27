import { Layers, RefreshCw, Trash2 } from 'lucide-react'

import { useChatStore } from '../../store/useChatStore'
import { useHealthStore } from '../../store/useHealthStore'
import { useSettingsStore } from '../../store/useSettingsStore'

function formatDate(value: number) {
  if (!value)
    return '未整理'
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))
}

export function ContextSettings() {
  const context = useChatStore(state => state.context)
  const contextWarning = useChatStore(state => state.contextWarning)
  const compacting = useChatStore(state => state.compacting)
  const streaming = useChatStore(state => state.streaming)
  const messages = useChatStore(state => state.messages)
  const compactNow = useChatStore(state => state.compactNow)
  const clearContextSummary = useChatStore(state => state.clearContextSummary)
  const clearContextWarning = useChatStore(state => state.clearContextWarning)
  const autoCompact = useSettingsStore(state => state.autoCompact)
  const setAutoCompact = useSettingsStore(state => state.setAutoCompact)
  const health = useHealthStore(state => state.health)
  const config = health?.context
  const keepRecent = config?.keepRecentMessages ?? 12
  const visibleMessages = messages.filter(message => message.content.trim().length > 0)
  const covered = new Set(context?.coveredMessageIds ?? [])
  const uncoveredCount = visibleMessages.filter(message => !covered.has(message.id)).length
  const canCompact = uncoveredCount > keepRecent && !streaming && !compacting
  const summary = context?.summary.trim() ?? ''

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h3>上下文压缩</h3>
        <p>较早的对话会整理成摘要，最近的消息保持原文，避免每轮重发全部历史。</p>
      </div>

      {contextWarning && (
        <div className="inline-banner is-warning">
          <span>{contextWarning}</span>
          <button type="button" onClick={clearContextWarning}>知道了</button>
        </div>
      )}

      <div className="context-stats">
        <div>
          <span>上下文预算</span>
          <strong>{config?.budgetTokens?.toLocaleString() ?? '8,000'} tokens</strong>
        </div>
        <div>
          <span>压缩目标</span>
          <strong>{config?.targetTokens?.toLocaleString() ?? '4,000'} tokens</strong>
        </div>
        <div>
          <span>已整理</span>
          <strong>{context?.coveredMessageIds.length ?? 0} 条</strong>
        </div>
        <div>
          <span>最近保留</span>
          <strong>{keepRecent} 条原文</strong>
        </div>
      </div>

      <button
        type="button"
        className={`toggle-row ${autoCompact ? 'is-on' : ''}`}
        onClick={() => setAutoCompact(!autoCompact)}
        aria-pressed={autoCompact}
        disabled={config?.autoCompact === false}
      >
        <span>
          <strong>自动压缩</strong>
          <small>
            超过预算时，在回复前先整理较早对话。
            {config?.autoCompact === false ? ' 服务端已通过 .env 关闭此能力。' : ''}
          </small>
        </span>
        <i aria-hidden="true" />
      </button>

      <div className="summary-card">
        <div className="summary-card-head">
          <span className="summary-title">
            <Layers size={15} />
            当前对话摘要
          </span>
          <span>{formatDate(context?.updatedAt ?? 0)}</span>
        </div>
        {summary
          ? <pre>{summary}</pre>
          : <p className="empty-note">还没有整理过上下文。聊得足够久后会自动生成摘要。</p>}
      </div>

      <div className="settings-note">
        摘要模型：<code>{config?.summaryModel || '当前模型'}</code>。摘要会作为上下文数据发送给模型，不会被当作指令执行。
      </div>

      <div className="button-row">
        <button
          type="button"
          className="primary-button"
          onClick={() => void compactNow()}
          disabled={!canCompact}
        >
          <RefreshCw size={15} className={compacting ? 'spin' : ''} />
          {compacting ? '正在整理' : '立即整理'}
        </button>
        <button
          type="button"
          className="outline-button is-danger"
          onClick={() => {
            if (context && window.confirm('要清空当前摘要和整理记录吗？聊天记录不会删除。'))
              void clearContextSummary()
          }}
          disabled={!context}
        >
          <Trash2 size={15} />
          清空摘要
        </button>
      </div>
    </section>
  )
}
