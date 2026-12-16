/**
 * Press-to-talk voice input via the Web Speech API.
 *
 * Recognition runs in the browser/OS (Chrome and Android WebView with Google
 * services); where it is unavailable the composer says so instead of failing
 * silently. The transcript lands in the draft so it stays editable, and the
 * send path is the normal one — memory extraction and relationship see the
 * same text as typed input.
 */

interface SpeechRecognitionAlternativeLike { transcript: string }
interface SpeechRecognitionResultLike {
  isFinal: boolean
  0: SpeechRecognitionAlternativeLike
}
interface SpeechRecognitionEventLike {
  resultIndex: number
  results: ArrayLike<SpeechRecognitionResultLike>
}
interface SpeechRecognitionLike {
  lang: string
  interimResults: boolean
  continuous: boolean
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

function recognitionConstructor(): (new () => SpeechRecognitionLike) | undefined {
  const scope = window as unknown as Record<string, unknown>
  const ctor = scope.SpeechRecognition ?? scope.webkitSpeechRecognition
  return typeof ctor === 'function'
    ? ctor as new () => SpeechRecognitionLike
    : undefined
}

export function voiceInputSupported(): boolean {
  return recognitionConstructor() !== undefined
}

export interface VoiceInputSession {
  stop: () => void
}

export function startVoiceInput(options: {
  onInterim: (text: string) => void
  onFinal: (text: string) => void
  onError: (message: string) => void
  onEnd: () => void
}): VoiceInputSession | undefined {
  const Ctor = recognitionConstructor()
  if (!Ctor)
    return undefined
  const recognition = new Ctor()
  recognition.lang = 'zh-CN'
  recognition.interimResults = true
  recognition.continuous = false
  let finalText = ''
  recognition.onresult = (event) => {
    let interim = ''
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index]
      if (!result)
        continue
      if (result.isFinal)
        finalText += result[0].transcript
      else
        interim += result[0].transcript
    }
    if (interim)
      options.onInterim(finalText + interim)
    if (finalText)
      options.onInterim(finalText)
  }
  recognition.onerror = (event) => {
    if (event.error === 'aborted' || event.error === 'no-speech')
      return
    options.onError(event.error === 'not-allowed'
      ? '麦克风权限被拒绝，请在浏览器设置里允许。'
      : `语音识别失败（${event.error}）。`)
  }
  recognition.onend = () => {
    if (finalText.trim())
      options.onFinal(finalText.trim())
    options.onEnd()
  }
  try {
    recognition.start()
  }
  catch {
    options.onError('语音识别启动失败。')
    return undefined
  }
  return { stop: () => recognition.stop() }
}
