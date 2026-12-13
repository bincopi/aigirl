import { SpeechInputError } from './types'

import type { SpeechSynthesizer, SpeechVoice, SynthesizeRequest } from './types'

/**
 * Speech through any HTTP endpoint that follows OpenAI's `/audio/speech`.
 *
 * This is the provider a phone build uses: it is plain `fetch`, so it works
 * inside a Web Worker with no Node dependencies, and it covers the common case
 * (OpenAI itself, and the many compatible gateways) plus any service that
 * accepts the same request body.
 *
 * Configuration comes from the same settings object as the model:
 * `TTS_HTTP_URL`, `TTS_HTTP_KEY` (optional — some self-hosted servers need no
 * key), `TTS_HTTP_MODEL`, and `TTS_HTTP_VOICES` (comma-separated voice ids).
 *
 * Request: `POST {url}` with JSON `{ model, input, voice, response_format }`.
 * Response: any audio bytes. MP3 is assumed because the client plays a Blob,
 * and everything ships MP3 today.
 */
export class HttpSpeechSynthesizer implements SpeechSynthesizer {
  readonly id = 'http' as const
  readonly unavailableReason: string | undefined
  readonly available: boolean

  private readonly url: string | undefined
  private readonly key: string | undefined
  private readonly model: string
  private readonly voiceIds: readonly string[]

  constructor(options: {
    url: string | undefined
    key: string | undefined
    model: string | undefined
    voices: string | undefined
  }) {
    this.url = options.url?.trim() || undefined
    this.key = options.key?.trim() || undefined
    this.model = options.model?.trim() || 'tts-1'
    this.voiceIds = (options.voices ?? '')
      .split(',')
      .map(voice => voice.trim())
      .filter(Boolean)

    if (!this.url) {
      this.available = false
      this.unavailableReason = '没有配置语音接口地址（TTS_HTTP_URL）。'
      return
    }
    if (this.voiceIds.length === 0) {
      this.available = false
      this.unavailableReason = '没有配置语音音色（TTS_HTTP_VOICES）。'
      return
    }
    this.available = true
    this.unavailableReason = undefined
  }

  voices(): Promise<SpeechVoice[]> {
    return Promise.resolve(this.voiceIds.map(id => ({
      id,
      label: id,
      // The API does not expose locales for its voices; a voice id like
      // `zh-CN-XiaoxiaoNeural` is still recognisably Chinese, which is what the
      // picker uses to order suggestions.
      locale: guessLocale(id),
      gender: 'unknown' as const,
      styles: [],
      provider: 'http' as const,
    })))
  }

  async synthesize(request: SynthesizeRequest): Promise<ReadableStream<Uint8Array>> {
    if (!this.available)
      throw new SpeechInputError(this.unavailableReason ?? '语音接口未配置。', 'PROVIDER_UNAVAILABLE')

    const text = request.text.trim()
    if (!text)
      throw new SpeechInputError('要朗读的文字是空的。', 'EMPTY_TEXT')

    const voice = request.voice?.trim() || this.voiceIds[0]!
    if (!this.voiceIds.includes(voice))
      throw new SpeechInputError(`语音接口没有「${voice}」这个音色。`, 'VOICE_NOT_AVAILABLE')

    let response: Response
    try {
      response = await fetch(this.url!, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.key ? { Authorization: `Bearer ${this.key}` } : {}),
        },
        body: JSON.stringify({
          model: this.model,
          input: text,
          voice,
          // Accepted by OpenAI and ignored by servers that only emit MP3.
          response_format: 'mp3',
          ...(typeof request.rate === 'number' ? { speed: request.rate } : {}),
        }),
        signal: AbortSignal.timeout(20_000),
      })
    }
    catch (error) {
      throw new SpeechInputError(
        `连不上语音接口：${error instanceof Error ? error.message : String(error)}`,
        'PROVIDER_UNAVAILABLE',
      )
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new SpeechInputError(
        `语音合成失败（HTTP ${response.status}）${detail ? `：${detail.slice(0, 160)}` : ''}`,
        response.status === 401 || response.status === 403 ? 'PROVIDER_UNAUTHORIZED' : 'PROVIDER_REJECTED',
      )
    }
    if (!response.body)
      throw new SpeechInputError('语音接口没有返回音频。', 'EMPTY_AUDIO')
    return response.body
  }
}

function guessLocale(voice: string): string {
  const match = /^([a-z]{2,3}-[A-Za-z]{2,4})/.exec(voice)
  return match?.[1] ?? 'zh-CN'
}
