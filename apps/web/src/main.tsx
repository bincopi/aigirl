import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App'
import { hasPhoneModel, readPhoneSettings } from './lib/phone-settings'
import { isPhoneBuild } from './lib/phone-build'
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
if (isPhoneBuild()) {
  const settings = readPhoneSettings()
  startPhoneTransport({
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
}

const root = document.getElementById('root')
if (!root)
  throw new Error('Missing #root element')

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
