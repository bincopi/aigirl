import { Heart } from 'lucide-react'

import type { RelationshipStage } from '@aigirl/shared'

import { useRelationshipStore } from '../../store/useRelationshipStore'

const stages: Array<{ id: RelationshipStage, label: string, description: string }> = [
  { id: 'distant', label: '疏离', description: '保持距离，语气克制，不主动撒娇。' },
  { id: 'familiar', label: '熟悉', description: '会调侃和关心，但仍保留分寸。' },
  { id: 'close', label: '亲近', description: '主动关心，偶尔玩笑，语气开始变软。' },
  { id: 'lover', label: '恋人', description: '更温柔，偶尔撒娇，允许少量可爱表达。' },
  { id: 'devoted', label: '深度亲密', description: '自然主动，可以更亲近，但不控制、不索取。' },
]

export function RelationshipSettings() {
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
        <h3>关系与好感度</h3>
        <p>好感度只随有意义的互动缓慢变化，不按聊天时长或刷屏上涨。</p>
      </div>

      {error && <div className="inline-banner is-error">{error}</div>}

      <div className="affinity-card">
        <div className="affinity-card-head">
          <span className="affinity-heart"><Heart size={17} /></span>
          <span className="affinity-stage">{relationship.stageLabel}</span>
          <span className="affinity-number">
            {relationship.affinity}
            <small>/100</small>
          </span>
        </div>
        <div className="affinity-bar" aria-hidden="true">
          <i style={{ width: `${relationship.affinity}%` }} />
        </div>
        <div className="affinity-meta">
          最近变化：
          {relationship.lastDelta > 0 ? `+${relationship.lastDelta}` : relationship.lastDelta}
          {relationship.lastReason ? ` · ${relationship.lastReason}` : ''}
        </div>
      </div>

      <div className="relationship-stage-list">
        {stages.map(stage => (
          <div key={stage.id} className={relationship.stage === stage.id ? 'is-current' : ''}>
            <strong>{stage.label}</strong>
            <span>{stage.description}</span>
          </div>
        ))}
      </div>

      <div className="settings-note">
        好感度高时会更温柔、更主动，偶尔使用语气词或一个轻量 emoji；但不会变得黏腻、控制或情绪勒索。
        {loading ? ' 正在刷新关系状态……' : ''}
      </div>
    </section>
  )
}
