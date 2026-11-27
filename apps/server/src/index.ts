import { serve } from '@hono/node-server'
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

const app = createApp({
  runtime,
  memoryStore,
  compactor,
  conversationStore,
  memoryExtractor,
  relationshipStore,
  lifeEngine,
})

serve({
  fetch: app.fetch,
  port: env.PORT,
  hostname: env.HOST,
}, (info) => {
  console.log(`Aigirl server listening on http://${env.HOST === '127.0.0.1' ? 'localhost' : env.HOST}:${info.port}`)
  console.log(env.OPENAI_API_KEY ? `Model: ${env.OPENAI_MODEL}` : 'Model: not configured (set OPENAI_API_KEY in .env)')
  console.log('Memory store: data/memory.db')
})
