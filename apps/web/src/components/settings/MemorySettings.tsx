import { useEffect, useState } from 'react'
import { Pencil, Plus, ShieldAlert, Trash2 } from 'lucide-react'

import type { MemoryEntry, MemoryStatus, MemoryType } from '@aigirl/shared'

import { useMemoryStore } from '../../store/useMemoryStore'

interface Draft {
  id?: string
  type: MemoryType
  level: 0 | 1 | 2 | 3
  description: string
  body: string
  status?: MemoryStatus
}

const emptyDraft: Draft = {
  type: 'other',
  level: 2,
  description: '',
  body: '',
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

function formatDate(value: number) {
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))
}

function MemoryBadges({ entry }: { entry: MemoryEntry }) {
  return (
    <div className="memory-badges">
      <span className={`memory-badge status-${entry.status}`}>{statusLabels[entry.status]}</span>
      <span className="memory-badge">{typeLabels[entry.type]}</span>
      <span className="memory-badge">{levelLabels[entry.level]}</span>
      {entry.sensitivity === 'sensitive' && (
        <span className="memory-badge is-sensitive">
          <ShieldAlert size={10} />
          敏感
        </span>
      )}
    </div>
  )
}

export function MemorySettings() {
  const entries = useMemoryStore(state => state.entries)
  const loading = useMemoryStore(state => state.loading)
  const error = useMemoryStore(state => state.error)
  const load = useMemoryStore(state => state.load)
  const create = useMemoryStore(state => state.create)
  const confirm = useMemoryStore(state => state.confirm)
  const reject = useMemoryStore(state => state.reject)
  const remove = useMemoryStore(state => state.remove)
  const clear = useMemoryStore(state => state.clear)
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void load()
  }, [load])

  const candidates = entries.filter(entry => entry.status === 'candidate')
  const active = entries.filter(entry => entry.status === 'active')
  const history = entries.filter(entry => entry.status === 'corrected' || entry.status === 'superseded')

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
      status: entry.status,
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
          <span>存储</span>
          <strong>SQLite</strong>
        </div>
      </div>

      {candidates.length > 0 && (
        <div className="memory-candidate-section">
          <div className="memory-section-title">
            <span>她不确定要不要记住</span>
            <small>确认后才会进入回答上下文</small>
          </div>
          {candidates.map(entry => (
            <article key={entry.id} className="memory-candidate">
              <MemoryBadges entry={entry} />
              <strong>{entry.description || entry.body.slice(0, 40)}</strong>
              <p>{entry.body}</p>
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
          ))}
        </div>
      )}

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
            <div className="memory-item-actions">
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
