import type OpenAI from 'openai'
import { z } from 'zod'

import type { MemoryStore, MemoryType } from '@aigirl/shared'
import { MEMORY_TYPES } from '@aigirl/shared'

import { clamp01, clampLevel, isLifeSensitiveFact, isNearDuplicateFact, isSensitiveFact } from './policy'
import type { SqliteRelationshipStore } from '../relationship/sqlite-store'

export interface MemoryExtractionInput {
  userMessage: { id: string, content: string, createdAt?: number | undefined }
  assistantMessage: { id: string, content: string, createdAt?: number | undefined, emotion?: string | undefined }
  /** Optional earlier turns, so short messages can be batched instead of skipped. */
  recent?: Array<{ id: string, role: 'user' | 'assistant', content: string }> | undefined
}

interface MemoryExtractorOptions {
  client?: OpenAI | undefined
  model: string
  memoryStore: MemoryStore
  enabled: boolean
  maxCandidates: number
  relationshipStore?: SqliteRelationshipStore | undefined
  characterId?: string | undefined
}

/**
 * Minimum character count for a turn to be worth its own extraction call.
 * Shorter turns are only extracted when the recent window has enough content,
 * so a stream of "嗯" / "哈哈" does not cost a model call per turn.
 */
const MIN_SOLO_LENGTH = 16
const MIN_BATCH_LENGTH = 30

export function shouldExtract(input: MemoryExtractionInput): boolean {
  const user = input.userMessage.content.trim()
  if (!user)
    return false
  if (user.length >= MIN_SOLO_LENGTH)
    return true

  // Short turn: worth a call only when surrounding turns carry enough signal.
  // Checked by content volume rather than a keyword list, because a one-word
  // reply like "对啊" can still confirm a fact an earlier turn introduced.
  const recentLength = (input.recent ?? []).reduce((total, message) => total + message.content.length, 0)
  return user.length + recentLength >= MIN_BATCH_LENGTH
}

const candidateSchema = z.object({
  type: z.enum(MEMORY_TYPES).default('other'),
  level: z.number().int().min(0).max(3).optional(),
  description: z.string().trim().max(150).default(''),
  body: z.string().trim().min(1).max(1000),
  confidence: z.number().min(0).max(1).default(0.75),
  importance: z.number().min(0).max(1).optional(),
  stability: z.number().min(1).max(3650).optional(),
  sensitivity: z.enum(['normal', 'sensitive']).default('normal'),
  needsConfirmation: z.boolean().default(false),
  tags: z.array(z.string().trim().max(40)).max(8).default([]),
  validUntil: z.string().nullable().optional(),
})

const responseSchema = z.object({
  memories: z.array(candidateSchema).max(3).default([]),
  relationship: z.object({
    affinityDelta: z.number().int().min(-3).max(3).default(0),
    reason: z.string().trim().max(200).default(''),
  }).default({ affinityDelta: 0, reason: '' }),
})

const defaults: Record<MemoryType, { level: 0 | 1 | 2 | 3, stability: number, importance: number }> = {
  identity: { level: 3, stability: 365, importance: 0.8 },
  preference: { level: 2, stability: 180, importance: 0.6 },
  event: { level: 2, stability: 90, importance: 0.6 },
  relationship: { level: 3, stability: 365, importance: 0.8 },
  boundary: { level: 3, stability: 730, importance: 0.9 },
  promise: { level: 3, stability: 730, importance: 0.9 },
  profile: { level: 2, stability: 180, importance: 0.6 },
  state: { level: 1, stability: 7, importance: 0.4 },
  other: { level: 2, stability: 30, importance: 0.5 },
}

const EXTRACTION_PROMPT = `你是 AI 伴侣的长期记忆提取器。

从用户最新一轮消息中提取真正值得长期保留的记忆。只提取用户明确表达的内容，不推断、不替用户贴标签、不把助手的猜测当事实。

值得提取：
- 用户明确说出的身份、生活背景、长期偏好、重要事件、关系变化、边界和承诺。
- 具有未来价值的经历，例如考试、旅行、工作变化、重要日期。
- 用户明确要求“记住”的内容。

不要提取：
- 寒暄、普通日常、临时情绪、重复表达。
- 助手说的话或助手对用户的评价。
- 用户没有说过的推断，例如把“最近辞职”写成“待业”。
- 密码、API Key、身份证号、银行卡、住址、联系方式等硬敏感信息。

一条记忆只放一个事实。描述使用中性措辞，尽量保留用户原话。最多返回 3 条，没有就返回空数组。

tags 的写法（很重要，决定以后能不能被想起来）：
- 不要重复描述里已经出现的词，那些字本来就匹配得上。
- 要写**用户将来会用别的说法提到这件事时的词**：同义说法、更口语的说法、相关的情绪和处境。
- 例如「用户被调去新部门」→ tags 写 "工作变动"、"职场压力"、"换个环境"，而不是 "新部门"。
- 例如「前一晚和同事吃了散伙饭」→ tags 写 "离别"、"同事关系"、"喝酒"，而不是 "散伙饭"。
- 每条 3-5 个，每个 2-8 个字。

同时评估这一轮对关系的影响：
- affinityDelta 必须是 -3 到 3 的整数，默认 0。
- +1：自然关心、有来有回、轻松亲近；+2：分享重要情绪或互相支持；+3：明确信任或承诺。
- -1：轻微摩擦；-2：明显不尊重；-3：越过重要边界。
- 不要因为普通礼貌、重复示爱、礼物或刷屏加分。
- reason 用一句话说明原因，不要评判用户人格。

只输出合法 JSON，不要 Markdown 代码块：
{
  "memories": [
    {
      "type": "identity|preference|event|relationship|boundary|promise|profile|state|other",
      "level": 0,
      "description": "不超过 80 字的索引描述",
      "body": "事实和必要上下文，不超过 300 字",
      "confidence": 0.0,
      "importance": 0.0,
      "stability": 30,
      "sensitivity": "normal|sensitive",
      "needsConfirmation": false,
      "tags": ["用户将来可能用来提起这件事的说法"],
      "validUntil": null
    }
  ],
  "relationship": {
    "affinityDelta": 0,
    "reason": ""
  }
}`

function stripCodeFence(value: string): string {
  return value
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
}

function parseValidUntil(value: string | null | undefined): number | undefined {
  if (!value)
    return undefined
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : undefined
}

export class MemoryExtractor {
  constructor(private readonly options: MemoryExtractorOptions) {}

  async extract(input: MemoryExtractionInput): Promise<number> {
    if (!this.options.enabled || !this.options.client)
      return 0
    if (!shouldExtract(input))
      return 0

    const existing = await this.options.memoryStore.list({
      status: ['active', 'candidate'],
      limit: 100,
    })
    const existingDescriptions = existing.map(entry => entry.description)
    const existingBodies = existing.map(entry => entry.body)

    const completion = await this.options.client.chat.completions.create({
      model: this.options.model,
      temperature: 0.1,
      max_tokens: 600,
      stream: false,
      messages: [
        {
          role: 'system',
          content: EXTRACTION_PROMPT,
        },
        {
          role: 'user',
          content: JSON.stringify({
            recentMemories: existing.slice(0, 20).map(entry => entry.description),
            ...(input.recent?.length ? {
              context: input.recent.slice(-6).map(message => ({
                role: message.role,
                content: message.content.slice(0, 400),
              })),
            } : {}),
            user: input.userMessage.content,
            assistant: input.assistantMessage.content,
          }),
        },
      ],
    })

    const content = completion.choices[0]?.message?.content
    if (typeof content !== 'string' || !content.trim())
      return 0

    const parsed = responseSchema.parse(JSON.parse(stripCodeFence(content)) as unknown)
    let saved = 0

    if (
      this.options.relationshipStore
      && this.options.characterId
      && parsed.relationship.affinityDelta !== 0
    ) {
      this.options.relationshipStore.applyDelta(
        this.options.characterId,
        parsed.relationship.affinityDelta,
        parsed.relationship.reason || '对话互动',
      )
    }

    for (const candidate of parsed.memories.slice(0, this.options.maxCandidates)) {
      const text = `${candidate.description}\n${candidate.body}`
      if (isSensitiveFact(text))
        continue

      const typeDefaults = defaults[candidate.type]
      const description = (candidate.description || candidate.body.slice(0, 80)).slice(0, 150)
      // Exact match catches re-extraction of the same sentence; fuzzy matching
      // catches rephrasings such as "参加培训" vs "参加 AI 训练师培训".
      const isDuplicate = isNearDuplicateFact(description, existingDescriptions)
        || isNearDuplicateFact(candidate.body, existingBodies)
      if (isDuplicate)
        continue

      const confidence = clamp01(candidate.confidence)
      const sensitivity = candidate.sensitivity === 'sensitive' || isLifeSensitiveFact(text)
        ? 'sensitive'
        : 'normal'
      const explicitRemember = /记住|别忘|以后|提醒我|记一下/.test(input.userMessage.content)
      const reviewProneType = candidate.type === 'profile'
        || candidate.type === 'state'
        || candidate.type === 'relationship'
        || ((candidate.type === 'identity' || candidate.type === 'boundary' || candidate.type === 'promise') && !explicitRemember)
      const isCandidate = candidate.needsConfirmation
        || sensitivity === 'sensitive'
        || confidence < 0.75
        || reviewProneType
      const level = clampLevel(candidate.level ?? typeDefaults.level)
      const importance = clamp01(candidate.importance ?? typeDefaults.importance)
      const stability = candidate.stability ?? typeDefaults.stability
      const validUntil = parseValidUntil(candidate.validUntil)

      try {
        await this.options.memoryStore.write({
          type: candidate.type,
          level,
          description,
          body: candidate.body,
          status: isCandidate ? 'candidate' : 'active',
          confidence,
          importance,
          stability,
          sensitivity,
          needsConfirmation: isCandidate,
          sourceMessageIds: [input.userMessage.id, input.assistantMessage.id],
          tags: candidate.tags,
          validFrom: input.userMessage.createdAt ?? Date.now(),
          ...(validUntil ? { validUntil } : {}),
        })
        existingDescriptions.push(description)
        existingBodies.push(candidate.body)
        saved += 1
      }
      catch (error) {
        console.warn('[memory] Failed to save extracted candidate:', error)
      }
    }

    return saved
  }
}
