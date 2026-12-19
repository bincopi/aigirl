import { useEffect, useState } from 'react'
import { Pencil, Plus, ShieldAlert, Trash2 } from 'lucide-react'

import type {
  MemoryEntry,
  MemorySourceContext,
  MemoryStatus,
  MemoryTemporalStatus,
  MemoryType,
} from '@aigirl/shared'

import { fetchMemorySource } from '../../lib/api'
import { useSettingsStore } from '../../store/useSettingsStore'
import { useMemoryStore } from '../../store/useMemoryStore'

interface Draft {
  id?: string
  type: MemoryType
  level: 0 | 1 | 2 | 3
  description: string
  body: string
  tags: string
  status?: MemoryStatus
  sensitivity: 'normal' | 'sensitive'
  validUntil: string
  shared: boolean
}

const emptyDraft: Draft = {
  type: 'other',
  level: 2,
  sensitivity: 'normal',
  validUntil: '',
  shared: false,
  description: '',
  body: '',
  tags: '',
}

const typeLabels: Record<MemoryType, string> = {
  identity: '身份',
  preference: '偏好',
  event: '事件',
  relationship: '关系',
  boundary: '边界',
  promise: '承诺',
  profile: '画像',
  state: '状态',
  other: '其他',
}

const levelLabels = ['L0 临时', 'L1 普通', 'L2 长期', 'L3 核心'] as const

const statusLabels: Record<MemoryStatus, string> = {
  candidate: '待确认',
  active: '已确认',
  corrected: '已纠正',
  superseded: '已替代',
  deleted: '已遗忘',
}

const temporalStatusLabels: Record<MemoryTemporalStatus, string> = {
  scheduled: '待发生',
  done: '已完成',
  cancelled: '已取消',
  expired: '已过期',
}

const pendingActionLabels = {
  update: '确认后将替代旧记忆',
  correct: '确认后将纠正旧记忆',
  merge: '确认后将合并旧记忆',
  conflict: '与已有记忆冲突，确认后以这条为准',
} as const

function formatDate(value: number, timezone?: string) {
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    ...(timezone ? { timeZone: timezone } : {}),
  }).format(new Date(value))
}

function temporalLine(entry: MemoryEntry): string | undefined {
  const parts: string[] = []
  if (entry.temporalStatus)
    parts.push(temporalStatusLabels[entry.temporalStatus])
  if (entry.dueAt) {
    const overdue = entry.temporalStatus === 'scheduled' && entry.dueAt < Date.now()
    parts.push(`${overdue ? '已逾期' : '到期'} ${formatDate(entry.dueAt, entry.timezone)}`)
  }
  else if (entry.eventAt) {
    parts.push(`事件 ${formatDate(entry.eventAt, entry.timezone)}`)
  }
  else if (entry.validUntil && entry.type === 'state') {
    parts.push(`有效至 ${formatDate(entry.validUntil, entry.timezone)}`)
  }
  if (entry.recurrence) {
    const unit = { daily: '天', weekly: '周', monthly: '月', yearly: '年' }[entry.recurrence.frequency]
    parts.push(entry.recurrence.interval > 1 ? `每${entry.recurrence.interval}${unit}` : `每${unit}`)
  }
  if (entry.temporalExpression)
    parts.push(`原话“${entry.temporalExpression}”`)
  return parts.length ? parts.join(' · ') : undefined
}

function TemporalLine({ entry }: { entry: MemoryEntry }) {
  const line = temporalLine(entry)
  return line ? <div className="memory-temporal">{line}</div> : null
}

function MemoryBadges({ entry }: { entry: MemoryEntry }) {
  return (
    <div className="memory-badges">
      <span className={`memory-badge status-${entry.status}`}>{statusLabels[entry.status]}</span>
      <span className="memory-badge">{typeLabels[entry.type]}</span>
      <span className="memory-badge">{levelLabels[entry.level]}</span>
      {entry.temporalStatus && (
        <span className={`memory-badge temporal-${entry.temporalStatus}`}>
          {temporalStatusLabels[entry.temporalStatus]}
        </span>
      )}
      {entry.sensitivity === 'sensitive' && (
        <span className="memory-badge is-sensitive">
          <ShieldAlert size={10} />
          敏感
        </span>
      )}
    </div>
  )
}

function SourcePanel({ entry, onLocateSource }: {
  entry: MemoryEntry
  onLocateSource?: ((messageId: string) => boolean) | undefined
}) {
  const [source, setSource] = useState<MemorySourceContext | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [locateFailed, setLocateFailed] = useState(false)

  if (entry.sourceMessageIds.length === 0 && !entry.evidence)
    return null

  async function toggle() {
    if (source) {
      setSource(null)
      return
    }
    setLoading(true)
    setError(null)
    setLocateFailed(false)
    try {
      setSource(await fetchMemorySource(entry.id))
    }
    catch (caught) {
      setError(caught instanceof Error ? caught.message : '读取来源失败。')
    }
    finally {
      setLoading(false)
    }
  }

  return (
    <div className="memory-source">
      <button type="button" className="outline-button" onClick={() => void toggle()}>
        {loading ? '正在读取来源…' : source ? '收起来源' : '查看来源'}
      </button>
      {error && <div className="inline-banner is-error">{error}</div>}
      {source && (
        <div className="memory-source-panel">
          <strong>她为什么这样记</strong>
          {source.evidence && (
            <blockquote className="memory-evidence">“{source.evidence}”</blockquote>
          )}
          {source.messages.length > 0
            ? source.messages.map(message => (
                <div
                  key={message.id}
                  className={`memory-source-message ${message.id === source.focusMessageId ? 'is-focus' : ''}`}
                >
                  <small>
                    {message.role === 'user' ? '你' : '她'} · {formatDate(message.createdAt)}
                    {message.id === source.focusMessageId ? ' · 来源消息' : ''}
                  </small>
                  {message.content || '（附件消息）'}
                </div>
              ))
            : (
                <p>
                  原对话已经不在服务端了，可能是手动添加、旧版本导入，或聊天记录已被彻底删除。
                  {source.evidence ? '上面的证据原句仍然保留。' : ''}
                </p>
              )}
          {source.focusMessageId && onLocateSource && (
            <button
              type="button"
              className="primary-button"
              onClick={() => setLocateFailed(!onLocateSource(source.focusMessageId as string))}
            >
              在聊天中定位
            </button>
          )}
          {locateFailed && (
            <p>这条来源不在当前对话里，先在上面的上下文里看；切回那段对话后可以再定位。</p>
          )}
        </div>
      )}
    </div>
  )
}

export function MemorySettings({ onLocateSource }: {
  onLocateSource?: ((messageId: string) => boolean) | undefined
} = {}) {
  const entries = useMemoryStore(state => state.entries)
  const loading = useMemoryStore(state => state.loading)
  const error = useMemoryStore(state => state.error)
  const load = useMemoryStore(state => state.load)
  const loadMore = useMemoryStore(state => state.loadMore)
  const total = useMemoryStore(state => state.total)
  const [memoryQuery, setMemoryQuery] = useState('')
  const create = useMemoryStore(state => state.create)
  const confirm = useMemoryStore(state => state.confirm)
  const reject = useMemoryStore(state => state.reject)
  const confirmMany = useMemoryStore(state => state.confirmMany)
  const rejectMany = useMemoryStore(state => state.rejectMany)
  const remove = useMemoryStore(state => state.remove)
  const setTemporalStatus = useMemoryStore(state => state.setTemporalStatus)
  const clear = useMemoryStore(state => state.clear)
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const sharedProfileEnabled = useSettingsStore(state => state.sharedProfileEnabled)
  const setSharedProfileEnabled = useSettingsStore(state => state.setSharedProfileEnabled)
  const [saving, setSaving] = useState(false)
  const [inboxQuery, setInboxQuery] = useState('')
  const [inboxFilter, setInboxFilter] = useState<'all' | 'conflict' | 'replacement' | 'temporal' | 'sensitive'>('all')
  const [selectedCandidates, setSelectedCandidates] = useState<Set<string>>(new Set())

  useEffect(() => {
    void load()
  }, [load])

  const candidates = entries.filter(entry => entry.status === 'candidate')
  const active = entries.filter(entry => entry.status === 'active')
  const history = entries.filter(entry => entry.status === 'corrected' || entry.status === 'superseded')
  const visibleCandidates = candidates
    .filter((entry) => {
      const query = inboxQuery.trim().toLowerCase()
      if (query && !`${entry.description}\n${entry.body}\n${entry.evidence ?? ''}`.toLowerCase().includes(query))
        return false
      if (inboxFilter === 'conflict')
        return entry.pendingAction?.action === 'conflict'
      if (inboxFilter === 'replacement')
        return Boolean(entry.pendingAction && entry.pendingAction.action !== 'conflict')
      if (inboxFilter === 'temporal')
        return Boolean(entry.temporalStatus || entry.eventAt || entry.dueAt)
      if (inboxFilter === 'sensitive')
        return entry.sensitivity === 'sensitive'
      return true
    })
    .sort((a, b) => {
      const rank = (entry: MemoryEntry) => entry.pendingAction?.action === 'conflict'
        ? 0
        : entry.sensitivity === 'sensitive'
          ? 1
          : 2
      return rank(a) - rank(b) || b.createdAt - a.createdAt
    })
  const selectedVisible = visibleCandidates.filter(entry => selectedCandidates.has(entry.id))
  const followUps = active
    .filter(entry => entry.temporalStatus === 'scheduled'
      && (entry.dueAt ?? entry.eventAt)
      && (entry.dueAt ?? entry.eventAt as number) <= Date.now() + 7 * 86_400_000)
    .sort((a, b) => (a.dueAt ?? a.eventAt ?? 0) - (b.dueAt ?? b.eventAt ?? 0))

  async function submit() {
    if (!draft.body.trim() || saving)
      return

    setSaving(true)
    try {
      await create({
        ...(draft.id ? { id: draft.id } : {}),
        type: draft.type,
        level: draft.level,
        description: draft.description,
        body: draft.body,
        tags: draft.tags.split(/[,，、\s]+/).map(tag => tag.trim()).filter(Boolean).slice(0, 8),
        sensitivity: draft.sensitivity,
        shared: draft.shared,
        ...(draft.validUntil
          ? { validUntil: Date.parse(`${draft.validUntil}T23:59:59+08:00`) }
          : {}),
        ...(draft.status ? { status: draft.status } : {}),
      })
      setDraft(emptyDraft)
    }
    finally {
      setSaving(false)
    }
  }

  function editEntry(entry: MemoryEntry) {
    setDraft({
      id: entry.id,
      type: entry.type,
      level: entry.level,
      description: entry.description,
      body: entry.body,
      tags: entry.tags.join('，'),
      status: entry.status,
      sensitivity: entry.sensitivity,
      validUntil: entry.validUntil
        ? new Date(entry.validUntil).toISOString().slice(0, 10)
        : '',
      shared: entry.shared ?? false,
    })
  }

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h3>长期记忆</h3>
        <p>记忆分为候选和已确认。她会在聊天后提取候选，由你确认后才参与后续回答。</p>
      </div>

      {error && <div className="inline-banner is-error">{error}</div>}

      <div className="context-stats memory-stats">
        <div>
          <span>待确认</span>
          <strong>{candidates.length} 条</strong>
        </div>
        <div>
          <span>已确认</span>
          <strong>{active.length} 条</strong>
        </div>
        <div>
          <span>历史版本</span>
          <strong>{history.length} 条</strong>
        </div>
        <div>
          <span>待跟进</span>
          <strong>{followUps.length} 条</strong>
        </div>
      </div>

      <div className="memory-search-row">
        <input
          type="search"
          value={memoryQuery}
          placeholder="搜索全部记忆（描述、正文、标签）"
          onChange={event => setMemoryQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing)
              void load(memoryQuery)
          }}
        />
        <button type="button" className="outline-button" onClick={() => void load(memoryQuery)}>
          搜索
        </button>
        {memoryQuery && (
          <button
            type="button"
            className="outline-button"
            onClick={() => {
              setMemoryQuery('')
              void load('')
            }}
          >
            清除
          </button>
        )}
      </div>
      <p className="settings-note">已加载 {entries.length} / {total} 条记忆。</p>

      {followUps.length > 0 && (
        <div className="memory-followup-section">
          <div className="memory-section-title">
            <span>待跟进</span>
            <small>已逾期或未来 7 天内到期</small>
          </div>
          {followUps.map(entry => (
            <article key={entry.id} className="memory-candidate">
              <MemoryBadges entry={entry} />
              <strong>{entry.description || entry.body.slice(0, 40)}</strong>
              <p>{entry.body}</p>
              <TemporalLine entry={entry} />
              <div className="memory-candidate-actions">
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => void setTemporalStatus(entry.id, 'done')}
                >
                  标记完成
                </button>
                <button
                  type="button"
                  className="outline-button"
                  onClick={() => void setTemporalStatus(entry.id, 'cancelled')}
                >
                  已取消
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {candidates.length > 0 && (
        <div className="memory-candidate-section">
          <div className="memory-section-title">
            <span>候选收件箱（{candidates.length}）</span>
            <small>确认后才会进入回答上下文</small>
          </div>
          <div className="memory-inbox-tools">
            <input
              type="search"
              value={inboxQuery}
              placeholder="搜索候选记忆或证据原句"
              onChange={event => setInboxQuery(event.target.value)}
            />
            <select
              value={inboxFilter}
              onChange={event => setInboxFilter(event.target.value as typeof inboxFilter)}
              aria-label="筛选候选记忆"
            >
              <option value="all">全部候选</option>
              <option value="conflict">只看冲突</option>
              <option value="replacement">只看替代/纠正/合并</option>
              <option value="temporal">只看带时间的</option>
              <option value="sensitive">只看敏感</option>
            </select>
            <div className="memory-candidate-actions">
              <button
                type="button"
                className="outline-button"
                onClick={() => setSelectedCandidates(new Set(visibleCandidates.map(entry => entry.id)))}
              >
                全选当前 {visibleCandidates.length} 条
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={selectedVisible.length === 0}
                onClick={() => {
                  void confirmMany(selectedVisible.map(entry => entry.id))
                    .then(() => setSelectedCandidates(new Set()))
                }}
              >
                批量确认（{selectedVisible.length}）
              </button>
              <button
                type="button"
                className="outline-button is-danger"
                disabled={selectedVisible.length === 0}
                onClick={() => {
                  if (window.confirm(`要拒绝选中的 ${selectedVisible.length} 条候选记忆吗？`)) {
                    void rejectMany(selectedVisible.map(entry => entry.id))
                      .then(() => setSelectedCandidates(new Set()))
                  }
                }}
              >
                批量拒绝
              </button>
            </div>
          </div>
          {visibleCandidates.length === 0 && (
            <div className="empty-note">没有符合当前搜索/筛选的候选记忆。</div>
          )}
          {visibleCandidates.map((entry) => {
            const pending = entry.pendingAction
            const target = pending?.targetMemoryId
              ? entries.find(item => item.id === pending.targetMemoryId)
              : undefined
            return (
            <article key={entry.id} className="memory-candidate">
              <label className="memory-candidate-select">
                <input
                  type="checkbox"
                  checked={selectedCandidates.has(entry.id)}
                  onChange={(event) => {
                    setSelectedCandidates((current) => {
                      const next = new Set(current)
                      if (event.target.checked)
                        next.add(entry.id)
                      else
                        next.delete(entry.id)
                      return next
                    })
                  }}
                />
                选择
              </label>
              <MemoryBadges entry={entry} />
              <strong>{entry.description || entry.body.slice(0, 40)}</strong>
              <p>{entry.body}</p>
              <TemporalLine entry={entry} />
              {pending && (
                <div className="memory-pending-action">
                  <strong>{pendingActionLabels[pending.action]}</strong>
                  {target && <span>旧记忆：{target.description || target.body.slice(0, 60)}</span>}
                  {pending.reason && <span>{pending.reason}</span>}
                </div>
              )}
              {entry.evidence && (
                <blockquote className="memory-evidence">“{entry.evidence}”</blockquote>
              )}
              <SourcePanel entry={entry} onLocateSource={onLocateSource} />
              <div className="memory-confidence">
                置信度 {Math.round(entry.confidence * 100)}% · 重要性 {Math.round(entry.importance * 100)}%
              </div>
              <div className="memory-candidate-actions">
                <button type="button" className="primary-button" onClick={() => void confirm(entry.id)}>
                  确认记住
                </button>
                <button type="button" className="outline-button is-danger" onClick={() => void reject(entry.id)}>
                  不记住
                </button>
                <button type="button" className="outline-button" onClick={() => editEntry(entry)}>
                  <Pencil size={13} />
                  先修改
                </button>
              </div>
            </article>
            )
          })}
        </div>
      )}

      <button
        type="button"
        className={`toggle-row ${sharedProfileEnabled ? 'is-on' : ''}`}
        onClick={() => setSharedProfileEnabled(!sharedProfileEnabled)}
        aria-pressed={sharedProfileEnabled}
      >
        <span>跨角色共享基础资料（默认关；只共享你逐条标记的资料/身份记忆）</span>
        <i />
      </button>

      <div className="memory-form">
        <div className="memory-section-title">
          <span>{draft.id ? '编辑记忆' : '手动添加记忆'}</span>
          <small>手动添加会直接成为已确认记忆</small>
        </div>
        <div className="field-row">
          <label className="field">
            <span>类型</span>
            <select
              value={draft.type}
              onChange={event => setDraft(current => ({ ...current, type: event.target.value as MemoryType }))}
            >
              {Object.entries(typeLabels).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>等级</span>
            <select
              value={draft.level}
              onChange={event => setDraft(current => ({ ...current, level: Number(event.target.value) as 0 | 1 | 2 | 3 }))}
            >
              {levelLabels.map((label, index) => (
                <option key={label} value={index}>{label}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          <span>索引描述</span>
          <input
            type="text"
            value={draft.description}
            maxLength={150}
            placeholder="例如：对方喜欢无糖乌龙茶"
            onChange={event => setDraft(current => ({ ...current, description: event.target.value }))}
          />
        </label>
        <label className="field">
          <span>具体内容</span>
          <textarea
            value={draft.body}
            maxLength={2000}
            rows={4}
            placeholder="写下需要她记住的细节，以及必要的上下文。"
            onChange={event => setDraft(current => ({ ...current, body: event.target.value }))}
          />
        </label>
        <label className="field">
          <span>召回标签</span>
          <input
            type="text"
            value={draft.tags}
            placeholder="以后可能怎么问到它，例如：乌龙茶，饮料"
            onChange={event => setDraft(current => ({ ...current, tags: event.target.value }))}
          />
        </label>
        <div className="field-row">
          <label className="field">
            <span>敏感级别</span>
            <select
              value={draft.sensitivity}
              onChange={event => setDraft(current => ({
                ...current,
                sensitivity: event.target.value as 'normal' | 'sensitive',
              }))}
            >
              <option value="normal">普通</option>
              <option value="sensitive">敏感</option>
            </select>
          </label>
          <label className="field">
            <span>有效期至（可空）</span>
            <input
              type="date"
              value={draft.validUntil}
              onChange={event => setDraft(current => ({ ...current, validUntil: event.target.value }))}
            />
          </label>
        </div>
        {(draft.type === 'profile' || draft.type === 'identity') && (
          <button
            type="button"
            className={`toggle-row ${draft.shared ? 'is-on' : ''}`}
            onClick={() => setDraft(current => ({ ...current, shared: !current.shared }))}
            aria-pressed={draft.shared}
          >
            <span>可跨角色共享这条基础资料（需同时开启下方开关）</span>
            <i />
          </button>
        )}
        <div className="button-row">
          <button type="button" className="primary-button" onClick={() => void submit()} disabled={!draft.body.trim() || saving}>
            <Plus size={15} />
            {saving ? '保存中' : draft.id ? '保存修改' : '添加记忆'}
          </button>
          {draft.id && (
            <button type="button" className="outline-button" onClick={() => setDraft(emptyDraft)}>
              取消编辑
            </button>
          )}
        </div>
      </div>

      <div className="memory-list">
        {loading && <div className="empty-note">正在读取记忆……</div>}
        {!loading && entries.length === 0 && (
          <div className="empty-note">
            还没有记忆。聊天后，她会把可能值得记住的内容放进候选区。
          </div>
        )}
        {active.map(entry => (
          <article key={entry.id} className="memory-item">
            <MemoryBadges entry={entry} />
            <div className="memory-item-head">
              <strong>{entry.description || entry.body.slice(0, 40)}</strong>
              <span>{formatDate(entry.updatedAt)}</span>
            </div>
            <p>{entry.body}</p>
            <TemporalLine entry={entry} />
            <SourcePanel entry={entry} onLocateSource={onLocateSource} />
            <div className="memory-item-actions">
              {entry.temporalStatus === 'scheduled' && (
                <>
                  <button type="button" onClick={() => void setTemporalStatus(entry.id, 'done')}>
                    标记完成
                  </button>
                  <button type="button" onClick={() => void setTemporalStatus(entry.id, 'cancelled')}>
                    已取消
                  </button>
                </>
              )}
              {entry.temporalStatus && entry.temporalStatus !== 'scheduled' && (
                <button type="button" onClick={() => void setTemporalStatus(entry.id, 'scheduled')}>
                  重新打开
                </button>
              )}
              <button type="button" onClick={() => editEntry(entry)}>
                <Pencil size={13} />
                编辑
              </button>
              <button
                type="button"
                className="is-danger"
                onClick={() => {
                  if (window.confirm('要删除这条记忆吗？'))
                    void remove(entry.id)
                }}
              >
                <Trash2 size={13} />
                删除
              </button>
            </div>
          </article>
        ))}
      </div>

      {entries.length < total && (
        <button type="button" className="outline-button" disabled={loading} onClick={() => void loadMore()}>
          {loading ? '加载中…' : `加载更多（还剩 ${total - entries.length} 条）`}
        </button>
      )}

      {history.length > 0 && (
        <details className="memory-history">
          <summary>已纠正或已替代的记忆（{history.length}）</summary>
          {history.map(entry => (
            <article key={entry.id} className="memory-item is-history">
              <MemoryBadges entry={entry} />
              <div className="memory-item-head">
                <strong>{entry.description || entry.body.slice(0, 40)}</strong>
                <span>{formatDate(entry.updatedAt)}</span>
              </div>
              <p>{entry.body}</p>
              <TemporalLine entry={entry} />
              <SourcePanel entry={entry} onLocateSource={onLocateSource} />
            </article>
          ))}
        </details>
      )}

      <button
        type="button"
        className="outline-button is-danger"
        onClick={() => {
          if (entries.length > 0 && window.confirm('要清空所有长期记忆和版本历史吗？'))
            void clear()
        }}
        disabled={entries.length === 0}
      >
        <Trash2 size={15} />
        清空全部记忆
      </button>
    </section>
  )
}
