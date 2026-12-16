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
import { createProactiveRoute } from './routes/proactive'
import { createModelRoute } from './routes/model'
import { CHARACTER_HEADER, resolveRequestRuntime } from './runtime'

import type { AppEnv, CharacterHubLike } from './runtime'

export const ACCESS_TOKEN_HEADER = 'X-Aigirl-Access-Token'

function tokenMatches(actual: string | undefined, expected: string): boolean {
  if (!actual || actual.length !== expected.length)
    return false
  let difference = 0
  for (let index = 0; index < expected.length; index += 1)
    difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index)
  return difference === 0
}

export function createApp(input: {
  hub: CharacterHubLike
  accessToken?: string | undefined
}) {
  const app = new Hono<AppEnv>()

  app.use('*', logger())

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
    allowHeaders: ['Content-Type', CHARACTER_HEADER, ACCESS_TOKEN_HEADER, 'Authorization'],
  }))

  /*
   * Optional API passphrase. CORS preflight carries no credentials and must
   * pass so the browser can make the real request; every actual API request
   * needs the token in a header (never the URL, where it would land in logs).
   */
  if (input.accessToken) {
    const expected = input.accessToken
    app.use('/api/*', async (c, next) => {
      if (c.req.method === 'OPTIONS') {
        await next()
        return
      }
      const authorization = c.req.header('Authorization')
      const bearer = authorization?.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length)
        : undefined
      const supplied = c.req.header(ACCESS_TOKEN_HEADER) ?? bearer
      if (!tokenMatches(supplied, expected)) {
        return c.json({
          error: {
            code: 'ACCESS_TOKEN_REQUIRED',
            message: '需要访问口令。请在设置里填写服务端 ACCESS_TOKEN。',
          },
        }, 401)
      }
      await next()
    })
  }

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

  app.route('/api/v1/characters', createCharacterListRoute(input.hub))
  app.route('/api/v1', createSystemRoute(input.hub))
  app.route('/api/v1/memory', createMemoryRoute())
  app.route('/api/v1/relationship', createRelationshipRoute())
  app.route('/api/v1/compact', createCompactRoute())
  app.route('/api/v1/conversation', createConversationRoute())
  app.route('/api/v1/life', createLifeRoute())
  app.route('/api/v1/proactive', createProactiveRoute())
  app.route('/api/v1/model', createModelRoute())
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
