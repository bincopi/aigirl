let activeToken = 0

export interface SpeakOptions {
  voiceURI?: string
  rate?: number
  pitch?: number
  onStart?: () => void
  onEnd?: () => void
  onError?: (message: string) => void
}

export function isSpeechSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
}

export function getSpeechVoices(): SpeechSynthesisVoice[] {
  if (!isSpeechSupported())
    return []
  return window.speechSynthesis.getVoices()
}

export function stopSpeaking() {
  activeToken += 1
  if (isSpeechSupported())
    window.speechSynthesis.cancel()
}

function splitForSpeech(text: string): string[] {
  const cleaned = text
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]/gu, '')
    .replace(/[*_`#>~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned)
    return []

  const sentences = cleaned
    .split(/(?<=[。！？!?…；;])\s*/u)
    .map(part => part.trim())
    .filter(Boolean)

  const chunks: string[] = []
  for (const sentence of sentences) {
    if (sentence.length <= 180) {
      chunks.push(sentence)
      continue
    }

    let rest = sentence
    while (rest.length > 180) {
      const cut = Math.max(
        rest.lastIndexOf('，', 180),
        rest.lastIndexOf(',', 180),
        rest.lastIndexOf('、', 180),
        rest.lastIndexOf(' ', 180),
      )
      const index = cut > 40 ? cut + 1 : 180
      chunks.push(rest.slice(0, index).trim())
      rest = rest.slice(index).trim()
    }
    if (rest)
      chunks.push(rest)
  }

  return chunks
}

function resolveVoice(voiceURI?: string) {
  const voices = getSpeechVoices()
  if (voiceURI) {
    const exact = voices.find(voice => voice.voiceURI === voiceURI)
    if (exact)
      return exact
  }

  return voices.find(voice => /^zh(-|_)/i.test(voice.lang))
    ?? voices.find(voice => /^ja(-|_)/i.test(voice.lang))
    ?? voices[0]
}

export async function speakText(text: string, options: SpeakOptions = {}): Promise<void> {
  stopSpeaking()
  const token = activeToken
  const chunks = splitForSpeech(text)

  if (!isSpeechSupported()) {
    options.onError?.('当前浏览器不支持语音朗读。')
    return
  }

  if (chunks.length === 0) {
    options.onEnd?.()
    return
  }

  const voice = resolveVoice(options.voiceURI)
  options.onStart?.()

  for (const chunk of chunks) {
    if (token !== activeToken)
      return

    await new Promise<void>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(chunk)
      if (voice)
        utterance.voice = voice
      utterance.lang = voice?.lang || 'zh-CN'
      utterance.rate = options.rate ?? 1
      utterance.pitch = options.pitch ?? 1
      utterance.onend = () => resolve()
      utterance.onerror = (event) => {
        if (event.error !== 'interrupted' && event.error !== 'canceled')
          options.onError?.('语音朗读失败，浏览器可能没有可用的中文音色。')
        resolve()
      }
      window.speechSynthesis.speak(utterance)
    })
  }

  if (token === activeToken)
    options.onEnd?.()
}
