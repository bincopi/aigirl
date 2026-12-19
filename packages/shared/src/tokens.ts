const CJK_REGEX = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g

/**
 * Conservative provider-independent token estimate.
 *
 * CJK text counts near one token per character; other text uses roughly one
 * token per 3.5 characters. This is intentionally a budgeting estimate, not a
 * tokenizer replacement.
 */
export function estimateTokens(text: string): number {
  if (!text)
    return 0

  const cjkCount = text.match(CJK_REGEX)?.length ?? 0
  const otherLength = text.replace(CJK_REGEX, '').length
  return Math.ceil(cjkCount * 1.05 + otherLength / 3.5)
}

export function estimateMessageTokens(
  message: { content: string },
  overheadTokens = 4,
): number {
  return estimateTokens(message.content) + overheadTokens
}

export function estimateMessagesTokens(
  messages: ReadonlyArray<{ content: string }>,
  overheadTokens = 0,
): number {
  return messages.reduce(
    (total, message) => total + estimateMessageTokens(message),
    overheadTokens,
  )
}

/** Extra tokens each timestamped history line costs (`[11/27 07:58] `). */
export const TIMESTAMP_TOKEN_OVERHEAD = 6

/**
 * Headroom for request framing, tool schemas and provider-side tokens that are
 * not visible in our own text (role markers, tool definitions).
 */
export const REQUEST_OVERHEAD_TOKENS = 350

/**
 * Single source of truth for what a model request will cost.
 *
 * Pre-flight budget checks and post-compaction re-checks must both use this,
 * otherwise one path under-counts and lets an over-budget request through.
 */
/** Rough schema cost: read-only memory tools vs full write tools. */
export function estimateToolSchemaTokens(mode: 'none' | 'read' | 'write'): number {
  return mode === 'write' ? 900 : mode === 'read' ? 320 : 0
}

export function estimateRequestTokens(input: {
  systemPrompt: string
  messages: ReadonlyArray<{ content: string, createdAt?: number | undefined }>
  toolMode?: 'none' | 'read' | 'write' | undefined
}): number {
  const timestamped = input.messages.reduce(
    (total, message) => total + (message.createdAt ? TIMESTAMP_TOKEN_OVERHEAD : 0),
    0,
  )
  return estimateTokens(input.systemPrompt)
    + estimateMessagesTokens(input.messages)
    + timestamped
    + REQUEST_OVERHEAD_TOKENS
    + estimateToolSchemaTokens(input.toolMode ?? 'none')
}
