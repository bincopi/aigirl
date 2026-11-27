/**
 * Chat replies should not contain blank lines. Keep at most one line break
 * between sentences, and trim outer whitespace.
 */
export function normalizeChatText(text: string): string {
  return text
    .replaceAll('\r\n', '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .replace(/^\n+|\n+$/g, '')
    .trim()
}

const CHAT_TIME_PREFIX = /(^|\n)\s*(?:\[\s*(?:\d{1,2}\/\d{1,2}|\d{1,2}月\d{1,2}日)[^\]\n]*\d{1,2}:\d{2}\s*\]\s*)+/g

/**
 * Removes model-echoed message timestamps from the start of a reply line.
 * Timestamps are input metadata and must never become visible chat content.
 */
export function stripChatTimePrefixes(text: string): string {
  return text.replace(CHAT_TIME_PREFIX, '$1')
}

export function normalizeAssistantText(text: string): string {
  return normalizeChatText(stripChatTimePrefixes(text))
}
