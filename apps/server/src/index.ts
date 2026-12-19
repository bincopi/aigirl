import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { createApp } from './app'
import { AttachmentStore } from './attachments/store'
import { loadLocalCharacters } from './character/local'
import { loadLocalLifePresets } from './character/local-presets'
import { createOpenAICompatibleClient } from './chat/client'
import { createProxyFetch } from './chat/proxy'
import { openDatabase } from './db/database'
import { env } from './env'
import { CharacterHub } from './runtime'
import { desktopSpeechProviders } from './speech/desktop'

const database = openDatabase(fileURLToPath(new URL('../../../data/memory.db', import.meta.url)))

/*
 * One hub, one database, one model client; a per-character runtime is built on
 * first use and cached. The character is chosen per request by the page (see
 * `app.ts`), so switching does not restart the server and two tabs can talk to
 * two different people.
 */
/*
 * Local cards live in git-ignored files (see `character/local.ts`), so this
 * step is what makes them available without putting them in the repository.
 */
const [localCharacters, localPresets] = await Promise.all([
  loadLocalCharacters(),
  loadLocalLifePresets(),
])

/*
 * The HTTP proxy is a desktop-only convenience: the phone has no undici
 * dispatcher, so `chat/proxy.ts` is imported here and nowhere else, and the
 * browser bundle never sees it.
 */
const proxyUrl = env.proxyUrl?.trim()
const client = createOpenAICompatibleClient({
  apiKey: env.openaiApiKey,
  baseURL: env.openaiBaseUrl,
  ...(proxyUrl ? { fetchImpl: createProxyFetch(proxyUrl) } : {}),
})

const hub = new CharacterHub({
  database,
  config: env,
  attachmentStore: new AttachmentStore(fileURLToPath(new URL('../../../data/attachments', import.meta.url))),
  ...(client ? { client } : {}),
  speechProviders: desktopSpeechProviders(env),
  legacyJsonPath: fileURLToPath(new URL('../../../data/memory.json', import.meta.url)),
  localCharacters,
  localPresets,
})

const app = createApp({ hub, accessToken: env.accessToken })

/*
 * Serve the built single-page app from the same origin as the API.
 *
 * On a phone this is not a nicety: the page and `/api` have to share one
 * origin or every fetch needs CORS and a separately configured API base URL,
 * and the Live2D assets under `/live2d` have to come from the same host anyway.
 * In development Vite runs on 5173 and proxies to this server, so this branch
 * only matters once `npm run build` has produced a dist.
 */
const webDist = env.webDistDir
  ?? fileURLToPath(new URL('../../web/dist', import.meta.url))
if (existsSync(webDist)) {
  app.use('/live2d/*', serveStatic({ root: webDist }))
  app.use('/models/*', serveStatic({ root: webDist }))
  app.use('/assets/*', serveStatic({ root: webDist }))
  // Everything that is not an API call resolves to the SPA entry point, so a
  // deep link (or a reload on one) renders the app instead of a 404. Asset
  // directories are excluded: a missing model must 404, not turn into an HTML
  // page, or the picker's HEAD probe reads "present" for every absent model.
  app.get('*', async (c, next) => {
    if (c.req.path.startsWith('/api/'))
      return next()
    if (c.req.path.startsWith('/live2d/') || c.req.path.startsWith('/models/') || c.req.path.startsWith('/assets/'))
      return c.text('Not found', 404)
    return serveStatic({ root: webDist, path: 'index.html' })(c, next)
  })
}
else {
  console.log('Web build not found; run `npm run build` to serve the app from this server.')
}

serve({
  fetch: app.fetch,
  port: env.port,
  hostname: env.host,
}, (info) => {
  console.log(`Aigirl server listening on http://${env.host === '127.0.0.1' ? 'localhost' : env.host}:${info.port}`)
  console.log(env.openaiApiKey ? `Model: ${env.openaiModel}` : 'Model: not configured (set OPENAI_API_KEY in .env)')
  console.log('Memory store: data/memory.db')
  const defaultRuntime = hub.resolve(hub.defaultCharacter.id)
  const speechInfo = defaultRuntime.speech.active
  const speechState = speechInfo.available
    ? `${speechInfo.id} / ${defaultRuntime.speech.defaultVoice}`
    : `unavailable (${speechInfo.unavailableReason ?? 'no provider'})`
  console.log(`Default character: ${hub.defaultCharacter.name} (${hub.defaultCharacter.id})`)
  if (localCharacters.length > 0)
    console.log(`Local characters: ${localCharacters.map(character => character.name).join(', ')}`)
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
    hub.close()
    process.exit(0)
  })
}
