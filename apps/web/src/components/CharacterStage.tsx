import { useEffect, useState } from 'react'

import { ImagePlus, Settings } from 'lucide-react'

import { EMOTION_LABELS, MAI_CHARACTER } from '@aigirl/shared'

import { resolveAsset, useAssetStore } from '../store/useAssetStore'
import { useChatStore } from '../store/useChatStore'
import { useRelationshipStore } from '../store/useRelationshipStore'
import { useSettingsStore } from '../store/useSettingsStore'
import { LIVE2D_MODELS, detectAvailableModels, findLive2DModel } from '../lib/live2d-models'
import type { Live2DModelOption } from '../lib/live2d-models'
import { Live2DStage } from './Live2DStage'

interface CharacterStageProps {
  onOpenSettings: () => void
}

export function CharacterStage({ onOpenSettings }: CharacterStageProps) {
  const assets = useAssetStore(state => state.assets)
  const emotion = useChatStore(state => state.emotion)
  const speaking = useChatStore(state => state.speaking)
  const relationship = useRelationshipStore(state => state.snapshot)
  const live2dModelId = useSettingsStore(state => state.live2dModel)
  const setLive2dModel = useSettingsStore(state => state.setLive2dModel)
  const live2dModel = findLive2DModel(live2dModelId)
  const asset = resolveAsset(assets, emotion)
  const [live2dStatus, setLive2dStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [modelOptions, setModelOptions] = useState<readonly Live2DModelOption[]>(LIVE2D_MODELS)

  // Probe which model folders actually exist (the extra ones are git-ignored),
  // so the picker never lists an entry that would 404 on a fresh clone.
  useEffect(() => {
    let cancelled = false
    void detectAvailableModels().then((models) => {
      if (!cancelled)
        setModelOptions(models)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // Switching models reloads the renderer, so reset the readiness flag first;
  // otherwise a stale "ready" from the previous model keeps the image hidden.
  useEffect(() => {
    setLive2dStatus('loading')
  }, [live2dModel.url])

  return (
    <main className={`stage ${speaking ? 'is-speaking' : ''}`}>
      <div className="stage-glow" aria-hidden="true" />
      <div className="stage-window" aria-hidden="true" />
      <div className="stage-grain" aria-hidden="true" />

      <header className="stage-identity">
        <p className="stage-kicker">深夜 · 只属于你们</p>
        <h1>{MAI_CHARACTER.name}</h1>
        <p className="stage-tagline">{MAI_CHARACTER.tagline}</p>
        <div className="stage-chips">
          <div className={`emotion-chip emotion-${emotion}`}>
            <span className="emotion-dot" aria-hidden="true" />
            {EMOTION_LABELS[emotion]}
          </div>
          {relationship && (
            <div className="relationship-chip" title="关系会随有意义的互动缓慢变化">
              <span>关系 · {relationship.stageLabel}</span>
            </div>
          )}
        </div>
      </header>

      {/* The only always-visible control, in the corner the eye does not track
       * during a conversation. The chat dock below is deliberately chrome-free. */}
      <button
        type="button"
        className="stage-settings"
        onClick={onOpenSettings}
        aria-label="打开设置"
      >
        <Settings size={18} />
      </button>

      <div className="stage-character">
        {live2dStatus !== 'failed' && (
          <Live2DStage
            modelUrl={live2dModel.url}
            framing={live2dModel.framing}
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
        <div className="stage-footer-actions">
          <label className="model-picker">
            <span>模型</span>
            <select
              value={live2dModel.id}
              onChange={event => setLive2dModel(event.target.value)}
              aria-label="选择 Live2D 模型"
            >
              {modelOptions.map(model => (
                <option key={model.id} value={model.id}>{model.label}</option>
              ))}
            </select>
          </label>
          <button type="button" className="text-button" onClick={onOpenSettings}>
            更换立绘
          </button>
        </div>
      </footer>
    </main>
  )
}
