import { isSpeechSupported, speakText, stopSpeaking } from './tts'
import { speakWithServer, stopServerSpeech } from './server-speech'

export interface ReplySpeechOptions {
  /** Where the voice should come from. */
  engine: SpeechEngine
  /** Browser voice URI (only used by the browser engine). */
  voiceURI?: string
  /** Server voice id (only used by the server engine). */
  serverVoice?: string
  rate?: number
  pitch?: number
  onStart?: () => void
  onEnd?: () => void
  onError?: (message: string) => void
}

export type SpeechEngine = 'server' | 'browser'

/**
 * Speak one reply, preferring the server and falling back to the browser.
 *
 * The fallback is deliberately silent and automatic: a phone on a bad
 * connection, or a server started before the key was configured, must not turn
 * into "she suddenly cannot talk". The browser voice is worse, not absent.
 */
export async function speakReply(text: string, options: ReplySpeechOptions): Promise<void> {
  if (options.engine === 'server') {
    let fellBack = false
    await speakWithServer(text, {
      ...(options.serverVoice ? { voice: options.serverVoice } : {}),
      ...(options.rate !== undefined ? { rate: options.rate } : {}),
      ...(options.pitch !== undefined ? { pitch: options.pitch } : {}),
      ...(options.onStart ? { onStart: options.onStart } : {}),
      ...(options.onEnd ? { onEnd: options.onEnd } : {}),
      onError: message => options.onError?.(message),
      onUnavailable: () => {
        // The server has no speech configured. Nothing has been spoken yet,
        // so continuing with the browser voice loses nothing.
        fellBack = true
      },
    })
    if (fellBack)
      return speakBrowser(text, options)
    return
  }
  return speakBrowser(text, options)
}

function speakBrowser(text: string, options: ReplySpeechOptions) {
  if (!isSpeechSupported()) {
    options.onError?.('当前浏览器不支持语音朗读。')
    return Promise.resolve()
  }
  return speakText(text, {
    ...(options.voiceURI ? { voiceURI: options.voiceURI } : {}),
    ...(options.rate !== undefined ? { rate: options.rate } : {}),
    ...(options.pitch !== undefined ? { pitch: options.pitch } : {}),
    ...(options.onStart ? { onStart: options.onStart } : {}),
    ...(options.onEnd ? { onEnd: options.onEnd } : {}),
    ...(options.onError ? { onError: options.onError } : {}),
  })
}

export function stopReplySpeech() {
  stopServerSpeech()
  stopSpeaking()
}
