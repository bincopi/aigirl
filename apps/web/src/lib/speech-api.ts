import type { TtsVoicesResponse } from '@aigirl/shared'

import { characterHeaders } from './active-character'
import { resolveUrl } from './server-base'

/** Sentence-level requests: the first one starts playing in about a second. */
const REQUEST_TIMEOUT_MS = 20_000

export class TtsUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TtsUnavailableError'
  }
}

async function readError(response: Response): Promise<string> {
  try {
    const body = await response.json() as { error?: { message?: string } }
    return body.error?.message || `语音请求失败（${response.status}）`
  }
  catch {
    return `语音请求失败（${response.status}）`
  }
}

export async function fetchTtsVoices(signal?: AbortSignal): Promise<TtsVoicesResponse> {
  const response = await fetch(resolveUrl('/api/v1/tts/voices'), { headers: characterHeaders(), ...(signal ? { signal } : {}) })
  if (!response.ok)
    throw new TtsUnavailableError(await readError(response))
  return await response.json() as TtsVoicesResponse
}

/**
 * Fetch one sentence as an MP3 blob.
 *
 * A whole reply in one request would delay the first syllable by however long
 * the server needs to synthesize all of it; per-sentence requests let playback
 * start while the rest is still being generated.
 */
export async function fetchSpeech(
  input: { text: string, voice?: string, rate?: number, pitch?: number },
  signal?: AbortSignal,
): Promise<Blob> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const response = await fetch(resolveUrl('/api/v1/tts'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...characterHeaders() },
      body: JSON.stringify(input),
      signal: controller.signal,
    })
    if (!response.ok) {
      // 501/503 mean "this server has no speech" — the caller falls back to the
      // browser voice instead of showing an error.
      if (response.status === 501 || response.status === 503)
        throw new TtsUnavailableError(await readError(response))
      throw new Error(await readError(response))
    }
    return await response.blob()
  }
  finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', onAbort)
  }
}
