import { Hono } from 'hono'
import { z } from 'zod'

import { SpeechInputError } from '../speech/types'

import type { AppEnv } from '../runtime'

const synthesizeSchema = z.object({
  // The client sends one sentence per request: a whole reply synthesised in
  // one go would make her start speaking two seconds after the text lands,
  // and the first sentence is ready in about one.
  text: z.string().trim().min(1).max(5000),
  voice: z.string().trim().max(120).optional(),
  rate: z.number().min(0.5).max(2).optional(),
  pitch: z.number().min(0.5).max(1.5).optional(),
  style: z.string().trim().max(40).optional(),
})

export function createSpeechRoute() {
  const route = new Hono<AppEnv>()

  route.get('/tts/voices', async (c) => {
    const speech = c.get('runtime').speech
    const voices = await speech.voices()
    return c.json({
      defaultVoice: await speech.resolvedDefaultVoice(voices),
      activeProvider: speech.active.id,
      voices,
    })
  })

  route.post('/tts', async (c) => {
    const body = await c.req.json().catch(() => null)
    const parsed = synthesizeSchema.safeParse(body)
    if (!parsed.success) {
      return c.json({
        error: {
          code: 'INVALID_REQUEST',
          message: parsed.error.issues.map(issue => issue.message).join('；') || '请求格式不正确。',
        },
      }, 400)
    }

    const speech = c.get('runtime').speech
    try {
      const { provider, stream } = await speech.synthesize(parsed.data)
      return new Response(stream, {
        headers: {
          'Content-Type': 'audio/mpeg',
          // One sentence per response and the text is fixed per request, so
          // the client may reuse it if it retries.
          'Cache-Control': 'private, max-age=600',
          'X-Speech-Provider': provider,
        },
      })
    }
    catch (error) {
      if (error instanceof SpeechInputError) {
        return c.json({
          error: { code: error.code, message: error.message },
        }, error.code === 'PROVIDER_UNAVAILABLE' ? 503 : 400)
      }
      console.error('[speech] synthesis failed', error)
      return c.json({
        error: {
          code: 'SYNTHESIS_FAILED',
          message: error instanceof Error ? error.message : '语音合成失败。',
        },
      }, 500)
    }
  })

  return route
}
