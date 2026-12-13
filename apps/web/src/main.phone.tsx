/*
 * The phone shell's entry: same app, plus its own server.
 *
 * Chosen by `vite.phone.config.ts` alone: `index.html` is shared and names
 * `main.tsx` in both builds, and the phone config aliases that path here. The
 * Worker import lives here and nowhere else, so the laptop bundle never
 * contains the server, its SQLite dependency included.
 *
 * Everything here is a static import on purpose. `startPhoneTransport` replaces
 * `window.fetch` before the app's modules run, and it has to be in place before
 * the first request goes out; loading any of this through `await import()`
 * lets React mount and fire `/api/v1/health` while the chunk is still in
 * flight, which Capacitor then answers as a missing local file (404) and the
 * page shows "还没有填写服务器地址". The Worker bundle is no bigger a cost for
 * the laptop: this file is not part of the laptop build.
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App'
import { hasPhoneModel, readPhoneSettings } from './lib/phone-settings'
import { createServerWorker } from './lib/server-worker'
import { startPhoneTransport } from './lib/worker-fetch'
import './styles.css'

/*
 * The phone bundle carries its own server. Swap `fetch` before the app's
 * modules run, so every existing `fetch(resolveUrl(...))` reaches the Worker
 * without the request layer knowing.
 *
 * Without a key nothing can be answered except the health screen, but the
 * Worker is still started: it owns the database, and opening it early means the
 * settings screen can save a key and go straight to chatting.
 */
const settings = readPhoneSettings()
startPhoneTransport({
  createWorker: () => createServerWorker(),
  settings: {
    OPENAI_API_KEY: settings.OPENAI_API_KEY || undefined,
    OPENAI_BASE_URL: settings.OPENAI_BASE_URL,
    OPENAI_MODEL: settings.OPENAI_MODEL,
    CHARACTER_ID: settings.CHARACTER_ID,
    TTS_HTTP_URL: settings.TTS_HTTP_URL || undefined,
    TTS_HTTP_KEY: settings.TTS_HTTP_KEY || undefined,
    TTS_HTTP_MODEL: settings.TTS_HTTP_MODEL || undefined,
    TTS_HTTP_VOICES: settings.TTS_HTTP_VOICES || undefined,
  },
  onLog: (message) => {
    if (!hasPhoneModel(settings))
      console.info(`[aigirl] ${message} (未填写 API Key，暂时不能对话)`)
  },
})

const root = document.getElementById('root')
if (!root)
  throw new Error('Missing #root element')

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
