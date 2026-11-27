import type { ChatHistoryMessage, ConversationContext } from './types'

/**
 * Stable key for a message in a request payload.
 *
 * Ids are preferred; messages without one fall back to position + metadata so
 * coverage can still be tracked within a single payload.
 */
export function getMessageKey(message: ChatHistoryMessage, index: number): string {
  return message.id ?? `${index}:${message.role}:${message.createdAt ?? 0}`
}

/**
 * Hard ceiling for persisted covered ids. The client keeps at most 300 messages
 * in its payload, so after pruning by presence this cap is only a safety net.
 */
export const MAX_COVERED_MESSAGE_IDS = 500

/**
 * Keeps only covered ids that still exist in the current message window.
 *
 * Covered ids are persisted in the browser indefinitely, while the message
 * payload is trimmed to the last N messages. Without pruning the list grows
 * until request validation rejects it and every chat request fails. Ids for
 * messages that already left the payload are safe to drop: the rolling summary
 * carries their content.
 */
export function pruneCoveredMessageIds(
  coveredMessageIds: readonly string[],
  messages: readonly ChatHistoryMessage[],
): string[] {
  const present = new Set<string>()
  messages.forEach((message, index) => {
    present.add(getMessageKey(message, index))
  })

  const seen = new Set<string>()
  const kept: string[] = []
  for (const id of coveredMessageIds) {
    if (!present.has(id) || seen.has(id))
      continue
    seen.add(id)
    kept.push(id)
  }

  return kept.length > MAX_COVERED_MESSAGE_IDS
    ? kept.slice(-MAX_COVERED_MESSAGE_IDS)
    : kept
}

/**
 * Returns a context whose covered ids all belong to the current message window.
 *
 * The same object is returned when nothing needs pruning, so callers can cheaply
 * compare identity to decide whether to persist the result. A missing context
 * stays missing and always comes back as `undefined`.
 */
export function pruneContext<T extends ConversationContext>(
  context: T | null | undefined,
  messages: readonly ChatHistoryMessage[],
): T | undefined {
  if (!context)
    return undefined

  const coveredMessageIds = pruneCoveredMessageIds(context.coveredMessageIds, messages)
  if (coveredMessageIds.length === context.coveredMessageIds.length)
    return context

  return {
    ...context,
    coveredMessageIds,
  }
}
