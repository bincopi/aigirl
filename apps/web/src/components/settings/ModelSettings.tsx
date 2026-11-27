import { RefreshCw } from 'lucide-react'

import { useHealthStore } from '../../store/useHealthStore'
import { useSettingsStore } from '../../store/useSettingsStore'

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
  const configured = health?.capabilities.chat === true

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h3>模型</h3>
        <p>对话由服务端转发，API Key 不会进入浏览器。</p>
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
        <small>低一些更克制，高一些更即兴。麻衣通常适合 0.7–0.95。</small>
      </label>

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
