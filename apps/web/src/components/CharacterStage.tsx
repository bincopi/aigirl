import { useState } from 'react'

import { ImagePlus } from 'lucide-react'

import { EMOTION_LABELS, MAI_CHARACTER } from '@aigirl/shared'

import { resolveAsset, useAssetStore } from '../store/useAssetStore'
import { useChatStore } from '../store/useChatStore'
import { useRelationshipStore } from '../store/useRelationshipStore'
import { Live2DStage } from './Live2DStage'

interface CharacterStageProps {
  onOpenSettings: () => void
}

export function CharacterStage({ onOpenSettings }: CharacterStageProps) {
  const assets = useAssetStore(state => state.assets)
  const emotion = useChatStore(state => state.emotion)
  const speaking = useChatStore(state => state.speaking)
  const relationship = useRelationshipStore(state => state.snapshot)
  const asset = resolveAsset(assets, emotion)
  const [live2dStatus, setLive2dStatus] = useState<'loading' | 'ready' | 'failed'>('loading')

  return (
    <main className={`stage ${speaking ? 'is-speaking' : ''}`}>
      <div className="stage-glow" aria-hidden="true" />
      <div className="stage-window" aria-hidden="true" />
      <div className="stage-grain" aria-hidden="true" />

      <header className="stage-identity">
        <p className="stage-kicker">深夜 · 只属于你们</p>
        <h1>{MAI_CHARACTER.name}</h1>
        <p className="stage-tagline">{MAI_CHARACTER.tagline}</p>
        <div className={`emotion-chip emotion-${emotion}`}>
          <span className="emotion-dot" aria-hidden="true" />
          {EMOTION_LABELS[emotion]}
        </div>
        {relationship && (
          <div className="relationship-chip" title="好感度会随有意义的互动缓慢变化">
            <span>关系 · {relationship.stageLabel}</span>
            <span className="relationship-meter" aria-hidden="true">
              <i style={{ width: `${relationship.affinity}%` }} />
            </span>
            <span className="relationship-value">{relationship.affinity}</span>
          </div>
        )}
      </header>

      <div className="stage-character">
        {live2dStatus !== 'failed' && (
          <Live2DStage
            emotion={emotion}
            speaking={speaking}
            onReady={() => setLive2dStatus('ready')}
            onError={() => setLive2dStatus('failed')}
          />
        )}

        {live2dStatus !== 'ready' && (
          asset
            ? (
                <img
                  key={asset.url}
                  className="character-image"
                  src={asset.url}
                  alt={`${MAI_CHARACTER.name}的${EMOTION_LABELS[emotion]}立绘`}
                />
              )
            : live2dStatus === 'failed'
              ? (
                  <div className="stage-placeholder">
                    <div className="placeholder-orbit orbit-one" aria-hidden="true" />
                    <div className="placeholder-orbit orbit-two" aria-hidden="true" />
                    <div className="placeholder-mark" aria-hidden="true">M</div>
                    <p>这里还空着。</p>
                    <span>把她的立绘放进来，舞台才会真正亮起来。</span>
                    <button type="button" className="outline-button" onClick={onOpenSettings}>
                      <ImagePlus size={16} />
                      上传麻衣立绘
                    </button>
                  </div>
                )
              : (
                  <div className="stage-loading">
                    <span className="stage-loading-dot" aria-hidden="true" />
                    正在唤醒麻衣…
                  </div>
                )
        )}
      </div>

      <footer className="stage-footer">
        <div className={`presence ${speaking ? 'is-speaking' : ''}`}>
          <span className="presence-wave" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
          {speaking ? '正在说话' : '在听你说话'}
        </div>
        <button type="button" className="text-button" onClick={onOpenSettings}>
          更换立绘
        </button>
      </footer>
    </main>
  )
}
