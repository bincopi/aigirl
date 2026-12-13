/**
 * The phone shell's Hono app, inside a Web Worker.
 *
 * The desktop entry (`index.ts`) cannot run here: it imports `@hono/node-server`,
 * `node:fs` and the static-file middleware. What it does with those has a
 * portable half and an entry-specific half:
 *
 * - portable, built here: `createApp`, `CharacterHub`, the OPFS database,
 *   settings parsing, the attachment store;
 * - entry-specific, left to the caller: how the request arrives, how the
 *   response leaves, and what speech providers exist.
 *
 * Taking those as inputs instead of importing them at the top keeps the whole
 * file testable under Node with a fake backend — and keeps `node:fs` and
 * `msedge-tts` out of the Worker bundle.
 */

import { createApp } from '../app'
import { createOpenAICompatibleClient } from '../chat/client'
import { parseAppConfig } from '../config'
import { CharacterHub } from '../runtime'
import { providerFetch } from './provider-fetch'

import type { AttachmentStoreLike } from '../attachments/types'
import type { CharacterCard, LifePreset, LifeTemplateSet } from '@aigirl/shared'
import type { AppConfig } from '../config'
import type { SqlDatabase } from '../db/types'
import type { AppRuntime } from '../runtime'
import type { SpeechSynthesizer } from '../speech/types'

export interface PhoneBootOptions {
  /** The OPFS-backed database. */
  database: SqlDatabase
  /** Raw settings, in the same names `.env` uses. */
  settings: Record<string, string | undefined>
  /** Files for the phone: OPFS instead of `data/attachments`. */
  attachmentStore: AttachmentStoreLike
  /** Speech providers for the phone. Empty means "browser voice only". */
  speechProviders?: readonly SpeechSynthesizer[] | undefined
  /** Local cards bundled into the APK at build time. */
  localCharacters?: readonly CharacterCard[] | undefined
  localPresets?: Partial<Record<LifePreset, LifeTemplateSet>> | undefined
}

/**
 * Build the app the Worker serves.
 *
 * Returned with the hub so the caller can close sockets when the page is torn
 * down, and with the resolved runtime so a health check can be made before the
 * first request arrives.
 */
export function bootPhone(options: PhoneBootOptions): {
  app: ReturnType<typeof createApp>
  hub: CharacterHub
  config: AppConfig
  runtime: AppRuntime
} {
  const config = parseAppConfig(options.settings)
  /*
   * The model client has to go through `providerFetch`, not the plain global:
   * the SDK's telemetry headers are non-simple and turn every chat request
   * into a CORS preflight the provider refuses. See `provider-fetch.ts`.
   * Built here rather than in `CharacterHub` because only the phone entry
   * needs the header stripping; the laptop's client stays untouched.
   */
  const client = createOpenAICompatibleClient({
    apiKey: config.openaiApiKey,
    baseURL: config.openaiBaseUrl,
    fetchImpl: providerFetch,
  })
  const hub = new CharacterHub({
    database: options.database,
    config,
    attachmentStore: options.attachmentStore,
    ...(client ? { client } : {}),
    speechProviders: options.speechProviders ?? [],
    ...(options.localCharacters ? { localCharacters: options.localCharacters } : {}),
    ...(options.localPresets ? { localPresets: options.localPresets } : {}),
  })
  return {
    app: createApp({ hub }),
    hub,
    config,
    runtime: hub.resolve(hub.defaultCharacter.id),
  }
}
