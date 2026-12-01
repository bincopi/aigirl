import { Heart } from 'lucide-react'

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
