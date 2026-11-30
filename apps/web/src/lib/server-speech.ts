import { fetchSpeech, TtsUnavailableError } from './speech-api'
import { splitForSpeech } from './speech-split'

/**
 * Sentence-split server speech with a prefetch queue.
 *
 * The server is the reason this exists at all: a phone's built-in Chinese
 * voice is whatever the OS shipped, and this gives her a consistent voice
 * everywhere, plus the wider Azure catalogue when a key is configured.
 *
 * Latency is handled by pipelining. Sentence one is requested immediately;
 * sentence two is requested while one is still playing; and so on. The gap
 * between sentences is a network round trip, not a full synthesis.
 */

export interface ServerSpeakOptions {
  voice?: string
  rate?: number
  pitch?: number
  onStart?: () => void
  onEnd?: () => void
  onError?: (message: string) => void
  /** Called once when the server turns out not to have speech configured. */
  onUnavailable?: (error: TtsUnavailableError) => void
}

/** How many sentences ahead of playback to keep downloading. */
const PREFETCH_DEPTH = 2

interface ActivePlayback {
  audio: HTMLAudioElement
  controller: AbortController
}

let playback: ActivePlayback | null = null
let activeToken = 0

/*
 * Mobile autoplay policy.
 *
 * iOS and Chrome start a page in a "locked" audio state. Calling `play()` from
 * inside a click/keydown handler unlocks it for the rest of the session, and
 * any later `play()` — including one triggered by a network reply seconds
 * later — is then allowed.
 *
 * Two details matter:
 *  - The unlocking element must outlive the call. A new `Audio()` that is
 *    garbage-collected also loses its grant in some Safari versions.
 *  - The *same* element is reused for playback, not just for the unlock. That
 *    is the one case every browser reliably allows: it was already started by
 *    a gesture. Creating a fresh element per sentence is what gets blocked.
 *
 * If the unlock itself fails (no gesture yet), the next user gesture retries.
 */
const SILENT_WAV_BASE64 = [
  'UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
].join('')
const SILENT_WAV = `data:audio/wav;base64,${SILENT_WAV_BASE64}`

let audioElement: HTMLAudioElement | null = null
let audioUnlocked = false

/** The element every reply is played through. Created once, unlocked once. */
function player(): HTMLAudioElement | null {
  if (audioElement || typeof Audio === 'undefined')
    return audioElement
  const element = new Audio()
  element.preload = 'auto'
  // Keep iOS from swapping to the fullscreen player.
  element.setAttribute('playsinline', '')
  audioElement = element
  return element
}

export function unlockAudioPlayback() {
  if (audioUnlocked)
    return
  const element = player()
  if (!element)
    return
  try {
    element.src = SILENT_WAV
    element.volume = 0
    void element.play().then(() => {
      audioUnlocked = true
      // Only reset if nothing has taken the element over in the meantime.
      if (element.src === SILENT_WAV || element.src.startsWith('data:audio/wav')) {
        element.pause()
        element.removeAttribute('src')
      }
    }).catch(() => {
      // Not inside a gesture (e.g. called from a timeout). The next tap retries.
    })
  }
  catch {
    // Some embedded webviews throw on construction; nothing to unlock there.
  }
}

export function stopServerSpeech() {
  activeToken += 1
  if (!playback)
    return
  const current = playback
  playback = null
  current.controller.abort()
  current.audio.pause()
  current.audio.removeAttribute('src')
  current.audio.load()
}

export async function speakWithServer(text: string, options: ServerSpeakOptions = {}): Promise<void> {
  stopServerSpeech()
  const token = activeToken
  const controller = new AbortController()

  const chunks = splitForSpeech(text)
  if (chunks.length === 0) {
    options.onEnd?.()
    return
  }

  // Requests are cached per index so a sentence is fetched exactly once even
  // if the loop reaches it after the prefetch already started.
  const pending = new Map<number, Promise<Blob>>()
  const urls = new Set<string>()

  const request = (index: number) => {
    const chunk = chunks[index]
    if (chunk === undefined || pending.has(index))
      return
    const promise = fetchSpeech({
      text: chunk,
      ...(options.voice ? { voice: options.voice } : {}),
      ...(options.rate !== undefined ? { rate: options.rate } : {}),
      ...(options.pitch !== undefined ? { pitch: options.pitch } : {}),
    }, controller.signal)
    // Prefetched sentences are awaited later, or never at all when playback is
    // cancelled. Marking them handled here keeps a failed prefetch from
    // surfacing as an unhandled rejection; awaiting the stored promise still
    // throws at the point where it matters.
    promise.catch(() => {})
    pending.set(index, promise)
  }

  const releaseUrls = () => {
    for (const url of urls)
      URL.revokeObjectURL(url)
    urls.clear()
  }

  for (let index = 0; index < PREFETCH_DEPTH; index += 1)
    request(index)

  let started = false
  try {
    for (let index = 0; index < chunks.length; index += 1) {
      if (token !== activeToken) {
        releaseUrls()
        return
      }

      const blob = await pending.get(index)!
      pending.delete(index)
      if (token !== activeToken) {
        releaseUrls()
        return
      }

      // Keep the window moving: by the time this sentence finishes playing the
      // next two are usually already in memory.
      request(index + PREFETCH_DEPTH)

      const url = URL.createObjectURL(blob)
      urls.add(url)
      // Reuse the single unlocked element rather than constructing a new one:
      // a fresh element would not inherit the gesture grant that unlocked this
      // one, and mobile browsers reject its `play()`.
      const audio = player()
      if (!audio) {
        URL.revokeObjectURL(url)
        urls.delete(url)
        options.onError?.('当前浏览器不支持音频播放。')
        return
      }
      audio.volume = 1
      audio.src = url
      playback = { audio, controller }

      await new Promise<void>((resolve, reject) => {
        audio.onended = () => resolve()
        audio.onerror = () => reject(new Error('音频播放失败。'))
        audio.onplay = () => {
          if (started)
            return
          started = true
          options.onStart?.()
        }
        void audio.play().catch((error: unknown) => {
          reject(error instanceof Error ? error : new Error('浏览器阻止了自动播放。'))
        })
      })

      URL.revokeObjectURL(url)
      urls.delete(url)
      if (playback?.audio === audio)
        playback = null
    }

    if (token === activeToken)
      options.onEnd?.()
  }
  catch (error) {
    releaseUrls()
    if (token !== activeToken) {
      // Cancelled on purpose: not an error.
      return
    }
    playback = null
    if (error instanceof TtsUnavailableError) {
      options.onUnavailable?.(error)
      return
    }
    if (controller.signal.aborted)
      return
    options.onError?.(error instanceof Error ? error.message : '语音播放失败。')
  }
}

