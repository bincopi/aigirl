import { Hono } from 'hono'

import { env } from '../env'

import type { HealthResponse } from '@aigirl/shared'
import type { AppEnv, CharacterHubLike } from '../runtime'

export function createSystemRoute(hub: CharacterHubLike) {
  const route = new Hono<AppEnv>()

  route.get('/health', async (c) => {
    const runtime = c.get('runtime')
    const { character, memoryStore, speech } = runtime
    const stats = await memoryStore.stats()
    const response: HealthResponse = {
      ok: true,
      character: {
        id: character.id,
        name: character.name,
        nameEn: character.nameEn,
        tagline: character.tagline,
        greeting: character.greeting,
        hasArtwork: character.avatar.requiresTransparentImage,
        ...(character.hourlyGreetings ? { hourlyGreetings: character.hourlyGreetings } : {}),
        ...(character.suggestions ? { suggestions: character.suggestions } : {}),
        ...(character.relationship?.guide ? { stageGuide: character.relationship.guide } : {}),
        ...(character.relationship?.labels ? { stageLabels: character.relationship.labels } : {}),
        ...(character.relationship?.note ? { stageNote: character.relationship.note } : {}),
      },
      capabilities: {
        chat: Boolean(env.OPENAI_API_KEY),
        browserTts: true,
        serverTts: speech.serverTts,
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
      speech: {
        provider: speech.active.id,
        defaultVoice: speech.defaultVoice,
      },
      memoryCount: stats.active,
      candidateCount: stats.candidates,
      characters: {
        defaultId: hub.defaultCharacter.id,
        available: hub.availableIds,
      },
    }
    return c.json(response)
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
