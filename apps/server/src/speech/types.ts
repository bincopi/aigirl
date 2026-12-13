/**
 * Speech synthesis for the server.
 *
 * The browser already has `speechSynthesis`, and it stays the fallback. This
 * module exists because the browser's voice depends on whatever the phone's OS
 * shipped — on iOS that is usually a robotic Chinese voice — and because the
 * character has a voice of her own now.
 *
 * Providers share one interface and are injected, not constructed here:
 *
 * - `edge`  Microsoft Edge's read-aloud endpoint, wrapped by `edge.ts`.
 * - `azure` Azure AI Speech, in `azure.ts`.
 *
 * Both return the same thing: an MP3 byte stream. Callers never branch on the
 * provider, so swapping voices later is a config change, not a rewrite.
 *
 * `SpeechService` only picks between the providers it was handed. That is what
 * lets a phone build replace the whole set — Node-only Edge sockets have no
 * business in a Web Worker — without any route knowing.
 */

export type SpeechProviderId = 'edge' | 'azure' | (string & {})

export interface SpeechVoice {
  id: string
  label: string
  locale: string
  gender: 'female' | 'male' | 'unknown'
  /** Voice styles the provider advertises for this voice, if any. */
  styles: string[]
  provider: SpeechProviderId
}

export interface SynthesizeRequest {
  text: string
  voice?: string | undefined
  /** Relative speaking rate, 1 is normal. */
  rate?: number | undefined
  /** Relative pitch, 1 is normal. */
  pitch?: number | undefined
  style?: string | undefined
}

export interface SpeechSynthesizer {
  readonly id: SpeechProviderId
  /** Whether this provider is configured well enough to be called. */
  readonly available: boolean
  /** Why it is unavailable, for the health endpoint and settings UI. */
  readonly unavailableReason: string | undefined
  voices(): Promise<SpeechVoice[]>
  synthesize(request: SynthesizeRequest): Promise<ReadableStream<Uint8Array>>
  /** Release sockets or timers the provider owns. Optional: a REST provider has none. */
  close?(): void
}

/**
 * A request the caller can fix (bad voice name, empty text) rather than a
 * provider failure. Lives here, not in `edge.ts`, so the speech route does not
 * drag Edge's Node dependencies in to catch it.
 */
export class SpeechInputError extends Error {
  readonly code: string

  constructor(message: string, code: string) {
    super(message)
    this.name = 'SpeechInputError'
    this.code = code
  }
}

/** Edge's own catalogue for Mandarin, mirroring what openai-edge-tts exposes. */
export const EDGE_VOICES: readonly SpeechVoice[] = [
  { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 温柔', locale: 'zh-CN', gender: 'female', styles: [], provider: 'edge' },
  { id: 'zh-CN-XiaoyiNeural', label: '晓伊 · 活泼', locale: 'zh-CN', gender: 'female', styles: [], provider: 'edge' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', label: '小北 · 东北', locale: 'zh-CN', gender: 'female', styles: [], provider: 'edge' },
  { id: 'zh-CN-shaanxi-XiaoniNeural', label: '小妮 · 陕西', locale: 'zh-CN', gender: 'female', styles: [], provider: 'edge' },
  { id: 'zh-HK-HiuGaaiNeural', label: '曉佳 · 粤语', locale: 'zh-HK', gender: 'female', styles: [], provider: 'edge' },
  { id: 'zh-TW-HsiaoChenNeural', label: '曉臻 · 台湾', locale: 'zh-TW', gender: 'female', styles: [], provider: 'edge' },
  { id: 'zh-CN-YunxiNeural', label: '云希 · 清朗', locale: 'zh-CN', gender: 'male', styles: [], provider: 'edge' },
  { id: 'zh-CN-YunyangNeural', label: '云扬 · 阳光', locale: 'zh-CN', gender: 'male', styles: [], provider: 'edge' },
]

/**
 * The voice this character ships with.
 *
 * 晓晓 rather than 晓伊: the warmer, lower one reads as an upperclassman,
 * which is who 樱岛麻衣 is. 晓伊 is the livelier option for an upbeat mood.
 */
export const DEFAULT_SPEECH_VOICE = 'zh-CN-XiaoxiaoNeural'
