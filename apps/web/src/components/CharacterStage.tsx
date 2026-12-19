import { useEffect, useState } from 'react'

import { Settings, UserRound } from 'lucide-react'

import { EMOTION_LABELS } from '@aigirl/shared'

import { useChatStore } from '../store/useChatStore'
import { useSettingsStore } from '../store/useSettingsStore'
import { findLive2DModel } from '../lib/live2d-models'
import { Live2DStage } from './Live2DStage'

interface CharacterStageProps {
  onOpenSettings: () => void
  /** Open settings straight on the character picker. */
  onSwitchCharacter: () => void
}

export function CharacterStage({ onOpenSettings, onSwitchCharacter }: CharacterStageProps) {
  const character = useChatStore(state => state.character)
  const emotion = useChatStore(state => state.emotion)
  const speaking = useChatStore(state => state.speaking)
  const globalLive2dModelId = useSettingsStore(state => state.live2dModel)
  const live2dModels = useSettingsStore(state => state.live2dModels)
  // Per-character binding wins over the global pick, so switching people
  // never leaves the wrong figure on stage.
  const live2dModel = findLive2DModel(
    live2dModels[character.id] ?? character.live2dModelId ?? globalLive2dModelId,
  )
  const hour = new Date().getHours()
  const timeTint = hour < 6 || hour >= 22
    ? 'rgba(20, 24, 60, 0.28)'
    : hour < 9
      ? 'rgba(255, 190, 120, 0.16)'
      : hour >= 17
        ? 'rgba(255, 140, 90, 0.18)'
        : 'transparent'
  const chatBackground = useSettingsStore(state => state.chatBackground)
  const backgroundOpacity = useSettingsStore(state => state.backgroundOpacity)
  const showCharacter = useSettingsStore(state => state.showCharacter)
  // A card owns its artwork. Rendering the bundled Haru under a name she was
  // not drawn for reads as the wrong person entirely, so a card without
  // transparent-tachie art gets a quiet initial-only stage instead.
  const hasArtwork = character.avatar.requiresTransparentImage
  const [live2dStatus, setLive2dStatus] = useState<'loading' | 'ready' | 'failed'>('loading')

  // Switching models reloads the renderer, so reset the readiness flag first;
  // otherwise a stale "ready" from the previous model keeps the loading hint
  // on screen forever.
  useEffect(() => {
    setLive2dStatus('loading')
  }, [live2dModel.url])

  return (
    <main className={`stage ${speaking ? 'is-speaking' : ''}`}>
      {chatBackground && (
        /* Her own layer below the glow and the grain: the two built-in light
         * effects stay on top so they read as the room's lighting rather than
         * as damage to the photo. Opacity is user-set because a bright photo
         * behind a bright tachie needs more veiling than a dark one. */
        <div
          className="stage-background"
          aria-hidden="true"
          style={{
            backgroundImage: `url(${chatBackground})`,
            opacity: backgroundOpacity,
          }}
        />
      )}
      <div
        className="stage-time-tint"
        aria-hidden="true"
        style={{ background: timeTint }}
      />
      <div className="stage-glow" aria-hidden="true" />
      <div className="stage-window" aria-hidden="true" />
      <div className="stage-grain" aria-hidden="true" />

      {/* Name and mood only: the kicker, tagline and relationship stage all
       * repeated themselves or said less than the face above them. The name is
       * also the fastest way to switch people: tapping it opens the picker. */}
      <header className="stage-identity">
        <h1>
          <button
            type="button"
            className="stage-switch"
            onClick={onSwitchCharacter}
            aria-label={`切换角色，当前是${character.name}`}
            title="切换角色"
          >
            {character.name}
            <UserRound size={13} aria-hidden="true" />
          </button>
        </h1>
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
        {showCharacter && !hasArtwork && (
          <div className="stage-placeholder is-portrait">
            <div className="placeholder-orbit orbit-one" aria-hidden="true" />
            <div className="placeholder-orbit orbit-two" aria-hidden="true" />
            <div className="placeholder-mark" aria-hidden="true">{character.name.slice(-1)}</div>
            <p>{character.tagline}</p>
          </div>
        )}

        {showCharacter && hasArtwork && live2dStatus !== 'failed' && (
          <Live2DStage
            modelUrl={live2dModel.url}
            framing={live2dModel.framing}
            emotion={emotion}
            speaking={speaking}
            onReady={() => setLive2dStatus('ready')}
            onError={() => setLive2dStatus('failed')}
          />
        )}

        {showCharacter && hasArtwork && live2dStatus === 'failed' && (
          <div className="stage-placeholder">
            <div className="placeholder-orbit orbit-one" aria-hidden="true" />
            <div className="placeholder-orbit orbit-two" aria-hidden="true" />
            <div className="placeholder-mark" aria-hidden="true">{character.name.slice(0, 1)}</div>
            <p>模型没能加载。</p>
            <span>在 设置 → 模型 里换一个，或者检查浏览器是否支持 WebGL。</span>
            <button type="button" className="outline-button" onClick={onOpenSettings}>
              打开设置
            </button>
          </div>
        )}

        {showCharacter && hasArtwork && live2dStatus === 'loading' && (
          <div className="stage-loading">
            <span className="stage-loading-dot" aria-hidden="true" />
            正在唤醒{character.name}…
          </div>
        )}
      </div>
    </main>
  )
}
