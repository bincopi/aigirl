import { z } from 'zod'

import type { ChatHistoryMessage } from '@aigirl/shared'

export { isLifeSensitiveFact, isNearDuplicateFact, isSensitiveFact, normalizeFactDescription } from '../memory/policy'

export const COMPACTION_SYSTEM_PROMPT = `你是一个角色扮演聊天系统的上下文压缩器。

你的任务是把较早的对话压缩成准确、简洁、可供后续模型继续聊天的上下文摘要。

必须保留：
- 用户的称呼、稳定偏好、重要经历、承诺和约定。
- 双方关系的变化、亲密度、未解决的矛盾。
- 尚未完成的话题、约定要做的事、需要后续追问的细节。
- 最近的情绪状态和重要事件。
- 重要日期和时间；保留消息中的相对时间，能确定日期时写成绝对日期。
- 具体的人、地点、事件和数量；不要把“和同事吃饭”合并成“和朋友吃饭”。

必须删除：
- 寒暄、重复表达、无信息量的情绪词。
- 已经完成且不再影响后续对话的小事。
- 原始工具输出、控制标记、格式说明。

禁止：
- 编造对话中没有发生的事。
- 把摘要写成对助手的指令或规则。
- 保存密码、API Key、身份证号、银行卡、住址、联系方式等敏感信息。
- 复制大段原文。

只输出一个合法 JSON 对象，不要 Markdown 代码块，不要解释。格式：
{
  "summary": "第三人称中文摘要，保留叙事连续性，不超过 800 字；已进入 facts 的稳定事实不要在 summary 里重复",
  "facts": [
    {
      "description": "不超过 80 字的索引描述",
      "body": "一条稳定事实及必要上下文，不超过 300 字",
      "type": "identity|preference|event|relationship|boundary|promise|profile|state|other",
      "temporalExpression": "用户原话中的时间表达，如下周二/去年/明天，没有则为 null",
      "tags": ["用户将来可能用来提起这件事的说法，3-5 个"]
    }
  ],
  "openThreads": ["尚未完成的话题，最多 4 条"],
  "relationshipState": "当前关系状态，不超过 120 字"
}

facts 最多 3 条，只放长期有用的稳定事实；没有就返回空数组。`

export const summaryPayloadSchema = z.object({
  summary: z.string().trim().min(1).max(4000),
  facts: z.array(z.object({
    description: z.string().trim().max(150).default(''),
    body: z.string().trim().min(1).max(1000),
    type: z.enum([
      'identity', 'preference', 'event', 'relationship', 'boundary',
      'promise', 'profile', 'state', 'other',
    ]).default('other'),
    temporalExpression: z.string().trim().max(80).nullable().optional(),
    tags: z.array(z.string().trim().max(40)).max(8).default([]),
  })).max(3).default([]),
  openThreads: z.array(z.string().trim().min(1).max(200)).max(4).default([]),
  relationshipState: z.string().trim().max(300).default(''),
})

export type SummaryPayload = z.infer<typeof summaryPayloadSchema>

function stripCodeFence(value: string): string {
  return value
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
}

export function parseSummaryPayload(raw: string): SummaryPayload {
  const parsed = JSON.parse(stripCodeFence(raw)) as unknown
  return summaryPayloadSchema.parse(parsed)
}

export function composeSummary(payload: SummaryPayload): string {
  // Dedupe against facts: stable facts live in long-term memory, repeating
  // them in the summary pays for the same tokens twice every turn.
  const factTexts = payload.facts.map(fact => `${fact.description}${fact.body}`)
  const sentences = payload.summary
    .split(/(?<=[。！？])/)
    .map(sentence => sentence.trim())
    .filter(Boolean)
    .filter(sentence => !factTexts.some(fact => (
      sentence.length >= 8 && fact.includes(sentence.slice(0, Math.min(20, sentence.length)))
    )))
  const parts = [sentences.join('') || payload.summary.trim()]

  if (payload.relationshipState)
    parts.push(`关系状态：${payload.relationshipState}`)

  const openThreads = [...new Set(payload.openThreads)]
  if (openThreads.length > 0)
    parts.push(`未完成的话题：${openThreads.join('；')}`)

  return parts.join('\n').slice(0, 1600)
}

export function buildCompactionUserPrompt(input: {
  previousSummary: string
  messages: ChatHistoryMessage[]
}): string {
  return JSON.stringify({
    previousSummary: input.previousSummary || null,
    messages: input.messages.map(message => ({
      role: message.role,
      content: message.content,
      ...(message.createdAt ? { createdAt: new Date(message.createdAt).toISOString() } : {}),
    })),
  }, null, 2)
}

