import { useState } from 'react'

import { normalizeServerBase } from '@aigirl/shared'

import { apiBase, setServerBase } from '../../lib/server-base'
import { isNativeShell } from '../../lib/native'
import { useChatStore } from '../../store/useChatStore'
import { useHealthStore } from '../../store/useHealthStore'

/**
 * Where the server is, when the page cannot assume it is the same origin.
 *
 * Rendered only inside the Android shell. Saving reconnects in place: the new
 * base is read by every later request, and the transcript is fetched again
 * from the server it now points at.
 */
export function ServerSettings() {
  const [value, setValue] = useState(() => apiBase())
  const [note, setNote] = useState<string | null>(null)
  const load = useHealthStore(state => state.load)
  const loading = useHealthStore(state => state.loading)
  const hydrate = useChatStore(state => state.hydrate)

  // A browser never reaches this component, and it must not render its hooks
  // conditionally above — so the guard sits after them.
  if (!isNativeShell())
    return null

  const apply = async () => {
    const normalized = normalizeServerBase(value)
    if (normalized === null) {
      setNote('只填到端口为止，例如 http://192.168.1.10:8787')
      return
    }
    setNote(null)
    setServerBase(value)
    setValue(apiBase())
    await load()
    await hydrate()
  }

  return (
    <>
      <div className="settings-section-head">
        <h3>服务器</h3>
        <p>App 里的页面在手机本地，服务端跑在电脑上，所以要告诉它去哪里找。</p>
      </div>

      <label className="field">
        <span>服务器地址</span>
        <input
          type="url"
          inputMode="url"
          value={value}
          onChange={event => setValue(event.target.value)}
          placeholder="http://192.168.1.10:8787"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
        />
        <small>只填到端口为止，不要带 /api 之类的路径。手机和电脑要在同一个 Wi-Fi。</small>
      </label>

      {note && <div className="inline-banner is-error">{note}</div>}

      <button type="button" className="outline-button" onClick={() => void apply()} disabled={loading}>
        {loading ? '正在连接' : '保存并重新连接'}
      </button>
    </>
  )
}
