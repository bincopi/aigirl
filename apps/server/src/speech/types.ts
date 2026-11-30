/**
 * Speech synthesis for the server.
 *
 * The browser already has `speechSynthesis`, and it stays the fallback. This
 * module exists because the browser's voice depends on whatever the phone's OS
 * shipped — on iOS that is usually a robotic Chinese voice — and because the
 * character has a voice of her own now.
 *
 * Two providers, one interface:
 *
 * - `edge`  Microsoft Edge's read-aloud endpoint. No account, no key, which is
 *           why it is the default. Only the voices the Edge client itself
 *           offers are accepted; the wider Azure catalogue fails on this
 *           channel (the stream closes without `turn.end`).
 * - `azure` Azure AI Speech. Needs a subscription key, but unlocks the full
 *           neural catalogue (including 晓颜/晓悠) and voice styles.
 *
 * Both return the same thing: an MP3 byte stream. Callers never branch on the
 * provider, so swapping voices later is a config change, not a rewrite.
 */

export type SpeechProviderId = 'edge' | 'azure'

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
