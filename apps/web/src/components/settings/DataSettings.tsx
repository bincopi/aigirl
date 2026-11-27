import { Eraser, RotateCcw, Trash2 } from 'lucide-react'

import { detectWebgl, hasCubismCore } from '../../lib/capabilities'
import { useAssetStore } from '../../store/useAssetStore'
import { useChatStore } from '../../store/useChatStore'
import { useHealthStore } from '../../store/useHealthStore'
import { useMemoryStore } from '../../store/useMemoryStore'
import { useSettingsStore } from '../../store/useSettingsStore'

export function DataSettings() {
  const clearChat = useChatStore(state => state.clear)
  const clearAssets = useAssetStore(state => state.clear)
  const clearMemory = useMemoryStore(state => state.clear)
  const resetSettings = useSettingsStore(state => state.reset)
  const health = useHealthStore(state => state.health)
  const live2dReady = hasCubismCore() && detectWebgl()

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h3>数据</h3>
        <p>聊天记录、立绘和设置保存在不同位置，可以分别清理。</p>
      </div>

      <div className="data-list">
        <button
          type="button"
          onClick={() => {
            if (window.confirm('要清空当前对话吗？'))
              void clearChat()
          }}
        >
          <Eraser size={17} />
          <span>
            <strong>清空对话</strong>
            <small>只删除聊天记录，不删除记忆。</small>
          </span>
        </button>
        <button
          type="button"
          onClick={() => {
            if (window.confirm('要清空所有已上传立绘吗？'))
              void clearAssets()
          }}
        >
          <Trash2 size={17} />
          <span>
            <strong>清空立绘</strong>
            <small>删除浏览器 IndexedDB 里的角色图片。</small>
          </span>
        </button>
        <button
          type="button"
          onClick={() => {
            if (window.confirm('要清空所有长期记忆吗？'))
              void clearMemory()
          }}
        >
          <Trash2 size={17} />
          <span>
            <strong>清空记忆</strong>
            <small>删除服务端保存的长期事实。</small>
          </span>
        </button>
        <button
          type="button"
          onClick={() => {
            if (window.confirm('要恢复语音、模型和称呼设置吗？'))
              resetSettings()
          }}
        >
          <RotateCcw size={17} />
          <span>
            <strong>恢复设置</strong>
            <small>不会影响对话、立绘或记忆。</small>
          </span>
        </button>
      </div>

      <div className="settings-section-head reserved-head">
        <h3>已预留的能力</h3>
        <p>这些接口已经定义，当前版本先不开放。</p>
      </div>

      <div className="capability-list">
        <div><span>实时语音对话</span><code>{health?.capabilities.realtimeVoice ? '可用' : 'App 阶段'}</code></div>
        <div><span>服务端 TTS</span><code>{health?.capabilities.serverTts ? '可用' : 'v0.2'}</code></div>
        <div><span>Live2D</span><code>{live2dReady ? '可用' : '当前浏览器不可用'}</code></div>
        <div><span>云同步</span><code>{health?.capabilities.cloudSync ? '可用' : '预留'}</code></div>
      </div>
    </section>
  )
}
