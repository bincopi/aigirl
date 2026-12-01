import type { QueuedShare } from './store'

import { dateKey, formatClock, relativeDayLabel } from './time'

/**
 * The line the app answers with when he writes while she is asleep.
 *
 * Deliberately not a model turn and not her voice: pretending to be her half
 * awake is worse than an honest "she's asleep, she'll see this in the morning".
 */
export function formatSleepReply(wakeAt: number | undefined, name = '麻衣'): string {
  if (!wakeAt)
    return `（${name}已经睡了。消息留着了，她醒来会看到。）`
  return `（${name}已经睡了，大概 ${formatClock(wakeAt)} 醒。消息留着了，她起来会看到。）`
}

/**
 * Compose the "things she could bring up" block for the prompt.
 *
 * The design constraint from docs/life-system.md: this is not a push and not a
 * scheduled model call. She only gets a short background list on her next visit
 * and decides herself whether anything fits; if nothing fits, she says nothing
 * about it and the item quietly ages out.
 */
export function formatShareContext(input: {
  items: QueuedShare[]
  now: Date
}): string {
  const today = dateKey(input.now.getTime())
  // Pick by relevance, but read them in the order she lived them.
  const chosen = [...input.items]
    .slice(0, 2)
    .sort((left, right) => left.date.localeCompare(right.date))
  const lines = chosen.map((item) => {
    const when = relativeDayLabel(item.date, today)
    // Event titles end with "结束" ("新剧拍摄结束"); as a sentence subject it
    // reads better without it: "今天新剧拍摄，结束得比预想晚".
    const title = item.title.replace(/结束$/, '')
    const detail = item.detail.replace(/[。；;]+$/, '').trim()
    return `- ${when}${title}，${detail}。`
  })
  if (lines.length === 0)
    return ''

  return [
    '这些是你自己这几天的经历（背景，不要一次全说完）：',
    ...lines,
    '- 最多挑一件和当前话题自然相关的说，也可以完全不说；不要按顺序播报，不要为了用上它们而硬转话题。',
    '- 对方问起时可以说细节，但不要主动复述日期。说过的事不要反复提。',
  ].join('\n')
}
