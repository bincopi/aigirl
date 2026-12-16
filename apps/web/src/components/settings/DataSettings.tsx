import { useRef, useState } from 'react'

import { Download, Eraser, MessageSquarePlus, RotateCcw, Search, Trash2, Upload } from 'lucide-react'

import { apiHeaders } from '../../lib/api-headers'
import { detectWebgl, hasCubismCore } from '../../lib/capabilities'
import { clearAllLocalConversations } from '../../lib/conversation'
import {
  applyClientBackupData,
  downloadFullBackup,
  snapshotBeforeClear,
} from '../../lib/client-backup'
import type { ClientBackupData } from '../../lib/client-backup'
import { fetchMessagePage } from '../../lib/api'
import type { ChatMessage } from '@aigirl/shared'
import { useChatStore } from '../../store/useChatStore'
import { useHealthStore } from '../../store/useHealthStore'
import { useMemoryStore } from '../../store/useMemoryStore'
import { useSettingsStore } from '../../store/useSettingsStore'

interface BackupCounts {
  messages?: number
  memories?: number
  conversations?: number
  attachments?: number
  memoriesByCharacter?: Record<string, number>
}

interface InspectResult {
  exportedAt: number
  counts: BackupCounts & Record<string, number | undefined>
  characters: string[]
  conflicts?: Array<{ table: string, incoming: number, existing: number, conflicting: number }>
  hasClientData?: boolean
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'inspecting', name: string }
  | { kind: 'ready', name: string, file: File, result: InspectResult }
  | { kind: 'importing', name: string }
  | { kind: 'done', rows: number, characters: string[], unknown: string[], attachments: number }
  | { kind: 'failed', message: string }

/**
 * 设置 → 数据: clearing, plus bringing a laptop's history onto the phone.
 *
 * The import is a file the user picks, inspected and confirmed before anything
 * is written. Import replaces every table the app owns — the confirmation
 * says so, because the one thing worse than losing a history is losing it to a
 * dialog that read like "merge".
 */
export function DataSettings() {
  const startNewConversation = useChatStore(state => state.startNewConversation)
  const deleteHistory = useChatStore(state => state.deleteHistory)
  const clearContextSummary = useChatStore(state => state.clearContextSummary)
  const clearMemory = useMemoryStore(state => state.clear)
  const [dataNote, setDataNote] = useState<string | null>(null)
  const resetSettings = useSettingsStore(state => state.reset)
  const health = useHealthStore(state => state.health)
  const live2dReady = hasCubismCore() && detectWebgl()

  const fileInput = useRef<HTMLInputElement>(null)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [historyQuery, setHistoryQuery] = useState('')
  const [historyDate, setHistoryDate] = useState('')
  const [historyResults, setHistoryResults] = useState<ChatMessage[] | null>(null)
  const [historyTotal, setHistoryTotal] = useState(0)
  const [historyNote, setHistoryNote] = useState<string | null>(null)

  const searchHistory = async (favoriteOnly = false) => {
    try {
      const page = await fetchMessagePage({
        query: historyQuery.trim() || undefined,
        date: historyDate || undefined,
        favoriteOnly,
        limit: 50,
      })
      setHistoryResults(page.messages)
      setHistoryTotal(page.total)
      setHistoryNote(null)
    }
    catch (error) {
      setHistoryNote(error instanceof Error ? error.message : '搜索失败。')
    }
  }

  const rollback = async () => {
    if (!window.confirm('要回滚到上次导入/清理前的自动备份吗？当前数据会被那份备份覆盖。'))
      return
    try {
      const response = await fetch('/api/v1/backup/rollback', {
        method: 'POST',
        headers: apiHeaders(),
      })
      const body = await response.json().catch(() => null) as
        | { rows: number }
        | { error?: { message?: string } }
        | null
      if (!response.ok || !body || !('rows' in body))
        throw new Error((body && 'error' in body ? body.error?.message : undefined) || '回滚失败。')
      clearAllLocalConversations()
      setDataNote(`已回滚 ${body.rows} 行数据，重新打开应用后生效。`)
    }
    catch (error) {
      setDataNote(error instanceof Error ? error.message : '回滚失败。')
    }
  }

  const inspect = async (file: File) => {
    setPhase({ kind: 'inspecting', name: file.name })
    try {
      const form = new FormData()
      form.append('file', file)
      const response = await fetch('/api/v1/backup/inspect', { method: 'POST', headers: apiHeaders(), body: form })
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: { message?: string } } | null
        throw new Error(body?.error?.message || `读取失败（${response.status}）`)
      }
      const result = await response.json() as InspectResult
      setPhase({ kind: 'ready', name: file.name, file, result })
    }
    catch (error) {
      setPhase({ kind: 'failed', message: error instanceof Error ? error.message : '读取备份失败。' })
    }
  }

  const runImport = async (file: File, name: string, mode: 'replace' | 'merge') => {
    setPhase({ kind: 'importing', name })
    try {
      const form = new FormData()
      form.append('file', file)
      const response = await fetch(`/api/v1/backup/import?mode=${mode}`, { method: 'POST', headers: apiHeaders(), body: form })
      const body = await response.json().catch(() => null) as
        | {
            rows: number
            characters: string[]
            unknownCharacters: string[]
            attachmentsRestored?: number
            clientData?: ClientBackupData | null
          }
        | { error?: { message?: string } }
        | null
      if (!response.ok || !body || !('rows' in body))
        throw new Error((body && 'error' in body ? body.error?.message : undefined) || `导入失败（${response.status}）`)
      applyClientBackupData(body.clientData)
      setPhase({
        kind: 'done',
        rows: body.rows,
        characters: body.characters,
        unknown: body.unknownCharacters,
        attachments: body.attachmentsRestored ?? 0,
      })
      // Local storage is the transcript's primary copy and `hydrate()` prefers
      // it, so the database import alone would stay invisible. Dropping the
      // cached transcripts makes the next load read the imported history. The
      // page is reloaded from the banner rather than here so the user sees the
      // outcome first.
      clearAllLocalConversations()
      useHealthStore.getState().load?.()
    }
    catch (error) {
      setPhase({ kind: 'failed', message: error instanceof Error ? error.message : '导入失败。' })
    }
  }

  const counts = phase.kind === 'ready' ? phase.result.counts : undefined
  const messageCount = typeof counts?.messages === 'number' ? counts.messages : 0
  const memoryCount = typeof counts?.memories === 'number' ? counts.memories : 0
  const conversationCount = typeof counts?.conversations === 'number' ? counts.conversations : 0

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h3>数据</h3>
        <p>聊天记录、记忆和设置保存在不同位置，可以分别清理。</p>
      </div>

      {dataNote && <div className="inline-banner is-warning">{dataNote}</div>}

      <div className="data-list">
        <button
          type="button"
          onClick={() => {
            if (window.confirm('要开启一段新对话吗？旧对话仍保留在服务端，长期记忆不会删除。'))
              void startNewConversation()
          }}
        >
          <MessageSquarePlus size={17} />
          <span>
            <strong>开启新对话</strong>
            <small>只换一段新的聊天，旧记录和记忆都保留。</small>
          </span>
        </button>
        <button
          type="button"
          onClick={() => {
            if (!window.confirm('要彻底删除这位角色的全部聊天记录吗？服务端消息和附件都会删除；删除前会自动备份一份，可在下方回滚。长期记忆不会删除。'))
              return
            setDataNote(null)
            void snapshotBeforeClear()
            void deleteHistory()
              .then((result) => {
                if (result.attachmentFailures > 0)
                  setDataNote(`聊天记录已删除，但有 ${result.attachmentFailures} 个附件文件没能删除。`)
              })
              .catch((error: unknown) => {
                setDataNote(error instanceof Error ? error.message : '删除聊天记录失败。')
              })
          }}
        >
          <Eraser size={17} />
          <span>
            <strong>彻底删除聊天记录</strong>
            <small>删除服务端消息、附件和本机记录，不删除记忆。</small>
          </span>
        </button>
        <button
          type="button"
          onClick={() => {
            if (!window.confirm('要清空所有长期记忆吗？'))
              return
            const alsoClearSummary = window.confirm(
              '同时清理上下文摘要吗？摘要里可能还留着同样的事实。点“确定”一起清理，点“取消”只清长期记忆。',
            )
            void (async () => {
              await snapshotBeforeClear()
              await clearMemory()
              if (alsoClearSummary)
                await clearContextSummary()
            })()
          }}
        >
          <Trash2 size={17} />
          <span>
            <strong>清空记忆</strong>
            <small>删除服务端保存的长期事实，可同时清理摘要。</small>
          </span>
        </button>
        <button
          type="button"
          onClick={() => {
            if (window.confirm('要恢复语音、模型和称呼设置吗？'))
              resetSettings()
          }}
        >
          <RotateCcw size={17} />
          <span>
            <strong>恢复设置</strong>
            <small>不会影响对话或记忆。</small>
          </span>
        </button>
      </div>

      <div className="settings-section-head is-spaced">
        <h3>历史记录</h3>
        <p>在服务端全部聊天里搜索、按日期跳转，或只看收藏的消息。超过本机保留的 300 条也能找到。</p>
      </div>
      <div className="backup-card">
        <div className="memory-search-row">
          <input
            value={historyQuery}
            onChange={event => setHistoryQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                void searchHistory()
            }}
            placeholder="搜索全部聊天记录"
          />
          <input
            type="date"
            value={historyDate}
            onChange={event => setHistoryDate(event.target.value)}
            aria-label="跳转到日期"
          />
          <button type="button" className="outline-button" onClick={() => void searchHistory()}>
            <Search size={13} /> 搜索
          </button>
          <button type="button" className="outline-button" onClick={() => void searchHistory(true)}>
            ★ 收藏
          </button>
        </div>
        {historyNote && <div className="inline-banner is-error">{historyNote}</div>}
        {historyResults && (
          <>
            <small className="settings-hint">共 {historyTotal} 条，显示 {historyResults.length} 条。</small>
            <div className="history-results">
              {historyResults.map(message => (
                <div key={message.id} className="history-result">
                  <small>
                    {new Date(message.createdAt).toLocaleString()}
                    {message.role === 'assistant' ? ' · 她' : ' · 你'}
                    {message.favorite ? ' · ★' : ''}
                  </small>
                  <p>{message.content.slice(0, 200)}</p>
                </div>
              ))}
              {historyResults.length === 0 && <p className="settings-hint">没有找到。</p>}
            </div>
          </>
        )}
      </div>

      <div className="settings-section-head is-spaced">
        <h3>备份与恢复</h3>
        <p>
          一键导出完整备份（消息、记忆、附件、摘要、设置和角色状态），换设备时在那边导入。
          导入前会自动备份当前数据，选错文件可以回滚。
        </p>
      </div>

      <div className="backup-card">
        <div className="settings-actions">
          <button
            type="button"
            className="outline-button"
            onClick={() => void downloadFullBackup().catch((error: unknown) => {
              setPhase({ kind: 'failed', message: error instanceof Error ? error.message : '导出失败。' })
            })}
          >
            <Download size={13} /> 导出完整备份
          </button>
          <button type="button" className="outline-button" onClick={() => void rollback()}>
            <RotateCcw size={13} /> 回滚到自动备份
          </button>
        </div>

        <label className="backup-file">
          <input
            ref={fileInput}
            type="file"
            accept="application/json,.json"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file)
                void inspect(file)
            }}
          />
          <Upload size={13} /> 选择备份文件导入
        </label>

        {phase.kind === 'inspecting' && (
          <div className="inline-banner is-warning">正在读取 {phase.name}…</div>
        )}

        {phase.kind === 'ready' && (
          <>
            <div className="backup-counts">
              <div><strong>{memoryCount}</strong><span>条记忆</span></div>
              <div><strong>{messageCount}</strong><span>条消息</span></div>
              <div><strong>{conversationCount}</strong><span>段对话</span></div>
              <div><strong>{counts?.attachments ?? 0}</strong><span>个附件</span></div>
            </div>
            <small className="settings-hint">
              {phase.result.exportedAt > 0 && `导出时间：${new Date(phase.result.exportedAt).toLocaleString()}`}
              {phase.result.characters.length > 0 && `　角色：${phase.result.characters.join('、')}`}
              {phase.result.hasClientData ? '　含设置与摘要' : ''}
            </small>
            {(phase.result.conflicts ?? []).some(item => item.conflicting > 0) && (
              <small className="settings-hint">
                冲突预览：
                {(phase.result.conflicts ?? [])
                  .filter(item => item.conflicting > 0)
                  .map(item => `${item.table} ${item.conflicting}/${item.incoming} 条已存在`)
                  .join('；')}
                。合并时已存在的保留较新的一份。
              </small>
            )}
            <div className="inline-banner is-warning">
              覆盖导入会替换现有全部数据；合并导入只补缺失的、冲突保留较新的。两种方式导入前都会自动备份，可回滚。
            </div>
            <div className="settings-actions">
              <button type="button" className="outline-button" onClick={() => setPhase({ kind: 'idle' })}>
                取消
              </button>
              <button
                type="button"
                className="outline-button"
                onClick={() => void runImport(phase.file, phase.name, 'merge')}
              >
                合并导入
              </button>
              <button
                type="button"
                className="outline-button is-danger"
                onClick={() => void runImport(phase.file, phase.name, 'replace')}
              >
                覆盖并导入
              </button>
            </div>
          </>
        )}

        {phase.kind === 'importing' && (
          <div className="inline-banner is-warning">正在写入 {phase.name}…</div>
        )}

        {phase.kind === 'done' && (
          <>
            <div className="inline-banner">
              已导入 {phase.rows} 行数据、{phase.attachments} 个附件
              {phase.characters.length > 0 ? `（${phase.characters.join('、')}）` : ''}。
              重新打开应用后生效。如果导错了，可以点上方“回滚到自动备份”。
              {phase.unknown.length > 0 && ' 其中有这个版本不认识的角色，数据已保留但暂时看不到。'}
            </div>
            <div className="settings-actions">
              <button type="button" className="outline-button" onClick={() => window.location.reload()}>
                重新打开应用
              </button>
            </div>
          </>
        )}

        {phase.kind === 'failed' && (
          <div className="inline-banner is-error">{phase.message}</div>
        )}
      </div>

      <div className="settings-section-head reserved-head">
        <h3>已预留的能力</h3>
        <p>这些接口已经定义，当前版本先不开放。</p>
      </div>

      <div className="capability-list">
        <div><span>实时语音对话</span><code>{health?.capabilities.realtimeVoice ? '可用' : 'App 阶段'}</code></div>
        <div><span>服务端 TTS</span><code>{health?.capabilities.serverTts ? '可用' : 'v0.2'}</code></div>
        <div><span>Live2D</span><code>{live2dReady ? '可用' : '当前浏览器不可用'}</code></div>
        <div><span>云同步</span><code>{health?.capabilities.cloudSync ? '可用' : '预留'}</code></div>
      </div>
    </section>
  )
}
