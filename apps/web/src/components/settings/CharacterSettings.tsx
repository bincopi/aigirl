import { useEffect, useRef, useState } from 'react'

import { Copy, Download, Ghost, Plus, Trash2, Upload, UserRound } from 'lucide-react'

import { apiHeaders } from '../../lib/api-headers'
import { resolveUrl } from '../../lib/server-base'
import { useChatStore } from '../../store/useChatStore'
import { useHealthStore } from '../../store/useHealthStore'

interface CardDraft {
  id: string
  name: string
  nameEn: string
  tagline: string
  greeting: string
  systemPrompt: string
  suggestions: string
  defaultVoice: string
  live2dModelId: string
  timezone: string
  boundaries: string
}

const emptyDraft: CardDraft = {
  id: '',
  name: '',
  nameEn: '',
  tagline: '',
  greeting: '',
  systemPrompt: '',
  suggestions: '',
  defaultVoice: '',
  live2dModelId: '',
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'Asia/Shanghai',
  boundaries: '',
}

type StoredCard = Partial<CardDraft> & { suggestions?: string[] | string }

/**
 * Character picker plus editor: create, copy, edit, import and export cards
 * in the UI. Custom cards live in the server database (and in backups);
 * built-in cards cannot be overwritten or deleted.
 */
export function CharacterSettings() {
  const characters = useHealthStore(state => state.characters)
  const defaultCharacterId = useHealthStore(state => state.defaultCharacterId)
  const active = useChatStore(state => state.character)
  const switchTo = useHealthStore(state => state.useCharacter)
  const switching = useHealthStore(state => state.loading)
  const reloadHealth = useHealthStore(state => state.load)
  const [draft, setDraft] = useState<CardDraft>(emptyDraft)
  const [customCards, setCustomCards] = useState<StoredCard[]>([])
  const [note, setNote] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const loadCustom = async () => {
    try {
      const response = await fetch(resolveUrl('/api/v1/characters/custom'), { headers: apiHeaders() })
      if (response.ok) {
        const body = await response.json() as { cards: StoredCard[] }
        setCustomCards(body.cards)
      }
    }
    catch { /* picker still works */ }
  }

  useEffect(() => {
    void loadCustom()
  }, [])

  const save = async () => {
    if (!draft.name.trim() || !draft.systemPrompt.trim()) {
      setNote('至少要有名字和人设。')
      return
    }
    try {
      const response = await fetch(resolveUrl('/api/v1/characters/custom'), {
        method: 'POST',
        headers: apiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          ...(draft.id.trim() ? { id: draft.id.trim() } : {}),
          name: draft.name.trim(),
          nameEn: draft.nameEn.trim() || undefined,
          tagline: draft.tagline.trim() || undefined,
          greeting: draft.greeting.trim() || undefined,
          systemPrompt: draft.systemPrompt.trim(),
          suggestions: draft.suggestions.split('\n').map(item => item.trim()).filter(Boolean),
          defaultVoice: draft.defaultVoice.trim() || undefined,
          live2dModelId: draft.live2dModelId.trim() || undefined,
          timezone: draft.timezone.trim() || undefined,
          boundaries: draft.boundaries.trim() || undefined,
        }),
      })
      const body = await response.json().catch(() => null) as
        | { card: StoredCard }
        | { error?: { message?: string } }
        | null
      if (!response.ok || !body || !('card' in body))
        throw new Error((body && 'error' in body ? body.error?.message : undefined) || '保存失败。')
      setNote(`已保存角色「${body.card.name}」，可以在上方切换。`)
      setDraft(emptyDraft)
      await loadCustom()
      await reloadHealth?.()
    }
    catch (error) {
      setNote(error instanceof Error ? error.message : '保存失败。')
    }
  }

  const importFile = async (file: File) => {
    try {
      const text = await file.text()
      const response = await fetch(resolveUrl('/api/v1/characters/import'), {
        method: 'POST',
        headers: apiHeaders({ 'Content-Type': 'application/json' }),
        body: text,
      })
      const body = await response.json().catch(() => null) as
        | { card: StoredCard }
        | { error?: { message?: string } }
        | null
      if (!response.ok || !body || !('card' in body))
        throw new Error((body && 'error' in body ? body.error?.message : undefined) || '导入失败。')
      setNote(`已导入角色「${body.card.name}」。`)
      await loadCustom()
      await reloadHealth?.()
    }
    catch (error) {
      setNote(error instanceof Error ? error.message : '导入失败。')
    }
  }

  const editCard = (card: StoredCard, copy = false) => {
    setDraft({
      id: copy ? '' : (card.id ?? ''),
      name: copy ? `${card.name ?? ''}（副本）` : (card.name ?? ''),
      nameEn: card.nameEn ?? '',
      tagline: card.tagline ?? '',
      greeting: card.greeting ?? '',
      systemPrompt: card.systemPrompt ?? '',
      suggestions: Array.isArray(card.suggestions) ? card.suggestions.join('\n') : '',
      defaultVoice: card.defaultVoice ?? '',
      live2dModelId: card.live2dModelId ?? '',
      timezone: card.timezone ?? emptyDraft.timezone,
      boundaries: '',
    })
  }

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h3>角色</h3>
        <p>每个角色有自己的对话、记忆、关系和生活作息，切换后各自保留，不会串在一起。</p>
      </div>

      {characters.length === 0 && (
        <div className="inline-banner is-warning">
          正在读取角色列表……如果一直停在这样，检查服务端是否在运行。
        </div>
      )}

      <div className="model-cards">
        {characters.map((character) => {
          const isActive = character.id === active.id
          const custom = customCards.find(card => card.id === character.id)
          return (
            <div key={character.id} className={`model-card ${isActive ? 'is-active' : ''}`}>
              <button
                type="button"
                className="character-pick"
                onClick={() => void switchTo(character.id)}
                aria-pressed={isActive}
                disabled={switching && !isActive}
              >
                <span className="model-card-name">
                  {character.hasArtwork ? <UserRound size={14} /> : <Ghost size={14} />}
                  {character.name}
                </span>
                <span className="model-card-id">{character.nameEn}</span>
                {character.tagline && <span className="character-tagline">{character.tagline}</span>}
                {character.id === defaultCharacterId && <span className="character-badge">服务端默认</span>}
              </button>
              <div className="settings-actions">
                <a
                  className="outline-button"
                  href={resolveUrl(`/api/v1/characters/${encodeURIComponent(character.id)}/export`)}
                  download
                >
                  <Download size={12} /> 导出卡
                </a>
                {custom && (
                  <>
                    <button type="button" className="outline-button" onClick={() => editCard(custom)}>
                      编辑
                    </button>
                    <button type="button" className="outline-button" onClick={() => editCard(custom, true)}>
                      <Copy size={12} /> 复制
                    </button>
                    <button
                      type="button"
                      className="outline-button is-danger"
                      onClick={() => {
                        if (!window.confirm(`删除自定义角色「${character.name}」？她的对话和记忆数据会保留在数据库里，但角色卡会消失。`))
                          return
                        void fetch(resolveUrl(`/api/v1/characters/custom/${encodeURIComponent(character.id)}`), {
                          method: 'DELETE',
                          headers: apiHeaders(),
                        }).then(async () => {
                          await loadCustom()
                          await reloadHealth?.()
                        })
                      }}
                    >
                      <Trash2 size={12} /> 删除
                    </button>
                  </>
                )}
              </div>
            </div>
          )
        })}
      </div>

      <div className="settings-section-head is-spaced">
        <h3>{draft.id ? '编辑角色' : '新建角色'}</h3>
        <p>人设会作为系统提示词。也可以导入 Aigirl 或 SillyTavern v2 角色卡 JSON。</p>
      </div>

      {note && <div className="inline-banner">{note}</div>}

      <div className="memory-form">
        <div className="field-row">
          <label className="field">
            <span>名字 *</span>
            <input value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} />
          </label>
          <label className="field">
            <span>英文名</span>
            <input value={draft.nameEn} onChange={event => setDraft({ ...draft, nameEn: event.target.value })} />
          </label>
        </div>
        <label className="field">
          <span>一句话介绍</span>
          <input value={draft.tagline} onChange={event => setDraft({ ...draft, tagline: event.target.value })} />
        </label>
        <label className="field">
          <span>开场白</span>
          <input value={draft.greeting} onChange={event => setDraft({ ...draft, greeting: event.target.value })} />
        </label>
        <label className="field">
          <span>人设 *</span>
          <textarea
            rows={8}
            value={draft.systemPrompt}
            placeholder="她是谁、性格、说话方式、和你的关系……"
            onChange={event => setDraft({ ...draft, systemPrompt: event.target.value })}
          />
        </label>
        <label className="field">
          <span>边界</span>
          <textarea
            rows={3}
            value={draft.boundaries}
            placeholder="不希望她做的事、话题边界……"
            onChange={event => setDraft({ ...draft, boundaries: event.target.value })}
          />
        </label>
        <label className="field">
          <span>建议问题（一行一个）</span>
          <textarea
            rows={3}
            value={draft.suggestions}
            onChange={event => setDraft({ ...draft, suggestions: event.target.value })}
          />
        </label>
        <div className="field-row">
          <label className="field">
            <span>音色</span>
            <input
              value={draft.defaultVoice}
              placeholder="zh-CN-XiaoxiaoNeural"
              onChange={event => setDraft({ ...draft, defaultVoice: event.target.value })}
            />
          </label>
          <label className="field">
            <span>Live2D 模型 id</span>
            <input value={draft.live2dModelId} onChange={event => setDraft({ ...draft, live2dModelId: event.target.value })} />
          </label>
          <label className="field">
            <span>她所在时区</span>
            <input value={draft.timezone} onChange={event => setDraft({ ...draft, timezone: event.target.value })} />
          </label>
        </div>
        <div className="settings-actions">
          <button type="button" className="primary-button" onClick={() => void save()}>
            <Plus size={14} /> {draft.id ? '保存修改' : '创建角色'}
          </button>
          <label className="backup-file">
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file)
                  void importFile(file)
              }}
            />
            <Upload size={13} /> 导入角色卡
          </label>
          {draft.id && (
            <button type="button" className="outline-button" onClick={() => setDraft(emptyDraft)}>
              取消编辑
            </button>
          )}
        </div>
      </div>

      <div className="settings-note">
        <p>切换只影响这台浏览器，不用重启服务端。还没配立绘的角色在舞台上是名字首字占位。</p>
      </div>
    </section>
  )
}
