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
