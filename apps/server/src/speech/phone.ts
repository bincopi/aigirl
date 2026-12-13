import { HttpSpeechSynthesizer } from './http'

import type { AppConfig } from '../config'
import type { SpeechSynthesizer } from './types'

/**
 * Server-side speech for the phone, in preference order.
 *
 * Only providers that run inside a Web Worker belong here. Edge needs a
 * WebSocket client and Node streams; Azure needs Node only for its token
 * handling, but it is a desktop credential model, and one HTTP provider is
 * enough for a phone. If none is configured the list is empty, and the app
 * falls back to the browser's own voice.
 */
export function phoneSpeechProviders(
  config: Pick<AppConfig, 'ttsHttpUrl' | 'ttsHttpKey' | 'ttsHttpModel' | 'ttsHttpVoices'>,
): readonly SpeechSynthesizer[] {
  const http = new HttpSpeechSynthesizer({
    url: config.ttsHttpUrl,
    key: config.ttsHttpKey,
    model: config.ttsHttpModel,
    voices: config.ttsHttpVoices,
  })
  return http.available ? [http] : []
}
