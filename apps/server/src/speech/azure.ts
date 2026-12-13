import { SpeechInputError } from './types'

import type { SpeechSynthesizer, SpeechVoice, SynthesizeRequest } from './types'

/**
 * Azure AI Speech over REST.
 *
 * Two steps, both plain `fetch`, so this adds no dependency:
 *   1. exchange the subscription key for a bearer token (valid 10 minutes)
 *   2. POST SSML to the regional synthesis endpoint and stream the MP3 back
 *
 * This is the provider that carries the wider Chinese catalogue — 晓颜, 晓悠,
 * 晓涵 and friends — which Edge's read-aloud channel does not expose.
 */

const TOKEN_LIFETIME_MS = 9 * 60_000 // Azure says 10; refresh early.
const MAX_TEXT_LENGTH = 5000
const OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3'
const REQUEST_TIMEOUT_MS = 20_000

const RATE_MIN = 0.5
const RATE_MAX = 2
const PITCH_MIN = 0.5
const PITCH_MAX = 1.5

interface AzureVoiceResponse {
  ShortName: string
  DisplayName: string
  LocalName?: string
  Gender: string
  Locale: string
  StyleList?: string[]
}

function clamp(value: number | undefined, min: number, max: number, fallback: number) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return fallback
  return Math.min(max, Math.max(min, value))
}

function escapeXml(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function pitchToSsml(multiplier: number) {
  if (Math.abs(multiplier - 1) < 0.001)
    return '+0Hz'
  const semitones = Math.log2(multiplier) * 12
  return `${semitones >= 0 ? '+' : ''}${semitones.toFixed(1)}st`
}

function voiceLabel(voice: AzureVoiceResponse) {
  return voice.LocalName || voice.DisplayName || voice.ShortName.replace(/^.*?-/, '').replace(/Neural$/, '')
}

function toSpeechVoice(voice: AzureVoiceResponse): SpeechVoice {
  return {
    id: voice.ShortName,
    label: voiceLabel(voice),
    locale: voice.Locale,
    gender: voice.Gender.toLowerCase() === 'female'
      ? 'female'
      : voice.Gender.toLowerCase() === 'male' ? 'male' : 'unknown',
    styles: voice.StyleList ?? [],
    provider: 'azure',
  }
}

export class AzureSpeechSynthesizer implements SpeechSynthesizer {
  readonly id = 'azure' as const
  readonly available: boolean
  readonly unavailableReason: string | undefined

  private readonly key: string
  private readonly region: string
  private token: { value: string; expiresAt: number } | null = null
  private tokenRequest: Promise<string> | null = null
  private voiceCache: { voices: SpeechVoice[]; expiresAt: number } | null = null

  constructor(input: { key: string | undefined; region: string | undefined }) {
    this.key = input.key?.trim() ?? ''
    this.region = input.region?.trim() ?? ''
    this.available = Boolean(this.key && this.region)
    this.unavailableReason = this.available
      ? undefined
      : '需要 AZURE_SPEECH_KEY 和 AZURE_SPEECH_REGION'
  }

  async voices(): Promise<SpeechVoice[]> {
    this.assertAvailable()
    if (this.voiceCache && this.voiceCache.expiresAt > Date.now())
      return this.voiceCache.voices

    const response = await fetch(`https://${this.region}.tts.speech.microsoft.com/cognitiveservices/voices/list`, {
      headers: { 'Ocp-Apim-Subscription-Key': this.key },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!response.ok) {
      throw new SpeechInputError(
        `拉取 Azure 音色列表失败（HTTP ${response.status}）。检查 key 和 region 是否匹配。`,
        'PROVIDER_REJECTED',
      )
    }

    const data = await response.json() as AzureVoiceResponse[]
    const voices = data.map(toSpeechVoice)
    // One hour is plenty: the catalogue changes a few times a year and a
    // request per sentence would be wasteful.
    this.voiceCache = { voices, expiresAt: Date.now() + 3_600_000 }
    return voices
  }

  async synthesize(request: SynthesizeRequest): Promise<ReadableStream<Uint8Array>> {
    this.assertAvailable()

    const text = request.text.trim()
    if (!text)
      throw new SpeechInputError('要朗读的文字是空的。', 'EMPTY_TEXT')
    if (text.length > MAX_TEXT_LENGTH)
      throw new SpeechInputError(`一次最多朗读 ${MAX_TEXT_LENGTH} 个字，请按句子分段请求。`, 'TEXT_TOO_LONG')

    const voiceId = request.voice?.trim() || 'zh-CN-XiaoxiaoNeural'
    const locale = voiceId.split('-').slice(0, 2).join('-') || 'zh-CN'
    const rate = clamp(request.rate, RATE_MIN, RATE_MAX, 1)
    const pitch = clamp(request.pitch, PITCH_MIN, PITCH_MAX, 1)
    const style = request.style?.trim()

    const inner = `<prosody rate="${rate.toFixed(2)}" pitch="${pitchToSsml(pitch)}">${escapeXml(text)}</prosody>`
    const ssml = `<?xml version="1.0" encoding="UTF-8"?>
<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="${locale}">
  <voice name="${voiceId}">
    ${style ? `<mstts:express-as style="${escapeXml(style)}">${inner}</mstts:express-as>` : inner}
  </voice>
</speak>`

    const token = await this.accessToken()
    const response = await fetch(`https://${this.region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': OUTPUT_FORMAT,
        'User-Agent': 'aigirl',
      },
      body: ssml,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      // A 401 here means the token aged out mid-flight; drop it so the next
      // sentence re-authenticates instead of failing the same way.
      if (response.status === 401)
        this.token = null
      throw new SpeechInputError(
        `Azure 合成失败（HTTP ${response.status}）${detail ? `：${detail.slice(0, 160)}` : ''}`,
        response.status === 401 ? 'PROVIDER_UNAUTHORIZED' : 'PROVIDER_REJECTED',
      )
    }
    if (!response.body)
      throw new SpeechInputError('Azure 没有返回音频。', 'EMPTY_AUDIO')

    return response.body
  }

  private assertAvailable() {
    if (!this.available)
      throw new SpeechInputError(this.unavailableReason ?? 'Azure 语音未配置。', 'PROVIDER_UNAVAILABLE')
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now())
      return this.token.value
    // Concurrent sentences share one token request rather than each issuing
    // its own; Azure rate-limits token issuance.
    this.tokenRequest ??= (async () => {
      const response = await fetch(`https://${this.region}.api.cognitive.microsoft.com/sts/v1.0/issueToken`, {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': this.key,
          'Content-Length': '0',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new SpeechInputError(
          `Azure 鉴权失败（HTTP ${response.status}）${detail ? `：${detail.slice(0, 160)}` : ''}，检查 AZURE_SPEECH_KEY 和 AZURE_SPEECH_REGION。`,
          'PROVIDER_UNAUTHORIZED',
        )
      }
      const value = (await response.text()).trim()
      if (!value)
        throw new SpeechInputError('Azure 返回了空令牌。', 'PROVIDER_UNAUTHORIZED')
      this.token = { value, expiresAt: Date.now() + TOKEN_LIFETIME_MS }
      return value
    })().finally(() => {
      this.tokenRequest = null
    })
    return this.tokenRequest
  }
}
