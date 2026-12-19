import type { SqlDatabase } from './db/types'

export type ModelUsageKind = 'chat' | 'extraction' | 'compaction'

export interface ModelUsageRecord {
  kind: ModelUsageKind
  model: string
  promptTokens?: number | undefined
  completionTokens?: number | undefined
  totalTokens?: number | undefined
  cachedTokens?: number | undefined
  estimatedInputTokens?: number | undefined
  toolRounds?: number | undefined
}

export interface ModelUsageSummary {
  kind: string
  model: string
  calls: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  cachedTokens: number
  estimatedInputTokens: number
  toolRounds: number
}

/** Actual provider usage, per call kind. Stores numbers only, never content. */
export class ModelUsageStore {
  constructor(
    private readonly db: SqlDatabase,
    private readonly characterId: string,
  ) {}

  record(input: ModelUsageRecord): void {
    try {
      this.db.prepare(`
        INSERT INTO model_usage (
          id, character_id, kind, model, prompt_tokens, completion_tokens,
          total_tokens, cached_tokens, estimated_input_tokens, tool_rounds, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        crypto.randomUUID(),
        this.characterId,
        input.kind,
        input.model,
        input.promptTokens ?? null,
        input.completionTokens ?? null,
        input.totalTokens
          ?? ((input.promptTokens ?? 0) + (input.completionTokens ?? 0) || null),
        input.cachedTokens ?? null,
        input.estimatedInputTokens ?? null,
        input.toolRounds ?? 0,
        Date.now(),
      )
    }
    catch {
      // Usage accounting must never break a reply.
    }
  }

  summary(days = 30): ModelUsageSummary[] {
    const since = Date.now() - Math.max(1, days) * 86_400_000
    const rows = this.db.prepare(`
      SELECT kind, model, COUNT(*) AS calls,
        COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
        COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
        COALESCE(SUM(total_tokens), 0) AS total_tokens,
        COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
        COALESCE(SUM(estimated_input_tokens), 0) AS estimated_input_tokens,
        COALESCE(SUM(tool_rounds), 0) AS tool_rounds
      FROM model_usage
      WHERE character_id = ? AND created_at >= ?
      GROUP BY kind, model
      ORDER BY total_tokens DESC
    `).all(this.characterId, since) as Array<Record<string, unknown>>
    return rows.map(row => ({
      kind: String(row.kind),
      model: String(row.model),
      calls: Number(row.calls ?? 0),
      promptTokens: Number(row.prompt_tokens ?? 0),
      completionTokens: Number(row.completion_tokens ?? 0),
      totalTokens: Number(row.total_tokens ?? 0),
      cachedTokens: Number(row.cached_tokens ?? 0),
      estimatedInputTokens: Number(row.estimated_input_tokens ?? 0),
      toolRounds: Number(row.tool_rounds ?? 0),
    }))
  }
}

interface ProviderUsage {
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number }
  input_tokens?: number
  output_tokens?: number
}

export function usageFromProvider(value: unknown): {
  promptTokens?: number | undefined
  completionTokens?: number | undefined
  totalTokens?: number | undefined
  cachedTokens?: number | undefined
} {
  if (!value || typeof value !== 'object')
    return {}
  const usage = value as ProviderUsage
  return {
    promptTokens: usage.prompt_tokens ?? usage.input_tokens,
    completionTokens: usage.completion_tokens ?? usage.output_tokens,
    totalTokens: usage.total_tokens,
    cachedTokens: usage.prompt_tokens_details?.cached_tokens,
  }
}
