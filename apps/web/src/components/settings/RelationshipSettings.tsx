import { useEffect, useState } from 'react'

import { Heart } from 'lucide-react'

import type { LifeTodaySnapshot, MemoryEntry } from '@aigirl/shared'

import { fetchLifeToday, fetchMemoryPage } from '../../lib/api'

import { RELATIONSHIP_STAGE_LABELS } from '@aigirl/shared'

import type { RelationshipStage } from '@aigirl/shared'
import { useChatStore } from '../../store/useChatStore'
import { useHealthStore } from '../../store/useHealthStore'
import { useRelationshipStore } from '../../store/useRelationshipStore'

const stageOrder: RelationshipStage[] = ['distant', 'familiar', 'close', 'lover', 'devoted']

export function RelationshipSettings() {
  const character = useChatStore(state => state.character)
  const health = useHealthStore(state => state.health)
  const guide = health?.character.stageGuide
  const relationship = useRelationshipStore(state => state.snapshot)
  const loading = useRelationshipStore(state => state.loading)
  const [today, setToday] = useState<LifeTodaySnapshot | null>(null)
  const [experiences, setExperiences] = useState<MemoryEntry[]>([])

  useEffect(() => {
    let cancelled = false
    void fetchLifeToday().then((snapshot) => {
      if (!cancelled)
        setToday(snapshot)
    }).catch(() => undefined)
    void fetchMemoryPage({ limit: 200 }).then((page) => {
      if (!cancelled) {
        setExperiences(page.entries
          .filter(entry => entry.status === 'active'
            && (entry.type === 'event' || entry.type === 'relationship'))
          .sort((left, right) => (right.eventAt ?? right.createdAt) - (left.eventAt ?? left.createdAt))
          .slice(0, 10))
      }
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [character.id])
  const error = useRelationshipStore(state => state.error)

  if (!relationship) {
    return (
      <section className="settings-section">
        <div className="settings-section-head">
          <h3>关系</h3>
          <p>正在读取关系状态……</p>
        </div>
        {error && <div className="inline-banner is-error">{error}</div>}
      </section>
    )
  }

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h3>关系</h3>
        <p>关系只随有意义的互动缓慢变化，不按聊天时长或刷屏上涨。这里只显示大概到了哪一步，具体的亲近感从对话里感受就好。</p>
      </div>

      {error && <div className="inline-banner is-error">{error}</div>}

      <div className="affinity-card">
        <div className="affinity-card-head">
          <span className="affinity-heart"><Heart size={17} /></span>
          <span className="affinity-stage">{relationship.stageLabel}</span>
        </div>
      </div>

      <div className="relationship-stage-list">
        {stageOrder.map((stage) => {
          // A card may relabel a stage (calling "恋人" something else), and
          // may describe each step in her own terms. The browser gets these
          // display fields from `/health`, not from the full card.
          const label = character.relationship?.labels?.[stage] ?? RELATIONSHIP_STAGE_LABELS[stage]
          const description = guide?.[stage] ?? character.relationship?.guide?.[stage] ?? ''
          return (
            <div key={stage} className={relationship.stage === stage ? 'is-current' : ''}>
              <strong>{label}</strong>
              {description && <span>{description}</span>}
            </div>
          )
        })}
      </div>

      {today && (
        <div className="affinity-card">
          <div className="affinity-card-head">
            <span className="affinity-stage">她今天</span>
          </div>
          {today.current && <p>现在：{today.current.title}</p>}
          {today.recentEvents.length > 0
            ? today.recentEvents.map(event => (
                <p key={event.id}>{event.summary || event.title}</p>
              ))
            : <p>今天还没有什么特别想分享的。</p>}
          {(today.pastDays ?? []).map(day => (
            <p key={day.date}><small>{day.date}</small> {day.summary}</p>
          ))}
        </div>
      )}

      {experiences.length > 0 && (
        <div className="affinity-card">
          <div className="affinity-card-head">
            <span className="affinity-stage">共同经历</span>
          </div>
          {experiences.map(entry => (
            <p key={entry.id}>
              <small>{new Date(entry.eventAt ?? entry.createdAt).toLocaleDateString('zh-CN')}</small>
              {' '}{entry.description}
            </p>
          ))}
        </div>
      )}

      <div className="settings-note">
        {(character.relationship?.note
          ? character.relationship.note.split('\n')
          : ['好感度高时会更温柔、更主动，偶尔使用语气词或一个轻量 emoji；但不会变得黏腻、控制或情绪勒索。'])
          .map(line => line.replace(/^- /, ''))
          .map(line => <p key={line}>{line}</p>)}
        {loading ? <p>正在刷新关系状态……</p> : null}
      </div>
    </section>
  )
}
