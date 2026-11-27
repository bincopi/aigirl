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
})

export const env = envSchema.parse(process.env)
