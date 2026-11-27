import type { RelationshipShift } from './sqlite-store'

const DAY_MS = 86_400_000

/**
 * Time buckets, worded the way a person would refer to them.
 *
 * The goal is that the model reads "昨天" / "前几天" and naturally produces
 * continuity, instead of repeating a timestamp it was handed.
 */
function whenLabel(occurredAt: number, now: number): string {
  const hours = Math.max(0, now - occurredAt) / 3_600_000
  if (hours < 1)
    return '刚刚'
  if (hours < 12)
    return '今天早些时候'
  const days = Math.floor(hours / 24)
  if (days < 1)
    return '今天'
  if (days === 1)
    return '昨天'
  if (days === 2)
    return '前天'
  if (days <= 7)
    return '前几天'
  return '上周'
}

/**
 * How a shift feels from her side, not what number it moved.
 *
 * Deliberately vague on magnitude: a +1 and a +2 should not read as different
 * "scores", just as a warm moment or a warmer one.
 */
function toneOf(delta: number): string {
  if (delta >= 3)
    return '有一刻靠得更近'
  if (delta > 0)
    return '关系缓和了一点'
  if (delta <= -3)
    return '受了点伤'
  return '有一点小小的不愉快'
}

/**
 * Keep only the first clause of the extractor's reason.
 *
 * The extractor is told to write one sentence, but its sentences are often
 * three clauses long ("……，主动结束了小误会，互动轻松亲近"). Quoting that
 * whole thing makes the note read like a report instead of a memory.
 */
function causeOf(reason: string): string {
  const cleaned = reason.replace(/[。；;]+$/, '').trim()
  if (!cleaned)
    return ''
  const clause = cleaned.split(/[，,、]/)[0]?.trim() ?? ''
  return clause.length >= 4 ? clause.slice(0, 30) : cleaned.slice(0, 30)
}

/**
 * Compose an internal note about the recent history between them.
 *
 * Rules that matter for this project:
 * - The model must treat it as atmosphere, never recite it.
 * - No numbers, no "好感度", no reasons echoed verbatim.
 * - Recent negative shifts weigh more, because a fresh breach is what a person
 *   would actually be carrying.
 */
export function formatRelationshipShifts(input: {
  shifts: RelationshipShift[]
  now?: number | undefined
}): string {
  const now = input.now ?? Date.now()
  const seen = new Set<string>()
  // Keep the newest occurrence of each repeated moment, then read oldest first
  // so the note trails toward the present.
  const shifts = input.shifts
    .filter(shift => shift.delta !== 0)
    .slice(0, 6)
    .filter((shift) => {
      const key = `${shift.delta > 0 ? 'up' : 'down'}|${shift.reason.trim()}`
      if (seen.has(key))
        return false
      seen.add(key)
      return true
    })
    .reverse()
  if (shifts.length === 0)
    return ''

  const lines = shifts.map((shift) => {
    const when = whenLabel(shift.occurredAt, now)
    const tone = toneOf(shift.delta)
    // Let the reason color the line rather than be quoted in full.
    const cause = causeOf(shift.reason)
    return cause
      ? `- ${when}，因为${cause}，${tone}。`
      : `- ${when}，${tone}。`
  })

  const hasRecentNegative = shifts.some(shift => (
    shift.delta < 0 && now - shift.occurredAt < 2 * DAY_MS
  ))

  return [
    '最近你们之间的变化（只是氛围，不要复述，也不要提分数）：',
    ...lines,
    hasRecentNegative
      ? '- 最近那次不愉快还没完全过去：语气可以稍微收着，别装作什么都没发生，也别借机翻旧账。'
      : '- 这些已经在日常里消化了，不要主动提起，只在自然的时候让语气承接。',
  ].join('\n')
}
