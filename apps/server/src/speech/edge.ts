import { Readable } from 'node:stream'

import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts'

import { DEFAULT_SPEECH_VOICE, EDGE_VOICES } from './types'

import type { SpeechSynthesizer, SpeechVoice, SynthesizeRequest } from './types'

/**
 * Long enough for a paragraph, short enough that a stuck socket cannot hang a
 * request forever. The client sends one sentence at a time anyway.
 */
const MAX_TEXT_LENGTH = 2000

/** Drop a socket that has been idle this long; Edge closes them server-side. */
const IDLE_CLOSE_MS = 120_000

const RATE_MIN = 0.5
const RATE_MAX = 2
const PITCH_MIN = 0.5
const PITCH_MAX = 1.5

function clamp(value: number | undefined, min: number, max: number, fallback: number) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return fallback
  return Math.min(max, Math.max(min, value))
}

/**
 * Convert a pitch multiplier into SSML semitones.
 *
 * Edge's endpoint takes `+0Hz` / `+2st` / `+10%`, not a multiplier, so a
 * setting of 1.1 becomes roughly +1.7st and is rounded to one decimal.
 */
function pitchToSsml(multiplier: number) {
  if (Math.abs(multiplier - 1) < 0.001)
    return '+0Hz'
  const semitones = Math.log2(multiplier) * 12
  return `${semitones >= 0 ? '+' : ''}${semitones.toFixed(1)}st`
}

function escapeXml(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/**
 * Wrap a Node stream so a cancelled response tears down the WebSocket turn
 * instead of leaving Edge synthesising into a dropped buffer.
 */
function toWebStream(stream: Readable): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      stream.on('data', (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)))
      stream.on('end', () => {
        try {
          controller.close()
        }
        catch {
          // Already closed by cancel(); nothing to do.
        }
      })
      stream.on('error', (error: Error) => {
        try {
          controller.error(error)
        }
        catch {
          // Same as above: the consumer went away first.
        }
      })
    },
    cancel() {
      stream.destroy()
    },
  })
}

interface Session {
  tts: MsEdgeTTS
  ready: Promise<void>
  lastUsed: number
  /** Requests currently being synthesized on this session. */
  active: number
}

export class EdgeSpeechSynthesizer implements SpeechSynthesizer {
  readonly id = 'edge' as const
  readonly available = true
  readonly unavailableReason = undefined

  /**
   * One WebSocket per voice, shared by every request that uses it.
   *
   * msedge-tts routes incoming audio by request id on that socket, so
   * concurrent turns are safe; opening a socket per sentence would pay a TLS
   * handshake each time, which is most of the latency budget on a phone.
   */
  private readonly sessions = new Map<string, Session>()
  private sweepTimer: NodeJS.Timeout | null = null

  voices(): Promise<SpeechVoice[]> {
    return Promise.resolve([...EDGE_VOICES])
  }

  async synthesize(request: SynthesizeRequest): Promise<ReadableStream<Uint8Array>> {
    const voice = request.voice?.trim() || DEFAULT_SPEECH_VOICE
    // Reject unknown voices here. The Edge channel answers a voice it does not
    // carry by closing the socket mid-turn, which surfaces as a truncated
    // stream much later; a 400 now is far easier to understand.
    if (!EDGE_VOICES.some(option => option.id === voice)) {
      throw new SpeechInputError(
        `Edge 接口没有「${voice}」这个音色。可用的有：${EDGE_VOICES.map(option => option.id).join('、')}`,
        'VOICE_NOT_AVAILABLE',
      )
    }

    const text = request.text.trim()
    if (!text)
      throw new SpeechInputError('要朗读的文字是空的。', 'EMPTY_TEXT')
    if (text.length > MAX_TEXT_LENGTH) {
      throw new SpeechInputError(
        `一次最多朗读 ${MAX_TEXT_LENGTH} 个字，请按句子分段请求。`,
        'TEXT_TOO_LONG',
      )
    }

    const rate = clamp(request.rate, RATE_MIN, RATE_MAX, 1)
    const pitch = clamp(request.pitch, PITCH_MIN, PITCH_MAX, 1)
    const session = await this.sessionFor(voice)
    session.lastUsed = Date.now()
    session.active += 1
    this.scheduleSweep()

    const { audioStream } = session.tts.toStream(escapeXml(text), {
      rate: Number(rate.toFixed(2)),
      pitch: pitchToSsml(pitch),
    })

    const release = () => {
      session.active = Math.max(0, session.active - 1)
      session.lastUsed = Date.now()
    }
    audioStream.once('end', release)
    audioStream.once('error', release)
    audioStream.once('close', release)

    return toWebStream(audioStream)
  }

  /** Close every socket; used on server shutdown and in tests. */
  close() {
    for (const session of this.sessions.values())
      session.tts.close()
    this.sessions.clear()
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
  }

  private async sessionFor(voice: string): Promise<Session> {
    const existing = this.sessions.get(voice)
    if (existing) {
      await existing.ready
      return existing
    }

    const tts = new MsEdgeTTS()
    const session: Session = {
      tts,
      lastUsed: Date.now(),
      active: 0,
      ready: tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3),
    }
    // A failed connection must not poison the cache: drop it so the next
    // request retries instead of reusing a rejected promise forever.
    session.ready.catch(() => {
      if (this.sessions.get(voice) === session)
        this.sessions.delete(voice)
    })
    this.sessions.set(voice, session)

    try {
      await session.ready
    }
    catch (error) {
      throw new SpeechInputError(
        `连不上 Edge 的语音服务：${error instanceof Error ? error.message : String(error)}`,
        'PROVIDER_UNAVAILABLE',
      )
    }
    return session
  }

  /**
   * Edge drops idle sockets after a while. Sweeping them keeps a long-running
   * server from holding dead connections, and keeps `ready` fresh for the next
   * sentence.
   */
  private scheduleSweep() {
    if (this.sweepTimer)
      return
    this.sweepTimer = setInterval(() => {
      const cutoff = Date.now() - IDLE_CLOSE_MS
      for (const [voice, session] of this.sessions) {
        // A session with turns in flight is in use, whatever the clock says.
        if (session.active === 0 && session.lastUsed < cutoff) {
          session.tts.close()
          this.sessions.delete(voice)
        }
      }
      if (this.sessions.size === 0 && this.sweepTimer) {
        clearInterval(this.sweepTimer)
        this.sweepTimer = null
      }
    }, IDLE_CLOSE_MS / 2)
    this.sweepTimer.unref?.()
  }
}

export class SpeechInputError extends Error {
  readonly code: string

  constructor(message: string, code: string) {
    super(message)
    this.name = 'SpeechInputError'
    this.code = code
  }
}
