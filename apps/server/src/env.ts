/**
 * Node-only settings and the `.env` file.
 *
 * Everything that changes how the app behaves now lives in `config.ts`, which
 * knows nothing about `process` and is shared with the phone entry. This file
 * is the desktop shell around it: it loads `.env`, validates the two things the
 * HTTP server itself needs (port, host, static directory), and hands the rest
 * to `parseAppConfig`.
 */

import dotenv from 'dotenv'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

import { assertAccessTokenForHost, parseAppConfig } from './config'

import type { AppConfig } from './config'

dotenv.config({
  path: fileURLToPath(new URL('../../../.env', import.meta.url)),
})

const shellSchema = z.object({
  OPENAI_PROXY_URL: z.string().trim().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  // Loopback by default. A non-loopback bind also requires ACCESS_TOKEN,
  // checked below, because the API can clear memory and spend model quota.
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  // Optional extra dir with a built SPA. The server also serves apps/web/dist
  // when it exists, because on a phone the page has to come from the same
  // origin as /api to work without CORS.
  WEB_DIST_DIR: z.string().trim().optional().transform(value => value || undefined),
})

const shell = shellSchema.parse(process.env)

/** Settings that belong to the HTTP server, not to the app's behaviour. */
export interface ServerShell {
  readonly proxyUrl: string | undefined
  readonly port: number
  readonly host: string
  readonly webDistDir: string | undefined
}

export const env: AppConfig & ServerShell = {
  ...parseAppConfig(process.env),
  proxyUrl: shell.OPENAI_PROXY_URL,
  port: shell.PORT,
  host: shell.HOST,
  webDistDir: shell.WEB_DIST_DIR,
}

assertAccessTokenForHost(env.host, env.accessToken)
