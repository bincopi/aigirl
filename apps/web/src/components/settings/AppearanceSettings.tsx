import { useState } from 'react'

import { Image as ImageIcon, Trash2 } from 'lucide-react'

import { BackgroundImageError, toStoredBackground } from '../../lib/chat-background'
import { useSettingsStore } from '../../store/useSettingsStore'

/**
 * 设置 → 外观: the room's wallpaper.
 *
 * The picked image is downscaled and stored as a data URL (see
 * `lib/chat-background.ts`); there is no upload anywhere, which is what makes
 * it work offline in the APK and keeps the photo on the device.
 *
 * The controls are ordered the way someone would use them: choose a picture,
 * see it immediately, then tune how much of the room's built-in lighting shows
 * through. Nothing needs saving — the stage reads the store.
 */
export function AppearanceSettings() {
  const chatBackground = useSettingsStore(state => state.chatBackground)
  const backgroundOpacity = useSettingsStore(state => state.backgroundOpacity)
  const setChatBackground = useSettingsStore(state => state.setChatBackground)
  const setBackgroundOpacity = useSettingsStore(state => state.setBackgroundOpacity)
  const showCharacter = useSettingsStore(state => state.showCharacter)
  const setShowCharacter = useSettingsStore(state => state.setShowCharacter)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const pick = async (file: File | undefined) => {
    if (!file)
      return
    setBusy(true)
    setError(null)
    try {
      setChatBackground(await toStoredBackground(file))
    }
    catch (reason) {
      setError(reason instanceof BackgroundImageError ? reason.message : '处理这张图片时出错了。')
    }
    finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h3>聊天背景</h3>
        <p>
          换掉舞台默认的夜色。图片只存在这台设备上，不会上传，离线也能用。
        </p>
      </div>

      <div className="backup-card background-card">
        <div className="background-preview" aria-hidden="true">
          {chatBackground
            ? <img src={chatBackground} alt="" />
            : <span><ImageIcon size={18} />还没选背景，现在是默认的夜色</span>}
        </div>

        {error && <div className="inline-banner is-error">{error}</div>}

        <div className="settings-actions">
          <label className="outline-button is-file">
            {busy ? '正在处理…' : chatBackground ? '换一张' : '选择图片'}
            <input
              type="file"
              accept="image/*"
              disabled={busy}
              onChange={(event) => {
                void pick(event.target.files?.[0])
                // Clear so picking the same file twice fires onChange again.
                event.target.value = ''
              }}
            />
          </label>
          {chatBackground && (
            <button
              type="button"
              className="outline-button is-danger"
              disabled={busy}
              onClick={() => {
                setChatBackground('')
                setError(null)
              }}
            >
              <Trash2 size={14} />
              恢复默认
            </button>
          )}
        </div>

        {chatBackground && (
          <label className="field">
            <span>背景强度 <b>{Math.round(backgroundOpacity * 100)}%</b></span>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={backgroundOpacity}
              onChange={event => setBackgroundOpacity(Number(event.target.value))}
            />
            <small>调低一些，她会更清楚；0% 相当于不显示背景图。</small>
          </label>
        )}
      </div>

      {chatBackground && (
        <>
          <div className="settings-section-head is-spaced">
            <h3>舞台</h3>
            <p>背景图铺满整个舞台，她站在上面。想把背景看清楚就把她收起来。</p>
          </div>
          <button
            type="button"
            className={`toggle-row ${showCharacter ? 'is-on' : ''}`}
            onClick={() => setShowCharacter(!showCharacter)}
            aria-pressed={showCharacter}
          >
            <span>
              <strong>显示角色</strong>
              <small>关掉后舞台只留背景，对话和语音不受影响；随时可以再打开。</small>
            </span>
            <i aria-hidden="true" />
          </button>
        </>
      )}

      <div className="settings-note">
        <p>图片会自动缩小到最长边 1440 像素再保存，电话拍的几 MB 原图也放得下。</p>
        <p>背景存在浏览器本地存储里，清理站点数据会一起清掉。</p>
      </div>
    </section>
  )
}
