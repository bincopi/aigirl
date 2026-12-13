import { DEFAULT_SPEECH_VOICE, SpeechInputError } from './types'

import type { SpeechProviderId, SpeechSynthesizer, SpeechVoice } from './types'

export interface SpeechServiceOptions {
  /** `auto` picks the first available provider; explicit ids pin one. */
  provider: 'auto' | SpeechProviderId
  /** Preferred default voice, used by `/tts/voices` and as the synthesis default. */
  defaultVoice: string
  /** Azure voice style applied when a request does not name one. */
  defaultStyle?: string | undefined
  /**
   * Providers in preference order. Empty means "this build has no server-side
   * speech"; the client then falls back to the browser's own voice.
   *
   * Required (not defaulted to Edge/Azure) so this module has no static import
   * of any provider and can be bundled into a Web Worker, where Edge's Node
   * sockets do not exist.
   */
  providers: readonly SpeechSynthesizer[]
}

/** Stands in when a build has no providers, so `active` is never undefined. */
const NO_SPEECH: SpeechSynthesizer = {
  id: 'none',
  available: false,
  unavailableReason: '这个版本没有配置服务端语音。',
  voices: async () => [],
  synthesize: async () => {
    throw new SpeechInputError('这个版本没有配置服务端语音。', 'PROVIDER_UNAVAILABLE')
  },
}

/**
 * Chooses a synthesizer and exposes the pieces the routes need.
 *
 * Provider selection is deliberately boring: `auto` means "use what is
 * configured", in the order the providers were given. An explicit id that no
 * provider carries falls back to the first available one rather than failing a
 * request — the same forgiving behaviour the voice picker relies on.
 *
 * Takes the providers instead of building them so a phone build can hand in
 * something that does not need Node sockets.
 */
export class SpeechService {
  readonly defaultVoice: string
  readonly defaultStyle: string | undefined
  private readonly providers: readonly SpeechSynthesizer[]
  private readonly preferred: 'auto' | SpeechProviderId

  constructor(options: SpeechServiceOptions) {
    this.preferred = options.provider
    this.defaultVoice = options.defaultVoice || DEFAULT_SPEECH_VOICE
    this.defaultStyle = options.defaultStyle?.trim() || undefined
    this.providers = options.providers
  }

  /** The provider this service will actually use right now. */
  get active(): SpeechSynthesizer {
    if (this.preferred !== 'auto') {
      const pinned = this.providers.find(provider => provider.id === this.preferred)
      if (pinned?.available)
        return pinned
    }
    return this.providers.find(provider => provider.available) ?? this.providers[0] ?? NO_SPEECH
  }

  get serverTts(): boolean {
    return this.active.available
  }

  /**
   * Voices from every configured provider, in preference order.
   */
  async voices(): Promise<SpeechVoice[]> {
    const providers = this.providers.filter(provider => provider.available)
    const lists = await Promise.all(providers.map(async (provider) => {
      try {
        return await provider.voices()
      }
      catch (error) {
        console.warn(`[speech] ${provider.id} voices unavailable:`, error instanceof Error ? error.message : error)
        return [] as SpeechVoice[]
      }
    }))
    // Azure and Edge both carry e.g. `zh-CN-XiaoxiaoNeural`. Keeping both
    // entries gives the picker two <option>s with the same value: selecting
    // the second fires no change event and the label is ambiguous. The earlier
    // provider in preference order wins the duplicate.
    const seen = new Set<string>()
    return lists.flat().filter((voice) => {
      if (seen.has(voice.id))
        return false
      seen.add(voice.id)
      return true
    })
  }

  /**
   * The default voice, adjusted if the active provider cannot speak it.
   *
   * A card may name its own voice; Edge carries it, Azure carries it too, but a
   * character may pick a voice only one side has. Reporting an unreachable
   * default as "selected" would make the picker lie and the first reply fail.
   */
  async resolvedDefaultVoice(catalogue?: SpeechVoice[]): Promise<string> {
    try {
      const voices = catalogue ?? await this.voices()
      if (voices.some(voice => voice.id === this.defaultVoice))
        return this.defaultVoice
      // Prefer the same provider's first Chinese voice, then anything at all.
      const active = this.active.id
      return voices.find(voice => voice.provider === active && /^zh/i.test(voice.locale))?.id
        ?? voices.find(voice => /^zh/i.test(voice.locale))?.id
        ?? voices[0]?.id
        ?? this.defaultVoice
    }
    catch {
      return this.defaultVoice
    }
  }

  /**
   * Synthesize with the voice asked for.
   *
   * Voice ids are provider-specific, and the two catalogues overlap on names
   * like `zh-CN-XiaoxiaoNeural` — which both carry. Resolve by explicitly
   * asking the Azure catalogue first, then Edge, so a voice moved between
   * providers keeps working.
   */
  async synthesize(request: {
    text: string
    voice?: string | undefined
    rate?: number | undefined
    pitch?: number | undefined
    style?: string | undefined
  }): Promise<{ provider: SpeechProviderId; stream: ReadableStream<Uint8Array> }> {
    const voice = request.voice?.trim() || this.defaultVoice
    const style = request.style?.trim() || this.defaultStyle
    const provider = await this.providerFor(voice)
    const stream = await provider.synthesize({ ...request, voice, style })
    // Some engines answer punctuation-only text with a well-formed but empty
    // stream. Turn that into an error here so the client skips the sentence
    // instead of handing a zero-byte clip to <audio>.
    return { provider: provider.id, stream: await assertNonEmpty(stream) }
  }

  private async providerFor(voice: string): Promise<SpeechSynthesizer> {
    const active = this.active
    if (active.available) {
      try {
        const voices = await active.voices()
        if (voices.some(option => option.id === voice))
          return active
      }
      catch {
        // Fall through to the other providers; synthesize will surface the
        // real error with a clearer message.
      }
    }
    for (const other of this.providers) {
      if (other === active || !other.available)
        continue
      try {
        const voices = await other.voices()
        if (voices.some(option => option.id === voice))
          return other
      }
      catch {
        // Ignore and let synthesize throw the provider's own error.
      }
    }
    return active
  }

  close() {
    for (const provider of this.providers)
      provider.close?.()
  }
}

/**
 * Reject an empty audio stream.
 *
 * The stream is buffered up to one chunk before being handed on: a zero-length
 * body has to become a 4xx, and by the time the headers were sent that would no
 * longer be possible. One chunk is enough to tell, and it does not add
 * noticeable latency (the first chunk of an MP3 arrives with the first words).
 */
async function assertNonEmpty(stream: ReadableStream<Uint8Array>): Promise<ReadableStream<Uint8Array>> {
  const reader = stream.getReader()
  const first = await reader.read()
  if (first.done || !first.value || first.value.byteLength === 0) {
    await reader.cancel().catch(() => {})
    throw new SpeechInputError('这段文字没有可朗读的内容。', 'EMPTY_AUDIO')
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(first.value)
    },
    async pull(controller) {
      const next = await reader.read()
      if (next.done)
        controller.close()
      else
        controller.enqueue(next.value)
    },
    cancel(reason) {
      void reader.cancel(reason).catch(() => {})
    },
  })
}
