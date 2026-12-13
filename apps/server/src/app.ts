import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'

import { createAttachmentRoute } from './routes/attachments'
import { createBackupRoute } from './routes/backup'
import { createChatRoute } from './routes/chat'
import { createCharacterListRoute } from './routes/characters'
import { createCompactRoute } from './routes/compact'
import { createConversationRoute } from './routes/conversation'
import { createMemoryRoute } from './routes/memory'
import { createRelationshipRoute } from './routes/relationship'
import { createSpeechRoute } from './routes/speech'
import { createSystemRoute } from './routes/system'
import { createLifeRoute } from './routes/life'
import { CHARACTER_HEADER, resolveRequestRuntime } from './runtime'

import type { AppEnv, CharacterHubLike } from './runtime'

export function createApp(input: {
  hub: CharacterHubLike
}) {
  const app = new Hono<AppEnv>()

  app.use('*', logger())

  /*
   * Resolve which character a request is about before any route runs.
   *
   * The client sends `X-Character-Id` (the picker's selection). Resolving here,
   * once, means every route reads the same bundle from `c.get('runtime')` and
   * none of them can accidentally use another card's stores. Server-side
   * mutable "active character" would make two open tabs fight over one choice;
   * a per-request header does not.
   */
  app.use('/api/*', async (c, next) => {
    c.set('runtime', resolveRequestRuntime(input.hub, c.req.header(CHARACTER_HEADER)))
    await next()
  })

  /*
   * The page's own origin in development, plus the ones the Android shell
   * reports: Capacitor serves the bundled app from https://localhost (and
   * http://localhost / capacitor://localhost on older shells), so a request
   * from inside the APK arrives with an Origin the browser never sends.
   */
  const allowedOrigins = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'https://localhost',
    'http://localhost',
    'capacitor://localhost',
  ]

  app.use('/api/*', cors({
    origin: allowedOrigins,
    allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', CHARACTER_HEADER],
  }))

  app.route('/api/v1/characters', createCharacterListRoute(input.hub))
  app.route('/api/v1', createSystemRoute(input.hub))
  app.route('/api/v1/memory', createMemoryRoute())
  app.route('/api/v1/relationship', createRelationshipRoute())
  app.route('/api/v1/compact', createCompactRoute())
  app.route('/api/v1/conversation', createConversationRoute())
  app.route('/api/v1/life', createLifeRoute())
  app.route('/api/v1', createSpeechRoute())
  app.route('/api/v1/chat', createChatRoute())
  app.route('/api/v1/attachments', createAttachmentRoute())
  app.route('/api/v1/backup', createBackupRoute(input.hub))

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
