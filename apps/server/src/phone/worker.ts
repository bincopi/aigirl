/**
 * The phone's server entry: the same Hono app the desktop runs, inside a Web
 * Worker, over OPFS instead of a file.
 *
 * Nothing in `app.ts` knows it is being embedded. The Worker rebuilds each
 * request the main thread hands it, calls `app.fetch`, and streams the response
 * back chunk by chunk. Two findings from the on-device probe shape this file:
 *
 * 1. A `Request` cannot be structured-cloned into a Worker (`DataCloneError`),
 *    so the main thread sends method/url/headers/body and this side rebuilds it.
 * 2. Hono's `streamSSE` does not listen to the request signal; `onAbort` only
 *    fires when the response body is cancelled. So an abort both aborts the
 *    signal (which the chat route polls) and cancels the reader (which fires
 *    `onAbort`).
 */

import { OpfsAttachmentStore } from '../attachments/opfs'
import { openOpfsDatabase } from '../db/wasm'
import { bootPhone } from './app'
import { parseAppConfig } from '../config'
import { loadBundledLocalCards } from './local-cards'
import { phoneSpeechProviders } from '../speech/phone'

import type { SqliteWasmModule } from '../db/wasm'

// This file is only ever loaded as a Worker, where `self` is the global scope.
// Declared locally because the server tsconfig loads DOM types, not the
// WebWorker ones; importing those would give every other file a second `fetch`.
interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void
  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void
  onmessage: ((event: MessageEvent<unknown>) => void) | null
}

const scope = globalThis as unknown as WorkerScope

interface RequestMessage {
  type: 'request'
  id: number
  method: string
  url: string
  headers: [string, string][]
  body: ArrayBuffer | null
}

interface InitMessage {
  type: 'init'
  settings: Record<string, string | undefined>
}

interface AbortMessage {
  type: 'abort'
  id: number
}

type Incoming = RequestMessage | InitMessage | AbortMessage

const controllers = new Map<number, AbortController>()
const readers = new Map<number, ReadableStreamDefaultReader<Uint8Array>>()

function reply(message: unknown, transfer?: Transferable[]) {
  scope.postMessage(message, transfer ?? [])
}

function log(message: string) {
  reply({ type: 'log', message })
}

/*
 * Settings come from the page, which is where the user edits them. Until the
 * page sends them, no request can run.
 */
let app: ReturnType<typeof bootPhone>['app'] | null = null

/*
 * sqlite-wasm starts a helper worker from `new URL('sqlite3-opfs-async-proxy.js',
 * import.meta.url)` and keeps a `SharedArrayBuffer` view in sync with it through
 * `Atomics.wait`. The bundler rewrites that URL to `/assets/...`, so the helper
 * loads; nothing here needs to change it.
 */

async function boot(message: InitMessage) {
  const settings = message.settings ?? {}
  // Bundled, not posted: the cards contain functions, which cannot be cloned
  // across the thread boundary.
  const localCards = loadBundledLocalCards()
  // Dynamic on purpose: the 860 KB WebAssembly module is not needed to boot the
  // Worker harness, only to open the database, and importing it lazily keeps
  // the import graph honest about what the Worker really pulls in.
  const { default: sqlite3InitModule } = await import('@sqlite.org/sqlite-wasm')
  const sqlite3 = await sqlite3InitModule() as unknown as SqliteWasmModule
  const database = await openOpfsDatabase(sqlite3, '/memory.db')
  const booted = bootPhone({
    database,
    settings,
    // The phone has one database in OPFS and no legacy JSON migration.
    attachmentStore: new OpfsAttachmentStore(),
    speechProviders: phoneSpeechProviders({ ...parseAppConfig(settings) }),
    // `loadBundledLocalCards()` returns `{ characters, presets }`; `bootPhone`
    // expects the names of its own options. Spreading the object straight in
    // silently dropped both, which is why a build with 林晓 bundled served
    // only 麻衣.
    localCharacters: localCards.characters,
    localPresets: localCards.presets,
  })
  app = booted.app
  log(`booted: character=${booted.hub.defaultCharacter.id} model=${booted.config.openaiModel}`)
}

const appReady = new Promise<void>((resolve, reject) => {
  const onInit = (event: MessageEvent<unknown>) => {
    const message = event.data as Incoming | undefined
    if (message?.type !== 'init')
      return
    scope.removeEventListener('message', onInit)
    boot(message).then(resolve, reject)
  }
  scope.addEventListener('message', onInit)
})

async function handle(message: RequestMessage) {
  await appReady
  if (!app)
    throw new Error('worker not booted')
  const controller = new AbortController()
  controllers.set(message.id, controller)
  try {
    const response = await app.fetch(new Request(message.url, {
      method: message.method,
      headers: message.headers,
      ...(message.body ? { body: message.body } : {}),
      signal: controller.signal,
    }))
    reply({
      type: 'response',
      id: message.id,
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers],
    })
    if (!response.body) {
      reply({ type: 'end', id: message.id })
      return
    }
    const reader = response.body.getReader()
    readers.set(message.id, reader)
    for (;;) {
      const { done, value } = await reader.read()
      if (done)
        break
      // The chunk's buffer is transferred, so it is not copied across threads.
      reply({ type: 'chunk', id: message.id, chunk: value }, [value.buffer])
    }
    reply({ type: 'end', id: message.id })
  }
  finally {
    controllers.delete(message.id)
    readers.delete(message.id)
  }
}

scope.onmessage = async (event: MessageEvent<unknown>) => {
  const message = event.data as Incoming | undefined
  if (message?.type === 'abort') {
    controllers.get(message.id)?.abort()
    void readers.get(message.id)?.cancel().catch(() => {})
    return
  }
  if (message?.type !== 'request')
    return
  try {
    await handle(message)
  }
  catch (error) {
    reply({ type: 'failure', id: message.id, message: String(error) })
  }
}
