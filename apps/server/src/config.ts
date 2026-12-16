/**
 * What the app needs to know, independent of where it runs.
 *
 * The server used to read `process.env` through a module-level `env` export.
 * That is fine on a laptop and impossible in a Web Worker, so the hub and the
 * routes receive this object instead: the Node entry builds it from `.env`, a
 * phone entry will build it from its own settings. Nothing below this file
 * touches `process` or `dotenv`.
 *
 * Storage paths, HTTP port, host, proxy and the static directory are entry-point
 * concerns and stay in `env.ts` (Node) or the phone entry.
 */

import { z } from 'zod'

const configSchema = z.object({
  OPENAI_API_KEY: z.string().trim().optional(),
  OPENAI_BASE_URL: z.string().trim().url().default('https://api.openai.com/v1'),
  OPENAI_MODEL: z.string().trim().min(1).default('gpt-4o-mini'),
  FALLBACK_MODEL: z.string().trim().optional().transform(value => value || undefined),
  // Which character card this process runs. Memory, relationship, life and
  // conversation rows are keyed by character id, so switching keeps the old
  // character's data intact and simply loads the other one.
  CHARACTER_ID: z.string().trim().min(1).default('mai'),
  // Optional passphrase for the HTTP API. Required by the desktop entry when
  // HOST is not loopback; the phone's in-app Worker does not expose a socket.
  ACCESS_TOKEN: z.string().trim().min(8).optional().transform(value => value || undefined),
  ENABLE_MEMORY_TOOLS: z.string().trim().default('true').transform(value => value !== 'false'),
  AUTO_COMPACT: z.string().trim().default('true').transform(value => value !== 'false'),
  CONTEXT_BUDGET_TOKENS: z.coerce.number().int().min(1000).max(200000).default(12000),
  CONTEXT_TARGET_TOKENS: z.coerce.number().int().min(500).max(100000).default(7000),
  KEEP_RECENT_MESSAGES: z.coerce.number().int().min(2).max(80).default(24),
  SUMMARY_MAX_TOKENS: z.coerce.number().int().min(100).max(4000).default(450),
  SUMMARY_MODEL: z.string().trim().optional(),
  MEMORY_EXTRACTION_ENABLED: z.string().trim().default('true').transform(value => value !== 'false'),
  MEMORY_EXTRACTION_MODEL: z.string().trim().optional(),
  MEMORY_EXTRACTION_MAX_CANDIDATES: z.coerce.number().int().min(1).max(3).default(3),
  // Batch extraction: one model call per N turns (or after idle), instead of
  // a second call on every turn. Explicit “记住” still flushes immediately.
  MEMORY_EXTRACTION_BATCH_SIZE: z.coerce.number().int().min(1).max(20).default(5),
  MEMORY_EXTRACTION_IDLE_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
  MEMORY_TOKEN_BUDGET: z.coerce.number().int().min(100).max(4000).default(400),

  /*
   * Speech synthesis.
   *
   * Two providers share one route. Edge needs no account and is the default;
   * Azure is opted into by supplying a key and region. A key without a region
   * is a configuration mistake, so the schema rejects it rather than silently
   * falling back to Edge and leaving the user wondering where 晓颜 went.
   */
  TTS_PROVIDER: z.enum(['auto', 'edge', 'azure', 'http']).default('auto'),
  // A card may name its own default voice. Explicit TTS_VOICE always wins;
  // blank means "use the active character's voice".
  TTS_VOICE: z.string().trim().default(''),
  // Azure voice styles (e.g. "gentle", "affectionate") only apply to voices
  // that advertise them; blank means plain synthesis.
  TTS_STYLE: z.string().trim().default(''),
  // An empty value must read as "not configured", not as "".
  AZURE_SPEECH_KEY: z.string().trim().optional().transform(value => value || undefined),
  AZURE_SPEECH_REGION: z.string().trim().optional().transform(value => value || undefined),

  /*
   * A third-party HTTP provider following OpenAI's `/audio/speech`, and the
   * only one a phone build can use: it is plain fetch inside the Worker.
   * All four are optional; leaving them blank simply means "no server speech".
   */
  TTS_HTTP_URL: z.string().trim().optional().transform(value => value || undefined),
  TTS_HTTP_KEY: z.string().trim().optional().transform(value => value || undefined),
  TTS_HTTP_MODEL: z.string().trim().optional().transform(value => value || undefined),
  // Comma-separated voice ids the endpoint accepts, e.g. alloy,nova.
  TTS_HTTP_VOICES: z.string().trim().optional().transform(value => value || undefined),
}).superRefine((value, ctx) => {
  if (value.AZURE_SPEECH_KEY && !value.AZURE_SPEECH_REGION) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['AZURE_SPEECH_REGION'],
      message: 'AZURE_SPEECH_KEY 需要一个 AZURE_SPEECH_REGION（例如 eastasia）',
    })
  }
  if (value.TTS_PROVIDER === 'azure' && (!value.AZURE_SPEECH_KEY || !value.AZURE_SPEECH_REGION)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['TTS_PROVIDER'],
      message: 'TTS_PROVIDER=azure 需要同时设置 AZURE_SPEECH_KEY 和 AZURE_SPEECH_REGION',
    })
  }
  if (value.AZURE_SPEECH_REGION && !value.AZURE_SPEECH_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['AZURE_SPEECH_KEY'],
      message: 'AZURE_SPEECH_REGION 设置了但没有 AZURE_SPEECH_KEY',
    })
  }
})

/** Validated settings, in the names the rest of the app uses. */
export interface AppConfig {
  readonly openaiApiKey: string | undefined
  readonly openaiBaseUrl: string
  readonly openaiModel: string
  readonly fallbackModel: string | undefined
  readonly enableMemoryTools: boolean
  readonly autoCompact: boolean
  readonly contextBudgetTokens: number
  readonly contextTargetTokens: number
  readonly keepRecentMessages: number
  readonly summaryModel: string | undefined
  readonly summaryMaxTokens: number
  readonly memoryExtractionEnabled: boolean
  readonly memoryExtractionModel: string | undefined
  readonly memoryExtractionMaxCandidates: number
  readonly memoryExtractionBatchSize: number
  readonly memoryExtractionIdleMs: number
  readonly memoryTokenBudget: number
  readonly characterId: string
  readonly accessToken: string | undefined
  readonly ttsProvider: 'auto' | 'edge' | 'azure' | 'http'
  readonly ttsVoice: string
  readonly ttsStyle: string
  readonly azureSpeechKey: string | undefined
  readonly azureSpeechRegion: string | undefined
  /** OpenAI-compatible `/audio/speech` endpoint; the phone's only provider. */
  readonly ttsHttpUrl: string | undefined
  readonly ttsHttpKey: string | undefined
  readonly ttsHttpModel: string | undefined
  readonly ttsHttpVoices: string | undefined
}

/**
 * Validates a raw environment. Shared by the two entry points, so a bad value
 * fails the same way on a laptop and on a phone, with the same message.
 */
export function parseAppConfig(raw: Record<string, string | undefined>): AppConfig {
  const value = configSchema.parse(raw)
  return {
    openaiApiKey: value.OPENAI_API_KEY,
    openaiBaseUrl: value.OPENAI_BASE_URL,
    openaiModel: value.OPENAI_MODEL,
    fallbackModel: value.FALLBACK_MODEL,
    enableMemoryTools: value.ENABLE_MEMORY_TOOLS,
    autoCompact: value.AUTO_COMPACT,
    contextBudgetTokens: value.CONTEXT_BUDGET_TOKENS,
    contextTargetTokens: value.CONTEXT_TARGET_TOKENS,
    keepRecentMessages: value.KEEP_RECENT_MESSAGES,
    summaryModel: value.SUMMARY_MODEL,
    summaryMaxTokens: value.SUMMARY_MAX_TOKENS,
    memoryExtractionEnabled: value.MEMORY_EXTRACTION_ENABLED,
    memoryExtractionModel: value.MEMORY_EXTRACTION_MODEL,
    memoryExtractionMaxCandidates: value.MEMORY_EXTRACTION_MAX_CANDIDATES,
    memoryExtractionBatchSize: value.MEMORY_EXTRACTION_BATCH_SIZE,
    memoryExtractionIdleMs: value.MEMORY_EXTRACTION_IDLE_MS,
    memoryTokenBudget: value.MEMORY_TOKEN_BUDGET,
    characterId: value.CHARACTER_ID,
    accessToken: value.ACCESS_TOKEN,
    ttsProvider: value.TTS_PROVIDER,
    ttsVoice: value.TTS_VOICE,
    ttsStyle: value.TTS_STYLE,
    azureSpeechKey: value.AZURE_SPEECH_KEY,
    azureSpeechRegion: value.AZURE_SPEECH_REGION,
    ttsHttpUrl: value.TTS_HTTP_URL,
    ttsHttpKey: value.TTS_HTTP_KEY,
    ttsHttpModel: value.TTS_HTTP_MODEL,
    ttsHttpVoices: value.TTS_HTTP_VOICES,
  }
}


const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost'])

/**
 * The API can read and delete memory and spend model quota, so a non-loopback
 * bind without a passphrase is a configuration error, not a warning to scroll
 * past. A tunnel that terminates on loopback (for example Cloudflare Access)
 * remains usable without ACCESS_TOKEN because HOST stays loopback.
 */
export function assertAccessTokenForHost(host: string, accessToken: string | undefined): void {
  if (!LOOPBACK_HOSTS.has(host.trim().toLowerCase()) && !accessToken) {
    throw new Error(
      'HOST 不是本机地址时必须设置 ACCESS_TOKEN（至少 8 个字符），并在 App 的设置里填写同一口令。',
    )
  }
}
