import { useState } from 'react'
import { Play, Square } from 'lucide-react'

import { speakReply, stopReplySpeech } from '../../lib/speech'
import { unlockAudioPlayback } from '../../lib/server-speech'
import { isSpeechSupported } from '../../lib/tts'
import { useServerVoices } from '../../lib/useServerVoices'
import { useVoices } from '../../lib/useVoices'
import { useChatStore } from '../../store/useChatStore'
import { useHealthStore } from '../../store/useHealthStore'
import { useSettingsStore } from '../../store/useSettingsStore'

export function VoiceSettings() {
  const browserVoices = useVoices()
  const health = useHealthStore(state => state.health)
  const serverSpeech = health?.capabilities.serverTts ?? false
  const serverState = useServerVoices(serverSpeech)

  const autoSpeak = useSettingsStore(state => state.autoSpeak)
  const setAutoSpeak = useSettingsStore(state => state.setAutoSpeak)
  const voiceURI = useSettingsStore(state => state.voiceURI)
  const setVoiceURI = useSettingsStore(state => state.setVoiceURI)
  const rate = useSettingsStore(state => state.rate)
  const setRate = useSettingsStore(state => state.setRate)
  const pitch = useSettingsStore(state => state.pitch)
  const setPitch = useSettingsStore(state => state.setPitch)
  const speechEngine = useSettingsStore(state => state.speechEngine)
  const setSpeechEngine = useSettingsStore(state => state.setSpeechEngine)
  const character = useChatStore(state => state.character)
  const serverVoices = useSettingsStore(state => state.serverVoices)
  const serverVoice = serverVoices[character.id] ?? ''
  const setServerVoice = useSettingsStore(state => state.setServerVoice)
  const voiceAutoSend = useSettingsStore(state => state.voiceAutoSend)
  const setVoiceAutoSend = useSettingsStore(state => state.setVoiceAutoSend)
  const proactiveEnabled = useSettingsStore(state => state.proactiveEnabled)
  const proactiveDailyCap = useSettingsStore(state => state.proactiveDailyCap)
  const proactiveQuietStart = useSettingsStore(state => state.proactiveQuietStart)
  const proactiveQuietEnd = useSettingsStore(state => state.proactiveQuietEnd)
  const proactiveTypes = useSettingsStore(state => state.proactiveTypes)
  const setProactive = useSettingsStore(state => state.setProactive)

  const [testError, setTestError] = useState<string | null>(null)
  const supported = isSpeechSupported()

  // Server speech is the default, but a build served without speech (or a
  // server started before a key was set) has to be honest about it and use the
  // browser instead of offering a choice that silently does nothing.
  const usingServer = speechEngine === 'server' && serverSpeech
  const providerLabel = serverState.provider === 'azure'
    ? 'Azure'
    : serverState.provider === 'http'
      ? '自定义接口'
      : 'Edge'

  function testVoice() {
    setTestError(null)
    // Clicking "试听" is a user gesture, which is also what iOS needs before any
    // later autoplay will be allowed.
    unlockAudioPlayback()
    void speakReply('……这样，能听清吗？', {
      engine: speechEngine,
      voiceURI,
      serverVoice,
      rate,
      pitch,
      onError: setTestError,
    })
  }

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h3>语音</h3>
        <p>
          {serverSpeech
            ? `回复由服务端合成（${providerLabel}），手机上也是同一个声音。`
            : '服务端语音未配置，使用浏览器自带的中文语音。'}
        </p>
      </div>

      {!supported && !serverSpeech && (
        <div className="inline-banner is-warning">
          当前浏览器不支持 SpeechSynthesis，文字聊天仍然可以正常使用。
        </div>
      )}

      <button
        type="button"
        className={`toggle-row ${autoSpeak ? 'is-on' : ''}`}
        onClick={() => {
          if (autoSpeak)
            stopReplySpeech()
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

      {serverSpeech && (
        <label className="field">
          <span>音色来源</span>
          <select
            value={speechEngine}
            onChange={(event) => {
              stopReplySpeech()
              setSpeechEngine(event.target.value === 'browser' ? 'browser' : 'server')
            }}
          >
            <option value="server">服务端合成（推荐，各设备一致）</option>
            <option value="browser">浏览器语音（跟随系统）</option>
          </select>
          <small>服务端不可用时会自动退回浏览器语音。</small>
        </label>
      )}

      {usingServer && (
        <label className="field">
          <span>服务端音色</span>
          <select
            value={serverVoice || serverState.defaultVoice || ''}
            onChange={(event) => {
              stopReplySpeech()
              setServerVoice(character.id, event.target.value)
            }}
            disabled={serverState.loading}
          >
            {serverState.loading && <option value="">正在读取音色…</option>}
            {!serverState.loading && serverState.voices.length === 0 && (
              <option value="">没有可用音色</option>
            )}
            {serverState.voices.map(voice => (
              <option key={`${voice.provider}:${voice.id}`} value={voice.id}>
                {voice.label} · {voice.id}
              </option>
            ))}
          </select>
          <small>
            {serverState.unavailableReason
              ? serverState.unavailableReason
              : `共 ${serverState.voices.length} 个音色，来自 ${providerLabel}。`}
            {serverState.provider === 'edge' && serverState.voices.length > 0 && (
              <>想要晓颜、晓悠这类 Azure 音色，在服务器填 Azure 语音的 key 后重启。</>
            )}
          </small>
        </label>
      )}

      {!usingServer && supported && (
        <label className="field">
          <span>浏览器音色</span>
          <select value={voiceURI} onChange={event => setVoiceURI(event.target.value)}>
            <option value="">自动选择中文音色</option>
            {browserVoices.map(voice => (
              <option key={voice.voiceURI} value={voice.voiceURI}>
                {voice.name} · {voice.lang}
              </option>
            ))}
          </select>
          <small>列表来自当前浏览器和操作系统，不同设备会有差异。</small>
        </label>
      )}

      <label className="field">
        <span>语速 <b>{rate.toFixed(2)}</b></span>
        <input
          type="range"
          min="0.7"
          max="1.3"
          step="0.05"
          value={rate}
          onChange={event => setRate(Number(event.target.value))}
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
        />
      </label>

      {testError && <div className="inline-banner is-error">{testError}</div>}

      <div className="button-row">
        <button type="button" className="outline-button" onClick={testVoice}>
          <Play size={15} />
          试听
        </button>
        <button type="button" className="outline-button" onClick={stopReplySpeech}>
          <Square size={14} />
          停止
        </button>
      </div>

      <div className="settings-section-head is-spaced">
        <h3>语音输入与主动消息</h3>
        <p>语音转文字后默认留在输入框里可编辑；主动消息只在有事时来，不刷存在感。</p>
      </div>
      <button
        type="button"
        className={`toggle-row ${voiceAutoSend ? 'is-on' : ''}`}
        onClick={() => setVoiceAutoSend(!voiceAutoSend)}
        aria-pressed={voiceAutoSend}
      >
        <span>语音输入后自动发送</span>
        <i />
      </button>
      <button
        type="button"
        className={`toggle-row ${proactiveEnabled ? 'is-on' : ''}`}
        onClick={() => setProactive({ proactiveEnabled: !proactiveEnabled })}
        aria-pressed={proactiveEnabled}
      >
        <span>允许她主动联系（待跟进、重要日期、生活分享）</span>
        <i />
      </button>
      {proactiveEnabled && (
        <>
          {([
            ['followup', '待跟进提醒'],
            ['date', '重要日期'],
            ['life', '生活分享'],
          ] as const).map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              className={`toggle-row ${proactiveTypes[kind] ? 'is-on' : ''}`}
              onClick={() => setProactive({
                proactiveTypes: { ...proactiveTypes, [kind]: !proactiveTypes[kind] },
              })}
              aria-pressed={proactiveTypes[kind]}
            >
              <span>{label}</span>
              <i />
            </button>
          ))}
          <label className="settings-field">
            <span>每日上限</span>
            <input
              type="number"
              min={0}
              max={10}
              value={proactiveDailyCap}
              onChange={event => setProactive({
                proactiveDailyCap: Math.max(0, Math.min(10, Number(event.target.value) || 0)),
              })}
            />
          </label>
          <label className="settings-field">
            <span>免打扰开始（时）</span>
            <input
              type="number"
              min={0}
              max={23}
              value={proactiveQuietStart}
              onChange={event => setProactive({
                proactiveQuietStart: Math.max(0, Math.min(23, Number(event.target.value) || 0)),
              })}
            />
          </label>
          <label className="settings-field">
            <span>免打扰结束（时）</span>
            <input
              type="number"
              min={0}
              max={23}
              value={proactiveQuietEnd}
              onChange={event => setProactive({
                proactiveQuietEnd: Math.max(0, Math.min(23, Number(event.target.value) || 0)),
              })}
            />
          </label>
          <button
            type="button"
            className="outline-button"
            onClick={() => {
              if ('Notification' in window)
                void Notification.requestPermission()
            }}
          >
            允许系统通知（页面在后台时提醒）
          </button>
        </>
      )}

      <div className="settings-note">
        {serverSpeech
          ? (
              <>
                服务端用 <code>POST /api/v1/tts</code> 逐句合成，第一句大约一秒出声。Edge 免费；
                要用 Azure 音色（晓颜、晓悠等），在根目录 <code>.env</code> 填
                {' '}<code>AZURE_SPEECH_KEY</code> 和 <code>AZURE_SPEECH_REGION</code>。
              </>
            )
          : (
              <>
                设置 <code>AZURE_SPEECH_KEY</code> 后可以用 Azure 的音色；
                不填则使用免费的 Edge 音色（晓晓、晓伊）。
              </>
            )}
      </div>
    </section>
  )
}
