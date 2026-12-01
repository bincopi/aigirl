import dotenv from 'dotenv'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

dotenv.config({
  path: fileURLToPath(new URL('../../../.env', import.meta.url)),
})

const envSchema = z.object({
  OPENAI_API_KEY: z.string().trim().optional(),
  OPENAI_BASE_URL: z.string().trim().url().default('https://api.openai.com/v1'),
  OPENAI_MODEL: z.string().trim().min(1).default('gpt-4o-mini'),
  OPENAI_PROXY_URL: z.string().trim().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  // Which character card this process runs (see packages/shared/src/character
  // for the list). Memory, relationship, life and conversation rows are all
  // keyed by character id, so switching here keeps the old character's data
  // intact and simply loads the other one.
  CHARACTER_ID: z.string().trim().min(1).default('mai'),
  // Loopback by default: the API has no auth and can clear memory, so it must
  // not be reachable from the local network unless explicitly opted in.
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  ENABLE_MEMORY_TOOLS: z.string().trim().default('true').transform(value => value !== 'false'),
  AUTO_COMPACT: z.string().trim().default('true').transform(value => value !== 'false'),
  CONTEXT_BUDGET_TOKENS: z.coerce.number().int().min(1000).max(200000).default(12000),
  CONTEXT_TARGET_TOKENS: z.coerce.number().int().min(500).max(100000).default(7000),
  KEEP_RECENT_MESSAGES: z.coerce.number().int().min(2).max(80).default(24),
  SUMMARY_MAX_TOKENS: z.coerce.number().int().min(100).max(4000).default(600),
  SUMMARY_MODEL: z.string().trim().optional(),
  MEMORY_EXTRACTION_ENABLED: z.string().trim().default('true').transform(value => value !== 'false'),
  MEMORY_EXTRACTION_MODEL: z.string().trim().optional(),
  MEMORY_EXTRACTION_MAX_CANDIDATES: z.coerce.number().int().min(1).max(3).default(3),

  /*
   * Speech synthesis.
   *
   * Two providers share one route. Edge needs no account and is the default;
   * Azure is opted into by supplying a key and region. A key without a region
   * is a configuration mistake, so the schema rejects it rather than silently
   * falling back to Edge and leaving the user wondering where 晓颜 went.
   */
  TTS_PROVIDER: z.enum(['auto', 'edge', 'azure']).default('auto'),
  // A card may name its own default voice. Explicit TTS_VOICE always wins;
  // blank means "use the active character's voice".
  TTS_VOICE: z.string().trim().default(''),
  // Azure voice styles (e.g. "gentle", "affectionate") only apply to voices
  // that advertise them; blank means plain synthesis.
  TTS_STYLE: z.string().trim().default(''),
  // An empty value in .env must read as "not configured", not as "".
  AZURE_SPEECH_KEY: z.string().trim().optional().transform(value => value || undefined),
  AZURE_SPEECH_REGION: z.string().trim().optional().transform(value => value || undefined),
  // Optional extra dir with a built SPA. The server also serves
  // apps/web/dist when it exists, because on a phone the page has to come from
  // the same origin as /api to work without CORS.
  WEB_DIST_DIR: z.string().trim().optional().transform(value => value || undefined),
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

export const env = envSchema.parse(process.env)
