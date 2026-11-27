import { Hono } from 'hono'

import { character } from '../character'
import { env } from '../env'

import type { HealthResponse, MemoryStore } from '@aigirl/shared'

export function createSystemRoute(memoryStore: MemoryStore) {
  const route = new Hono()

  route.get('/health', async (c) => {
    const stats = await memoryStore.stats()
    const response: HealthResponse = {
      ok: true,
      character: {
        id: character.id,
        name: character.name,
        tagline: character.tagline,
        greeting: character.greeting,
      },
      capabilities: {
        chat: Boolean(env.OPENAI_API_KEY),
        browserTts: true,
        serverTts: false,
        realtimeVoice: false,
        // Live2D is rendered in the browser, so the server cannot know whether
        // it is available. The client probes WebGL/Cubism and shows the real
        // state; this flag stays false and must not be used to gate the stage.
        live2d: false,
        cloudSync: false,
        memoryTools: env.ENABLE_MEMORY_TOOLS,
        contextCompaction: true,
        memoryCandidates: true,
        memoryExtraction: env.MEMORY_EXTRACTION_ENABLED,
        life: true,
      },
      context: {
        autoCompact: env.AUTO_COMPACT,
        budgetTokens: env.CONTEXT_BUDGET_TOKENS,
        targetTokens: env.CONTEXT_TARGET_TOKENS,
        keepRecentMessages: env.KEEP_RECENT_MESSAGES,
        summaryModel: env.SUMMARY_MODEL || env.OPENAI_MODEL,
      },
      model: {
        configured: Boolean(env.OPENAI_API_KEY),
        baseUrl: env.OPENAI_BASE_URL,
        model: env.OPENAI_MODEL,
      },
      memoryCount: stats.active,
      candidateCount: stats.candidates,
    }
    return c.json(response)
  })

  route.post('/tts', (c) => {
    return c.json({
      error: {
        code: 'NOT_IMPLEMENTED',
        message: '服务端 TTS 接口已预留，当前版本使用浏览器语音。',
      },
      reservedFor: 'v0.2',
      capabilities: {
        streaming: false,
      },
    }, 501)
  })

  route.get('/realtime', (c) => {
    return c.json({
      error: {
        code: 'NOT_IMPLEMENTED',
        message: '实时语音接口已预留，将在 App 阶段接入麦克风、VAD、流式 ASR 和打断。',
      },
      reservedFor: 'App stage',
      transport: 'websocket',
    }, 501)
  })

  return route
}
