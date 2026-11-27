import { useState } from 'react'
import { Play, Square } from 'lucide-react'

import { isSpeechSupported, speakText, stopSpeaking } from '../../lib/tts'
import { useVoices } from '../../lib/useVoices'
import { useSettingsStore } from '../../store/useSettingsStore'

export function VoiceSettings() {
  const voices = useVoices()
  const autoSpeak = useSettingsStore(state => state.autoSpeak)
  const setAutoSpeak = useSettingsStore(state => state.setAutoSpeak)
  const voiceURI = useSettingsStore(state => state.voiceURI)
  const setVoiceURI = useSettingsStore(state => state.setVoiceURI)
  const rate = useSettingsStore(state => state.rate)
  const setRate = useSettingsStore(state => state.setRate)
  const pitch = useSettingsStore(state => state.pitch)
  const setPitch = useSettingsStore(state => state.setPitch)
  const [testError, setTestError] = useState<string | null>(null)
  const supported = isSpeechSupported()

  function testVoice() {
    setTestError(null)
    void speakText('……这样，能听清吗？', {
      voiceURI,
      rate,
      pitch,
      onError: setTestError,
    })
  }

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h3>语音</h3>
        <p>第一版使用浏览器自带语音，之后可以替换成服务端 TTS。</p>
      </div>

      {!supported && (
        <div className="inline-banner is-warning">
          当前浏览器不支持 SpeechSynthesis，文字聊天仍然可以正常使用。
        </div>
      )}

      <button
        type="button"
        className={`toggle-row ${autoSpeak ? 'is-on' : ''}`}
        onClick={() => {
          if (autoSpeak)
            stopSpeaking()
          setAutoSpeak(!autoSpeak)
        }}
        aria-pressed={autoSpeak}
      >
        <span>
          <strong>自动朗读回复</strong>
          <small>回复完成后按句子朗读，不会读出表情标记。</small>
        </span>
        <i aria-hidden="true" />
      </button>

      <label className="field">
        <span>音色</span>
        <select value={voiceURI} onChange={event => setVoiceURI(event.target.value)} disabled={!supported}>
          <option value="">自动选择中文音色</option>
          {voices.map(voice => (
            <option key={voice.voiceURI} value={voice.voiceURI}>
              {voice.name} · {voice.lang}
            </option>
          ))}
        </select>
        <small>列表来自当前浏览器和操作系统，不同设备会有差异。</small>
      </label>

      <label className="field">
        <span>语速 <b>{rate.toFixed(2)}</b></span>
        <input
          type="range"
          min="0.7"
          max="1.3"
          step="0.05"
          value={rate}
          onChange={event => setRate(Number(event.target.value))}
          disabled={!supported}
        />
      </label>

      <label className="field">
        <span>音调 <b>{pitch.toFixed(2)}</b></span>
        <input
          type="range"
          min="0.8"
          max="1.2"
          step="0.02"
          value={pitch}
          onChange={event => setPitch(Number(event.target.value))}
          disabled={!supported}
        />
      </label>

      {testError && <div className="inline-banner is-error">{testError}</div>}

      <div className="button-row">
        <button type="button" className="outline-button" onClick={testVoice} disabled={!supported}>
          <Play size={15} />
          试听
        </button>
        <button type="button" className="outline-button" onClick={stopSpeaking} disabled={!supported}>
          <Square size={14} />
          停止
        </button>
      </div>

      <div className="settings-note">
        服务端 TTS 接口已经预留在 `POST /api/v1/tts`。接入更自然的声音时，聊天和表情流程不需要改。
      </div>
    </section>
  )
}
