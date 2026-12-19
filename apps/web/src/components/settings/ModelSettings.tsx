import { useEffect, useState } from 'react'

import { RefreshCw } from 'lucide-react'

import { useChatStore } from '../../store/useChatStore'
import { useHealthStore } from '../../store/useHealthStore'
import { ServerSettings } from './ServerSettings'
import { PhoneModelSettings } from './PhoneModelSettings'
import { isPhoneBuild } from '../../lib/phone-build'
import { useSettingsStore } from '../../store/useSettingsStore'
import { LIVE2D_MODELS, detectAvailableModels, findLive2DModel } from '../../lib/live2d-models'
import { apiHeaders } from '../../lib/api-headers'
import { resolveUrl } from '../../lib/server-base'
import type { Live2DModelOption } from '../../lib/live2d-models'

export function ModelSettings() {
  const health = useHealthStore(state => state.health)
  const loading = useHealthStore(state => state.loading)
  const error = useHealthStore(state => state.error)
  const load = useHealthStore(state => state.load)
  const modelOverride = useSettingsStore(state => state.modelOverride)
  const setModelOverride = useSettingsStore(state => state.setModelOverride)
  const temperature = useSettingsStore(state => state.temperature)
  const setTemperature = useSettingsStore(state => state.setTemperature)
  const userName = useSettingsStore(state => state.userName)
  const setUserName = useSettingsStore(state => state.setUserName)
  const globalLive2dModelId = useSettingsStore(state => state.live2dModel)
  const live2dModels = useSettingsStore(state => state.live2dModels)
  const setLive2dModelFor = useSettingsStore(state => state.setLive2dModelFor)
  const character = useChatStore(state => state.character)
  const live2dModel = findLive2DModel(
    live2dModels[character.id] ?? character.live2dModelId ?? globalLive2dModelId,
  )
  const [modelOptions, setModelOptions] = useState<readonly Live2DModelOption[]>(LIVE2D_MODELS)
  const [profiles, setProfiles] = useState<Array<{ id: string, label: string, baseUrl: string, model: string }>>([])
  const [testNote, setTestNote] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)

  useEffect(() => {
    void fetch(resolveUrl('/api/v1/model/profiles'), { headers: apiHeaders() })
      .then(async response => response.ok ? await response.json() as { profiles: typeof profiles } : null)
      .then(body => body && setProfiles(body.profiles))
      .catch(() => undefined)
  }, [])

  const testConnection = async () => {
    setTesting(true)
    setTestNote(null)
    try {
      const response = await fetch(resolveUrl('/api/v1/model/test'), {
        method: 'POST',
        headers: apiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ model: modelOverride.trim() || undefined }),
      })
      const body = await response.json() as {
        ok: boolean
        latencyMs: number
        message: string
        capabilities: { vision: boolean, tools: boolean, streaming: boolean, contextTokens: number }
      }
      const caps = body.capabilities
      setTestNote(
        `${body.message} 延迟 ${body.latencyMs}ms`
        + ` · 视觉 ${caps.vision ? '支持' : '不支持'}`
        + ` · 工具 ${caps.tools ? '支持' : '不支持'}`
        + ` · 流式支持 · 上下文约 ${Math.round(caps.contextTokens / 1000)}k`,
      )
    }
    catch (error) {
      setTestNote(error instanceof Error ? error.message : '测试失败。')
    }
    finally {
      setTesting(false)
    }
  }
  const configured = health?.capabilities.chat === true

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
      {isPhoneBuild() ? <PhoneModelSettings /> : <ServerSettings />}

      <div className="settings-section-head">
        <h3>模型</h3>
        <p>{isPhoneBuild() ? '来自上面填写的接口。' : '对话由服务端转发，API Key 不会进入浏览器。'}</p>
      </div>

      <div className={`status-card ${configured ? 'is-ready' : 'is-off'}`}>
        <div className="status-card-line">
          <span className="status-dot" />
          <strong>{configured ? '模型已连接' : '模型未配置'}</strong>
        </div>
        <code>{health?.model.baseUrl || '服务端未连接'}</code>
        <span>{health?.model.model || '等待服务端信息'}</span>
      </div>

      {error && <div className="inline-banner is-error">{error}</div>}

      <label className="field">
        <span>模型名称覆盖</span>
        <input
          type="text"
          value={modelOverride}
          onChange={event => setModelOverride(event.target.value)}
          placeholder={health?.model.model || '留空则使用服务端 OPENAI_MODEL'}
          autoComplete="off"
        />
        <small>留空时使用 <code>.env</code> 里的 <code>OPENAI_MODEL</code>。</small>
      </label>

      {profiles.length > 0 && (
        <div className="model-cards">
          {profiles.map(profile => (
            <button
              key={profile.id}
              type="button"
              className="model-card"
              onClick={() => {
                setModelOverride(profile.model)
                setTestNote(`${profile.label}：把 OPENAI_BASE_URL 设为 ${profile.baseUrl}，模型已填入覆盖框。`)
              }}
            >
              <span className="model-card-name">{profile.label}</span>
              <span className="model-card-id">{profile.model}</span>
            </button>
          ))}
        </div>
      )}

      <div className="settings-actions">
        <button type="button" className="outline-button" onClick={() => void testConnection()} disabled={testing}>
          {testing ? '测试中…' : '测试连接与能力'}
        </button>
      </div>
      {testNote && <div className="inline-banner">{testNote}</div>}

      <label className="field">
        <span>她怎么称呼你</span>
        <input
          type="text"
          value={userName}
          onChange={event => setUserName(event.target.value)}
          placeholder="你"
          maxLength={40}
        />
      </label>

      <label className="field">
        <span>表达温度 <b>{temperature.toFixed(2)}</b></span>
        <input
          type="range"
          min="0"
          max="1.5"
          step="0.05"
          value={temperature}
          onChange={event => setTemperature(Number(event.target.value))}
        />
        <small>低一些更克制，高一些更即兴。通常 0.7–0.95 比较自然。</small>
      </label>

      <div className="settings-section-head is-spaced">
        <h3>Live2D 模型</h3>
        <p>切换后舞台会重新加载模型。这是唯一的切换入口。</p>
      </div>

      <div className="model-cards">
        {modelOptions.map(model => (
          <button
            key={model.id}
            type="button"
            className={`model-card ${model.id === live2dModel.id ? 'is-active' : ''}`}
            onClick={() => setLive2dModelFor(character.id, model.id)}
            aria-pressed={model.id === live2dModel.id}
          >
            <span className="model-card-name">{model.label}</span>
            <span className="model-card-id">{model.id}</span>
          </button>
        ))}
      </div>

      <button type="button" className="outline-button" onClick={() => void load()} disabled={loading}>
        <RefreshCw size={15} className={loading ? 'spin' : ''} />
        {loading ? '正在检测' : '重新检测服务端'}
      </button>

      <div className="settings-note">
        在项目根目录复制 <code>.env.example</code> 为 <code>.env</code>，填入
        <code>OPENAI_API_KEY</code>、<code>OPENAI_BASE_URL</code> 和 <code>OPENAI_MODEL</code>，
        然后重启服务端。
      </div>
    </section>
  )
}
