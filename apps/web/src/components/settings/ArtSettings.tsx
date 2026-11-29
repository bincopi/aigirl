import { useEffect, useState } from 'react'

import { ImagePlus, Trash2, Upload } from 'lucide-react'

import { EMOTION_LABELS, EMOTIONS } from '@aigirl/shared'

import { useAssetStore } from '../../store/useAssetStore'
import { useSettingsStore } from '../../store/useSettingsStore'
import {
  LIVE2D_MODELS,
  detectAvailableModels,
  findLive2DModel,
} from '../../lib/live2d-models'
import type { Live2DModelOption } from '../../lib/live2d-models'

export function ArtSettings() {
  const assets = useAssetStore(state => state.assets)
  const loading = useAssetStore(state => state.loading)
  const error = useAssetStore(state => state.error)
  const upload = useAssetStore(state => state.upload)
  const remove = useAssetStore(state => state.remove)
  const clear = useAssetStore(state => state.clear)
  const hasAny = Object.keys(assets).length > 0

  const live2dModelId = useSettingsStore(state => state.live2dModel)
  const setLive2dModel = useSettingsStore(state => state.setLive2dModel)
  const live2dModel = findLive2DModel(live2dModelId)
  const [modelOptions, setModelOptions] = useState<readonly Live2DModelOption[]>(LIVE2D_MODELS)

  // Only list model folders that are actually on disk; the extra ones are
  // git-ignored, so a fresh clone should not offer entries that would 404.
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

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h3>Live2D 模型</h3>
        <p>切换后舞台会重新加载模型。手机上这里是切换入口，舞台角落的选择器空间有限。</p>
      </div>

      <div className="model-cards">
        {modelOptions.map(model => (
          <button
            key={model.id}
            type="button"
            className={`model-card ${model.id === live2dModel.id ? 'is-active' : ''}`}
            onClick={() => setLive2dModel(model.id)}
            aria-pressed={model.id === live2dModel.id}
          >
            <span className="model-card-name">{model.label}</span>
            <span className="model-card-id">{model.id}</span>
          </button>
        ))}
      </div>

      <div className="settings-section-head is-spaced">
        <h3>立绘</h3>
        <p>九张同尺寸图片按情绪命名。至少放一张 `neutral`，其他缺失时会自动回落到它。</p>
      </div>

      {error && <div className="inline-banner is-error">{error}</div>}

      <div className="asset-grid">
        {EMOTIONS.map(emotion => {
          const asset = assets[emotion]
          return (
            <div key={emotion} className={`asset-slot ${asset ? 'has-image' : ''}`}>
              <div className="asset-preview">
                {asset
                  ? <img src={asset.url} alt={`${EMOTION_LABELS[emotion]}立绘`} />
                  : <ImagePlus size={22} />}
              </div>
              <div className="asset-title">
                <strong>{EMOTION_LABELS[emotion]}</strong>
                <code>{emotion}</code>
              </div>
              <div className="asset-file" title={asset?.fileName}>
                {asset?.fileName || '未上传'}
              </div>
              <div className="asset-actions">
                <label className="mini-upload">
                  <Upload size={13} />
                  选择
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      if (file)
                        void upload(emotion, file)
                      event.target.value = ''
                    }}
                  />
                </label>
                {asset && (
                  <button
                    type="button"
                    className="mini-danger"
                    onClick={() => void remove(emotion)}
                    aria-label={`移除${EMOTION_LABELS[emotion]}立绘`}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>

      <div className="settings-note">
        建议使用透明 PNG，九张图片保持同一像素尺寸和构图。官方立绘仅作为你本地的个人非商用素材使用。
      </div>

      <button
        type="button"
        className="outline-button is-danger"
        onClick={() => {
          if (hasAny && window.confirm('要清空所有已上传的立绘吗？'))
            void clear()
        }}
        disabled={!hasAny || loading}
      >
        <Trash2 size={15} />
        清空全部立绘
      </button>
    </section>
  )
}
