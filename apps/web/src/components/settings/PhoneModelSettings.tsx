import { useState } from 'react'

import { hasPhoneModel, readPhoneSettings, writePhoneSettings } from '../../lib/phone-settings'
import { probeModel } from '../../lib/model-probe'
import { useHealthStore } from '../../store/useHealthStore'

import type { PhoneSettings } from '../../lib/phone-settings'
import type { ModelProbeResult } from '../../lib/model-probe'

/**
 * Model settings for the phone build, where the server is inside the app.
 *
 * Saving requires a reload: the Worker was started with the old settings when
 * the page loaded, and restarting it in place would have to rebuild every
 * store. A reload is instant here (the page is local), and the data lives in
 * OPFS, so nothing is lost — so the button says so plainly instead of pretending
 * the change took effect.
 */
export function PhoneModelSettings() {
  const load = useHealthStore(state => state.load)
  const loading = useHealthStore(state => state.loading)
  const [settings, setSettings] = useState<PhoneSettings>(() => readPhoneSettings())
  const [saved, setSaved] = useState(false)
  const [probe, setProbe] = useState<ModelProbeResult | null>(null)
  const [probing, setProbing] = useState(false)

  const update = (patch: Partial<PhoneSettings>) => {
    setSettings(prev => ({ ...prev, ...patch }))
    setSaved(false)
    // A result belongs to the values it was produced from; editing any field
    // makes it stale, and a green banner next to a changed address is worse
    // than no banner at all.
    setProbe(null)
  }

  const save = () => {
    writePhoneSettings(settings)
    setSaved(true)
    void load()
  }

  const test = async () => {
    setProbing(true)
    setProbe(null)
    try {
      setProbe(await probeModel({
        apiKey: settings.OPENAI_API_KEY,
        baseUrl: settings.OPENAI_BASE_URL,
        model: settings.OPENAI_MODEL,
      }))
    }
    finally {
      setProbing(false)
    }
  }

  const canChat = hasPhoneModel(settings)

  return (
    <>
      <div className="settings-section-head">
        <h3>模型</h3>
        <p>对话、记忆和生活模拟都在手机里运行。API Key 只保存在本机的应用数据中，请不要在这个手机上登录别人的账号。</p>
      </div>

      <label className="field">
        <span>API Key</span>
        <input
          type="password"
          value={settings.OPENAI_API_KEY}
          onChange={event => update({ OPENAI_API_KEY: event.target.value })}
          placeholder="sk-..."
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
        />
        <small>以明文保存在本机，不会上传到任何地方，只用于直连下面填写的接口。</small>
      </label>

      <label className="field">
        <span>接口地址</span>
        <input
          type="url"
          inputMode="url"
          value={settings.OPENAI_BASE_URL}
          onChange={event => update({ OPENAI_BASE_URL: event.target.value })}
          placeholder="https://api.openai.com/v1"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
        />
        <small>兼容 OpenAI 协议的地址，例如 <code>https://api.deepseek.com/v1</code>。该服务必须允许来自 <code>https://localhost</code> 的请求。</small>
      </label>

      <label className="field">
        <span>模型</span>
        <input
          type="text"
          value={settings.OPENAI_MODEL}
          onChange={event => update({ OPENAI_MODEL: event.target.value })}
          placeholder="gpt-4o-mini"
          autoComplete="off"
        />
      </label>

      {probe && (
        <div className={`inline-banner ${probe.ok ? '' : 'is-error'}`}>
          <span>{probe.message}</span>
          {probe.status !== undefined && <code>HTTP {probe.status}</code>}
        </div>
      )}

      {!canChat && <div className="inline-banner is-error">还没有填写 API Key，暂时不能对话。</div>}
      {saved && <div className="inline-banner">已保存。如果刚刚改的是 API Key 或接口地址，请重新打开应用让改动生效。</div>}

      <div className="settings-actions">
        <button type="button" className="outline-button" onClick={() => void test()} disabled={probing}>
          {probing ? '正在测试' : '测试连接'}
        </button>
        <button type="button" className="outline-button" onClick={save} disabled={loading}>
          {loading ? '正在保存' : '保存'}
        </button>
      </div>
      <small className="settings-hint">测试用的是上面填写的值，不需要先保存；只发一句“ping”，不会带上任何聊天内容。</small>

      <div className="settings-section-head is-spaced">
        <h3>语音（可选）</h3>
        <p>
          填了就在这里用第三方语音合成；不填则用手机自带的中文语音。
          接口需要兼容 OpenAI 的 <code>/audio/speech</code>：收到
          <code>{'{ model, input, voice }'}</code> 返回音频。
        </p>
      </div>

      <label className="field">
        <span>语音接口地址</span>
        <input
          type="url"
          inputMode="url"
          value={settings.TTS_HTTP_URL}
          onChange={event => update({ TTS_HTTP_URL: event.target.value })}
          placeholder="https://api.openai.com/v1/audio/speech"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
        />
      </label>

      <label className="field">
        <span>语音接口 Key</span>
        <input
          type="password"
          value={settings.TTS_HTTP_KEY}
          onChange={event => update({ TTS_HTTP_KEY: event.target.value })}
          placeholder="留空表示接口不需要 Key"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
        />
      </label>

      <label className="field">
        <span>语音模型</span>
        <input
          type="text"
          value={settings.TTS_HTTP_MODEL}
          onChange={event => update({ TTS_HTTP_MODEL: event.target.value })}
          placeholder="tts-1"
          autoComplete="off"
        />
      </label>

      <label className="field">
        <span>音色</span>
        <input
          type="text"
          value={settings.TTS_HTTP_VOICES}
          onChange={event => update({ TTS_HTTP_VOICES: event.target.value })}
          placeholder="alloy,nova"
          autoComplete="off"
        />
        <small>用英文逗号分隔多个音色，第一个是默认音色。</small>
      </label>

      <button type="button" className="outline-button" onClick={save} disabled={loading}>
        {loading ? '正在保存' : '保存语音设置'}
      </button>

      <div className="settings-note">
        改完 API Key、接口地址或语音设置后重新打开应用；只改模型名称的话保存即可。
      </div>
    </>
  )
}
