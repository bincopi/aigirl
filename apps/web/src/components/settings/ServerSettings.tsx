import { useState } from 'react'

import { normalizeServerBase } from '@aigirl/shared'

import { readAccessToken, writeAccessToken } from '../../lib/access-token'
import { apiBase, setServerBase } from '../../lib/server-base'
import { isNativeShell } from '../../lib/native'
import { useChatStore } from '../../store/useChatStore'
import { useHealthStore } from '../../store/useHealthStore'

/**
 * Where the server is, and the passphrase it requires.
 *
 * The address field only matters inside the Android shell, where the page
 * cannot assume the API is same-origin. The access token matters in a browser
 * too: a desktop server bound beyond loopback refuses API requests without it.
 * Saving reconnects in place so a corrected value takes effect immediately.
 */
export function ServerSettings() {
  const nativeShell = isNativeShell()
  const [value, setValue] = useState(() => apiBase())
  const [token, setToken] = useState(() => readAccessToken())
  const [note, setNote] = useState<string | null>(null)
  const load = useHealthStore(state => state.load)
  const loading = useHealthStore(state => state.loading)
  const hydrate = useChatStore(state => state.hydrate)

  const apply = async () => {
    if (nativeShell) {
      const normalized = normalizeServerBase(value)
      if (normalized === null) {
        setNote('只填到端口为止，例如 http://192.168.1.10:8787')
        return
      }
      setServerBase(value)
      setValue(apiBase())
    }
    setNote(null)
    writeAccessToken(token)
    await load()
    await hydrate()
  }

  return (
    <>
      <div className="settings-section-head">
        <h3>服务器</h3>
        <p>
          {nativeShell
            ? 'App 里的页面在手机本地，服务端跑在电脑上，所以要告诉它去哪里找。'
            : '服务端只在本机运行时不用填口令；通过局域网访问时，填写服务端设置的 ACCESS_TOKEN。'}
        </p>
      </div>

      {nativeShell && (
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
      )}

      <label className="field">
        <span>访问口令</span>
        <input
          type="password"
          value={token}
          onChange={event => setToken(event.target.value)}
          placeholder="服务端 ACCESS_TOKEN"
          autoComplete="current-password"
          autoCapitalize="off"
          spellCheck={false}
        />
        <small>只保存在这台设备上，并通过请求头发送。服务端没设置口令时留空。</small>
      </label>

      {note && <div className="inline-banner is-error">{note}</div>}

      <button type="button" className="outline-button" onClick={() => void apply()} disabled={loading}>
        {loading ? '正在连接' : '保存并重新连接'}
      </button>
    </>
  )
}
