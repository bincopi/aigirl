import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'

import { createChatRoute } from './routes/chat'
import { createCompactRoute } from './routes/compact'
import { createConversationRoute } from './routes/conversation'
import { createMemoryRoute } from './routes/memory'
import { createRelationshipRoute } from './routes/relationship'
import { createSpeechRoute } from './routes/speech'
import { createSystemRoute } from './routes/system'
import { createLifeRoute } from './routes/life'

import type { MemoryStore } from '@aigirl/shared'
import type { OpenAICompatibleRuntime } from './chat/openai'
import type { ContextCompactorLike } from './context/compactor'
import type { SqliteConversationStore } from './conversation/sqlite-store'
import type { MemoryExtractor } from './memory/extractor'
import type { SqliteRelationshipStore } from './relationship/sqlite-store'
import type { SpeechService } from './speech/service'
import type { LifeEngine } from './life/engine'

export function createApp(input: {
  runtime: OpenAICompatibleRuntime
  memoryStore: MemoryStore
  compactor: ContextCompactorLike
  conversationStore: SqliteConversationStore
  memoryExtractor: MemoryExtractor
  relationshipStore: SqliteRelationshipStore
  speech: SpeechService
  lifeEngine: LifeEngine
}) {
  const app = new Hono()

  app.use('*', logger())
  app.use('/api/*', cors({
    origin: ['http://localhost:5173', 'http://127.0.0.1:5173'],
    allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type'],
  }))

  app.route('/api/v1', createSystemRoute(input.memoryStore, input.speech))
  app.route('/api/v1/memory', createMemoryRoute(input.memoryStore))
  app.route('/api/v1/relationship', createRelationshipRoute(input.relationshipStore))
  app.route('/api/v1/compact', createCompactRoute(input.memoryStore, input.compactor))
  app.route('/api/v1/conversation', createConversationRoute(input.conversationStore))
  app.route('/api/v1/life', createLifeRoute(input.lifeEngine))
  app.route('/api/v1', createSpeechRoute(input.speech))
  app.route('/api/v1/chat', createChatRoute(
    input.runtime,
    input.memoryStore,
    input.compactor,
    input.conversationStore,
    input.memoryExtractor,
    input.relationshipStore,
    input.lifeEngine,
  ))

  app.notFound((c) => {
    return c.json({
      error: {
        code: 'NOT_FOUND',
        message: `没有这个接口：${c.req.method} ${c.req.path}`,
      },
    }, 404)
  })

  app.onError((error, c) => {
    console.error('[server]', error)
    return c.json({
      error: {
        code: 'INTERNAL_ERROR',
        message: '服务端出现异常。',
      },
    }, 500)
  })

  return app
}
