import { useEffect, useState } from 'react'

import { Settings } from 'lucide-react'

import { EMOTION_LABELS, MAI_CHARACTER } from '@aigirl/shared'

import { useChatStore } from '../store/useChatStore'
import { useSettingsStore } from '../store/useSettingsStore'
import { findLive2DModel } from '../lib/live2d-models'
import { Live2DStage } from './Live2DStage'

interface CharacterStageProps {
  onOpenSettings: () => void
}

export function CharacterStage({ onOpenSettings }: CharacterStageProps) {
  const emotion = useChatStore(state => state.emotion)
  const speaking = useChatStore(state => state.speaking)
  const live2dModelId = useSettingsStore(state => state.live2dModel)
  const live2dModel = findLive2DModel(live2dModelId)
  const [live2dStatus, setLive2dStatus] = useState<'loading' | 'ready' | 'failed'>('loading')

  // Switching models reloads the renderer, so reset the readiness flag first;
  // otherwise a stale "ready" from the previous model keeps the loading hint
  // on screen forever.
  useEffect(() => {
    setLive2dStatus('loading')
  }, [live2dModel.url])

  return (
    <main className={`stage ${speaking ? 'is-speaking' : ''}`}>
      <div className="stage-glow" aria-hidden="true" />
      <div className="stage-window" aria-hidden="true" />
      <div className="stage-grain" aria-hidden="true" />

      {/* Name and mood only: the kicker, tagline and relationship stage all
       * repeated themselves or said less than the face above them. */}
      <header className="stage-identity">
        <h1>{MAI_CHARACTER.name}</h1>
        <div className={`emotion-chip emotion-${emotion}`}>
          <span className="emotion-dot" aria-hidden="true" />
          {EMOTION_LABELS[emotion]}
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

        {live2dStatus === 'failed' && (
          <div className="stage-placeholder">
            <div className="placeholder-orbit orbit-one" aria-hidden="true" />
            <div className="placeholder-orbit orbit-two" aria-hidden="true" />
            <div className="placeholder-mark" aria-hidden="true">M</div>
            <p>模型没能加载。</p>
            <span>在 设置 → 模型 里换一个，或者检查浏览器是否支持 WebGL。</span>
            <button type="button" className="outline-button" onClick={onOpenSettings}>
              打开设置
            </button>
          </div>
        )}

        {live2dStatus === 'loading' && (
          <div className="stage-loading">
            <span className="stage-loading-dot" aria-hidden="true" />
            正在唤醒麻衣…
          </div>
        )}
      </div>
    </main>
  )
}
