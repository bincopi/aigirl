import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { createApp } from './app'
import { character } from './character'
import { createOpenAICompatibleClient } from './chat/client'
import { OpenAICompatibleRuntime } from './chat/openai'
import { OpenAIContextCompactor } from './context/compactor'
import { SqliteConversationStore } from './conversation/sqlite-store'
import { openDatabase } from './db/database'
import { env } from './env'
import { MemoryExtractor } from './memory/extractor'
import { SqliteMemoryStore } from './memory/sqlite-store'
import { SqliteRelationshipStore } from './relationship/sqlite-store'
import { LifeEngine } from './life/engine'
import { SpeechService } from './speech/service'

const database = openDatabase(fileURLToPath(new URL('../../../data/memory.db', import.meta.url)))
const memoryStore = new SqliteMemoryStore(database, {
  legacyJsonPath: fileURLToPath(new URL('../../../data/memory.json', import.meta.url)),
})
const conversationStore = new SqliteConversationStore(database)
const relationshipStore = new SqliteRelationshipStore(database)
const lifeEngine = new LifeEngine(database, character.id)

const modelClient = createOpenAICompatibleClient({
  apiKey: env.OPENAI_API_KEY,
  baseURL: env.OPENAI_BASE_URL,
  ...(env.OPENAI_PROXY_URL?.trim() ? { proxyUrl: env.OPENAI_PROXY_URL.trim() } : {}),
})

const runtime = new OpenAICompatibleRuntime({
  client: modelClient,
  defaultModel: env.OPENAI_MODEL,
  memoryStore,
  memoryToolsEnabled: env.ENABLE_MEMORY_TOOLS,
  baseURL: env.OPENAI_BASE_URL,
})

const compactor = new OpenAIContextCompactor({
  client: modelClient,
  defaultModel: env.OPENAI_MODEL,
  summaryModel: env.SUMMARY_MODEL,
  memoryStore,
  autoCompact: env.AUTO_COMPACT,
  budgetTokens: env.CONTEXT_BUDGET_TOKENS,
  targetTokens: env.CONTEXT_TARGET_TOKENS,
  keepRecentMessages: env.KEEP_RECENT_MESSAGES,
  summaryMaxTokens: env.SUMMARY_MAX_TOKENS,
})

const memoryExtractor = new MemoryExtractor({
  client: modelClient,
  model: env.MEMORY_EXTRACTION_MODEL || env.OPENAI_MODEL,
  memoryStore,
  enabled: env.MEMORY_EXTRACTION_ENABLED,
  maxCandidates: env.MEMORY_EXTRACTION_MAX_CANDIDATES,
  relationshipStore,
  characterId: 'mai',
})

const speech = new SpeechService({
  provider: env.TTS_PROVIDER,
  defaultVoice: env.TTS_VOICE,
  defaultStyle: env.TTS_STYLE,
  azureKey: env.AZURE_SPEECH_KEY,
  azureRegion: env.AZURE_SPEECH_REGION,
})

const app = createApp({
  runtime,
  memoryStore,
  compactor,
  conversationStore,
  memoryExtractor,
  relationshipStore,
  speech,
  lifeEngine,
})

/*
 * Serve the built single-page app from the same origin as the API.
 *
 * On a phone this is not a nicety: the page and `/api` have to share an
 * origin or every fetch needs CORS and a separately configured API base URL,
 * and the Live2D assets under `/live2d` have to come from the same host anyway.
 * In development Vite runs on 5173 and proxies to this server, so this branch
 * only matters once `npm run build` has produced a dist.
 */
const webDist = env.WEB_DIST_DIR
  ?? fileURLToPath(new URL('../../web/dist', import.meta.url))
if (existsSync(webDist)) {
  app.use('/live2d/*', serveStatic({ root: webDist }))
  app.use('/models/*', serveStatic({ root: webDist }))
  app.use('/assets/*', serveStatic({ root: webDist }))
  // Everything that is not an API call resolves to the SPA entry point, so a
  // deep link (or a reload on one) renders the app instead of a 404. Unknown
  // `/api` paths fall through to the JSON 404 handler instead of HTML.
  app.get('*', async (c, next) => {
    if (c.req.path.startsWith('/api/'))
      return next()
    return serveStatic({ root: webDist, path: 'index.html' })(c, next)
  })
}
else {
  console.log('Web build not found; run `npm run build` to serve the app from this server.')
}

serve({
  fetch: app.fetch,
  port: env.PORT,
  hostname: env.HOST,
}, (info) => {
  console.log(`Aigirl server listening on http://${env.HOST === '127.0.0.1' ? 'localhost' : env.HOST}:${info.port}`)
  console.log(env.OPENAI_API_KEY ? `Model: ${env.OPENAI_MODEL}` : 'Model: not configured (set OPENAI_API_KEY in .env)')
  console.log('Memory store: data/memory.db')
  const speechInfo = speech.active
  const speechState = speechInfo.available
    ? `${speechInfo.id} / ${speech.defaultVoice}`
    : `unavailable (${speechInfo.unavailableReason ?? 'no provider'})`
  console.log(`Speech: ${speechState}`)
  if (existsSync(webDist))
    console.log(`Web: ${webDist}`)
})

/*
 * Close the Edge sockets before exiting.
 *
 * Node would exit with live WebSocket handles, printing a warning and taking a
 * moment; the speech module also owns a timer. Both are cheap to clean up and
 * make restarts during development quiet.
 */
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    speech.close()
    process.exit(0)
  })
}
