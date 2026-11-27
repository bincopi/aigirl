import { DEFAULT_EMOTION, isEmotionName } from './emotions'

import type { ChatStreamEvent } from './types'

const TAG_OPEN = '<|'
const TAG_CLOSE = '|>'
const MAX_MARKER_LENGTH = 800

function parseAct(payload: string): ChatStreamEvent | undefined {
  try {
    const parsed = JSON.parse(payload) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return undefined

    const record = parsed as Record<string, unknown>
    const rawEmotion = record.emotion
    let name: unknown
    let intensity = 1

    if (typeof rawEmotion === 'string') {
      name = rawEmotion
    }
    else if (rawEmotion && typeof rawEmotion === 'object' && !Array.isArray(rawEmotion)) {
      const emotionRecord = rawEmotion as Record<string, unknown>
      name = emotionRecord.name
      if (typeof emotionRecord.intensity === 'number' && Number.isFinite(emotionRecord.intensity))
        intensity = emotionRecord.intensity
    }

    if (!isEmotionName(name))
      return undefined

    return {
      type: 'emotion',
      emotion: name,
      intensity: Math.min(1, Math.max(0, intensity)),
    }
  }
  catch {
    return undefined
  }
}

function parseMarker(marker: string): ChatStreamEvent | undefined {
  const body = marker.slice(TAG_OPEN.length, -TAG_CLOSE.length).trim()
  if (!body)
    return undefined

  const separator = body.search(/\s/)
  const name = (separator === -1 ? body : body.slice(0, separator)).toUpperCase()
  const payload = separator === -1 ? '' : body.slice(separator).trim()

  if (name === 'ACT')
    return parseAct(payload)

  if (name === 'DELAY') {
    const seconds = Number(payload)
    if (Number.isFinite(seconds) && seconds >= 0 && seconds <= 30) {
      return {
        type: 'delay',
        seconds,
      }
    }
  }

  return undefined
}

/**
 * Incrementally separates model text from AIRI-style control markers.
 *
 * Markers may arrive in pieces. The parser holds a possible marker start or
 * open marker until the next chunk, so a marker is never shown to the user.
 */
export class MarkerStreamParser {
  private buffer = ''

  push(chunk: string): ChatStreamEvent[] {
    if (!chunk)
      return []

    this.buffer += chunk
    return this.drain()
  }

  flush(): ChatStreamEvent[] {
    if (!this.buffer)
      return []

    const text = this.buffer
    this.buffer = ''
    // A stream that ends inside a control marker is truncated. Drop the
    // incomplete marker instead of exposing a raw `<|ACT ...` fragment.
    if (text.startsWith(TAG_OPEN))
      return []
    return text ? [{ type: 'text', text }] : []
  }

  private drain(): ChatStreamEvent[] {
    const events: ChatStreamEvent[] = []

    while (this.buffer.length > 0) {
      const openIndex = this.buffer.indexOf(TAG_OPEN)

      if (openIndex === -1) {
        const holdBack = this.buffer.endsWith('<') ? 1 : 0
        const safeLength = this.buffer.length - holdBack
        if (safeLength > 0) {
          events.push({ type: 'text', text: this.buffer.slice(0, safeLength) })
          this.buffer = this.buffer.slice(safeLength)
        }
        break
      }

      if (openIndex > 0) {
        events.push({ type: 'text', text: this.buffer.slice(0, openIndex) })
        this.buffer = this.buffer.slice(openIndex)
      }

      if (!this.buffer.startsWith(TAG_OPEN))
        break

      const closeIndex = this.buffer.indexOf(TAG_CLOSE, TAG_OPEN.length)
      if (closeIndex === -1) {
        if (this.buffer.length > MAX_MARKER_LENGTH) {
          events.push({ type: 'text', text: this.buffer[0] ?? '' })
          this.buffer = this.buffer.slice(1)
          continue
        }
        break
      }

      const marker = this.buffer.slice(0, closeIndex + TAG_CLOSE.length)
      this.buffer = this.buffer.slice(closeIndex + TAG_CLOSE.length)
      const event = parseMarker(marker)
      if (event)
        events.push(event)
    }

    return events
  }
}

export function parseEmotionMarker(marker: string): ChatStreamEvent | undefined {
  return parseMarker(marker)
}

export function normalizeEmotion(value: unknown) {
  return isEmotionName(value) ? value : DEFAULT_EMOTION
}
