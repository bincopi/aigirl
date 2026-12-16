import type OpenAI from 'openai'
import { z } from 'zod'

import type {
  MemoryEntry,
  MemoryExtractionAction,
  MemoryPendingAction,
  MemoryStore,
  MemoryType,
} from '@aigirl/shared'
import {
  MEMORY_EXTRACTION_ACTIONS,
  MEMORY_RECURRENCE_FREQUENCIES,
  MEMORY_TEMPORAL_PRECISIONS,
  MEMORY_TEMPORAL_STATUSES,
  MEMORY_TYPES,
} from '@aigirl/shared'

import type { SqlDatabase } from '../db/types'
import type { SqliteRelationshipStore } from '../relationship/sqlite-store'
import { usageFromProvider } from '../usage'
import type { ModelUsageStore } from '../usage'
import { SqliteMemoryExtractionJobStore } from './extraction-jobs'
import type { MemoryExtractionJob } from './extraction-jobs'
import {
  clamp01,
  clampLevel,
  factSimilarity,
  isLifeSensitiveFact,
  isNearDuplicateFact,
  isSensitiveFact,
  sha256Hex,
} from './policy'
import {
  DEFAULT_MEMORY_TIMEZONE,
  isValidTimezone,
  parseChineseTemporal,
  zonedTimeToTimestamp,
} from './temporal'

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
  /** When supplied with characterId, extraction becomes a durable local queue. */
  database?: SqlDatabase | undefined
  jobStore?: SqliteMemoryExtractionJobStore | undefined
  maxAttempts?: number | undefined
  retryBaseDelayMs?: number | undefined
  /** Turns per extraction model call. Default 1 (immediate). */
  batchSize?: number | undefined
  idleMs?: number | undefined
  usageStore?: ModelUsageStore | undefined
}

/**
 * Minimum character count for a turn to be worth its own extraction call.
 * Shorter turns are only extracted when the recent window has enough content,
 * so a stream of "嗯" / "哈哈" does not cost a model call per turn.
 */
const MIN_SOLO_LENGTH = 16
const MIN_BATCH_LENGTH = 30
const DEFAULT_MAX_ATTEMPTS = 5
const DEFAULT_RETRY_BASE_DELAY_MS = 5_000
const JOB_LEASE_MS = 120_000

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

const inputSchema = z.object({
  userMessage: z.object({
    id: z.string().min(1),
    content: z.string(),
    createdAt: z.number().optional(),
  }),
  assistantMessage: z.object({
    id: z.string().min(1),
    content: z.string(),
    createdAt: z.number().optional(),
    emotion: z.string().optional(),
  }),
  recent: z.array(z.object({
    id: z.string().min(1),
    role: z.enum(['user', 'assistant']),
    content: z.string(),
  })).optional(),
})

const candidateSchema = z.object({
  action: z.enum(MEMORY_EXTRACTION_ACTIONS).default('create'),
  targetMemoryId: z.string().trim().min(1).nullable().optional(),
  relatedMemoryIds: z.array(z.string().trim().min(1)).max(5).default([]),
  evidence: z.string().trim().max(500).default(''),
  evidenceSourceMessageId: z.string().trim().min(1).nullable().optional(),
  reason: z.string().trim().max(300).default(''),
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
  eventAt: z.string().nullable().optional(),
  dueAt: z.string().nullable().optional(),
  validFrom: z.string().nullable().optional(),
  validUntil: z.string().nullable().optional(),
  temporalStatus: z.enum(MEMORY_TEMPORAL_STATUSES).nullable().optional(),
  temporalExpression: z.string().trim().max(80).nullable().optional(),
  temporalPrecision: z.enum(MEMORY_TEMPORAL_PRECISIONS).nullable().optional(),
  timezone: z.string().trim().max(64).nullable().optional(),
  recurrence: z.object({
    frequency: z.enum(MEMORY_RECURRENCE_FREQUENCIES),
    interval: z.number().int().min(1).max(365).default(1),
    until: z.string().nullable().optional(),
  }).nullable().optional(),
})

const responseSchema = z.object({
  memories: z.array(candidateSchema).max(3).default([]),
  relationship: z.object({
    affinityDelta: z.number().int().min(-3).max(3).default(0),
    reason: z.string().trim().max(200).default(''),
  }).default({ affinityDelta: 0, reason: '' }),
})

type ExtractionResponse = z.infer<typeof responseSchema>

const batchResponseSchema = z.object({
  results: z.array(z.object({
    index: z.number().int().min(0),
    memories: z.array(candidateSchema).max(3).default([]),
    relationship: z.object({
      affinityDelta: z.number().int().min(-3).max(3).default(0),
      reason: z.string().trim().max(200).default(''),
    }).default({ affinityDelta: 0, reason: '' }),
  })).default([]),
})
type ExtractionCandidate = z.infer<typeof candidateSchema>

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

输入里有 existingMemories（与本轮相关或最近的旧记忆，含 id、状态、正文）。每条新事实必须判断它和旧记忆的关系，action 只能是：
- create：全新的事实，和旧记忆不冲突。
- update：同一件事的当前状态变了，例如搬家、换工作、偏好改变。targetMemoryId 填被替代的旧记忆 id，body 写新状态。
- correct：旧记忆本来就记错了，用户在本轮明确纠正。targetMemoryId 填记错的旧记忆 id。
- merge：几条旧记忆其实是同一件事，body 写合并后的完整版本；targetMemoryId 填主要的一条，relatedMemoryIds 填其余要合并掉的 id。
- ignore：和已有记忆重复、没有新增信息，或不值得长期保留。
- conflict：新说法和旧记忆矛盾，但无法判断是状态变化、记错了，还是只是临时情况。targetMemoryId 或 relatedMemoryIds 填冲突的旧记忆 id；这类会进入待确认区，不要擅自覆盖旧记忆。

判断原则：
- “我搬到上海了”替代“住在北京”是 update；“我一直住上海，你记错了”是 correct；“最近暂时住上海”与长期住址冲突但不确定是 conflict。
- 不要因为措辞不同就新建一条和旧记忆表达同一事实的记忆；重复就 ignore，补充细节就 update 或 merge。
- targetMemoryId / relatedMemoryIds 只能填 existingMemories 里真实存在的 id，不要编造。
- evidence 必须逐字引用用户原话中的一小段（不要引用助手的话），evidenceSourceMessageId 填这句话所在消息的 id。
- reason 用一句话说明为什么是这个 action，尤其是 update / correct / merge / conflict。

一条记忆只放一个事实。描述使用中性措辞，尽量保留用户原话。最多返回 3 条，没有就返回空数组。

时间语义（很重要）：
- 输入含 referenceTime（用户消息时间）和 timezone。所有相对时间都以 referenceTime 为基准换算成带时区的 ISO 时间，不要把消息发送时间当成事件时间。
- “下周二面试”：type=event，eventAt=下周二（无具体时刻用 09:00），temporalStatus=scheduled，temporalExpression=“下周二”，temporalPrecision=day。
- “去年搬家”：eventAt/validFrom=去年 1 月 1 日，temporalExpression=“去年”，temporalPrecision=year；不要写成今天。
- “明天提醒我交房租”：type=promise，dueAt=明天（无具体时刻用 09:00），temporalStatus=scheduled，temporalExpression=“明天”。
- 已经发生的一次性事件 temporalStatus=done；用户明确取消填 cancelled；临时状态结束填 expired。
- 每周/每月等周期事项填 recurrence；没有明确时间就把时间字段填 null，不要编造日期。
- temporalExpression 必须逐字来自用户原话。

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
      "action": "create|update|correct|merge|ignore|conflict",
      "targetMemoryId": null,
      "relatedMemoryIds": [],
      "evidence": "用户原话片段",
      "evidenceSourceMessageId": "消息 id",
      "reason": "为什么这样处理",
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
      "eventAt": null,
      "dueAt": null,
      "validFrom": null,
      "validUntil": null,
      "temporalStatus": null,
      "temporalExpression": null,
      "temporalPrecision": null,
      "timezone": "Asia/Shanghai",
      "recurrence": null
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

function parseTemporalDate(
  value: string | null | undefined,
  timezone = DEFAULT_MEMORY_TIMEZONE,
): number | undefined {
  if (!value)
    return undefined
  const dateOnly = value.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (dateOnly) {
    return zonedTimeToTimestamp({
      year: Number(dateOnly[1]),
      month: Number(dateOnly[2]),
      day: Number(dateOnly[3]),
      hour: 9,
      minute: 0,
      second: 0,
    }, timezone)
  }
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : undefined
}

function normalizeQuote(value: string): string {
  return value.replace(/\s+/g, '')
}

const CHANGE_MARKER = /现在|已经|搬到|搬家|换了|换工作|辞职|入职|不再|改成|变成|开始|结束|分手|结婚|离婚|毕业|退休/
const CHANGE_SENSITIVE_TYPES = new Set<MemoryType>(['identity', 'preference', 'profile', 'state', 'relationship'])

export class MemoryExtractor {
  private readonly jobStore: SqliteMemoryExtractionJobStore | undefined
  private drainPromise: Promise<void> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private closed = false

  constructor(private readonly options: MemoryExtractorOptions) {
    this.jobStore = options.jobStore
      ?? (options.database && options.characterId
        ? new SqliteMemoryExtractionJobStore(options.database, options.characterId)
        : undefined)
  }

  /** Resume jobs left pending/running by a previous process or Worker. */
  start(): void {
    if (this.options.enabled && this.jobStore)
      this.schedule(0, true)
  }

  close(): void {
    this.closed = true
    if (this.timer)
      clearTimeout(this.timer)
    this.timer = undefined
  }

  private idempotencyKey(input: MemoryExtractionInput): string {
    return sha256Hex([
      this.options.characterId ?? 'mai',
      input.userMessage.id,
      input.assistantMessage.id,
      sha256Hex(input.userMessage.content),
      sha256Hex(input.assistantMessage.content),
    ].join('\n'))
  }

  /**
   * Persist first, process in the background. Re-enqueueing the same turn is
   * a no-op, which is what makes chat retries and restart recovery safe.
   */
  enqueue(input: MemoryExtractionInput): MemoryExtractionJob | undefined {
    if (!this.options.enabled || !this.jobStore || !shouldExtract(input))
      return undefined
    const { job } = this.jobStore.enqueue({
      idempotencyKey: this.idempotencyKey(input),
      userMessageId: input.userMessage.id,
      assistantMessageId: input.assistantMessage.id,
      sourceCreatedAt: input.userMessage.createdAt ?? Date.now(),
      payload: input,
      model: this.options.model,
    })
    if (job.status !== 'completed' && job.status !== 'failed')
      this.schedule(this.batchReady() ? 0 : (this.options.idleMs ?? 60_000), this.batchReady())
    return job
  }

  async extract(input: MemoryExtractionInput): Promise<number> {
    if (!this.options.enabled || !shouldExtract(input))
      return 0

    if (!this.jobStore) {
      if (!this.options.client)
        return 0
      const parsed = await this.requestExtraction(input, this.options.model)
      return this.applyExtractionAsync(input, parsed, this.idempotencyKey(input))
    }

    const { job } = this.jobStore.enqueue({
      idempotencyKey: this.idempotencyKey(input),
      userMessageId: input.userMessage.id,
      assistantMessageId: input.assistantMessage.id,
      sourceCreatedAt: input.userMessage.createdAt ?? Date.now(),
      payload: input,
      model: this.options.model,
    })
    if (job.status === 'completed')
      return job.savedCount
    if (job.status === 'failed')
      return 0
    const explicit = /记住|别忘|记一下|提醒我|以后记得/.test(input.userMessage.content)
    if (explicit || this.batchReady())
      await this.drain(true)
    else
      this.schedule(this.options.idleMs ?? 60_000, true)
    const after = this.jobStore.get(job.id)
    return after?.savedCount ?? 0
  }

  private batchReady(): boolean {
    const batchSize = this.options.batchSize ?? 1
    return batchSize <= 1 || (this.jobStore?.dueCount() ?? 0) >= batchSize
  }

  /** Process due jobs in batches; force flushes a partial batch (idle/explicit). */
  async drain(force = false): Promise<void> {
    if (!this.jobStore || !this.options.enabled || this.closed)
      return
    if (this.drainPromise)
      return this.drainPromise

    this.drainPromise = (async () => {
      try {
        for (;;) {
          if (this.closed)
            break
          if (!force && !this.batchReady())
            break
          const batchSize = Math.max(1, this.options.batchSize ?? 1)
          const jobs: MemoryExtractionJob[] = []
          for (let index = 0; index < batchSize; index += 1) {
            const job = this.jobStore?.claimDue(Date.now(), JOB_LEASE_MS)
            if (!job)
              break
            jobs.push(job)
          }
          if (jobs.length === 0)
            break
          await this.processClaimedBatch(jobs)
          force = true
        }
      }
      catch (error) {
        // Shutdown can close the database while a recovery timer is queued.
        // The job remains pending for the next start; there is nothing useful
        // to log or retry in this process.
        if (!this.closed && !(error instanceof Error && /database is not open/i.test(error.message)))
          throw error
      }
      finally {
        this.drainPromise = undefined
        if (!this.closed) {
          try {
            const nextDue = this.jobStore?.nextDueAt()
            if (nextDue !== undefined)
              this.schedule(Math.max(0, nextDue - Date.now()))
          }
          catch {
            // Database already closed during shutdown; next start recovers.
          }
        }
      }
    })()
    return this.drainPromise
  }

  private schedule(delayMs: number, force = false): void {
    if (this.closed)
      return
    if (this.timer)
      clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.drain(force).catch((error) => {
        console.warn('[memory] Extraction queue failed:', error)
      })
    }, Math.min(Math.max(0, delayMs), 15 * 60_000))
    const timer = this.timer as { unref?: () => void }
    timer.unref?.()
  }

  private async processClaimedBatch(jobs: MemoryExtractionJob[]): Promise<void> {
    if (jobs.length === 1 || jobs.some(job => job.result !== undefined) || !this.options.client) {
      for (const job of jobs)
        await this.processClaimed(job)
      return
    }
    try {
      const inputs = jobs.map(job => inputSchema.parse(job.payload) as MemoryExtractionInput)
      const results = await this.requestExtractionBatch(
        inputs,
        jobs[0]?.model || this.options.model,
      )
      for (const [index, job] of jobs.entries()) {
        const parsed = results[index] ?? { memories: [], relationship: { affinityDelta: 0, reason: '' } }
        this.jobStore?.saveResult(job.id, parsed, Date.now(), JOB_LEASE_MS)
        await this.applyExtractionAsync(
          inputs[index] as MemoryExtractionInput,
          parsed,
          job.idempotencyKey,
          job.id,
        )
      }
    }
    catch (error) {
      for (const job of jobs) {
        const failed = this.jobStore?.fail(job.id, error, {
          maxAttempts: this.options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
          baseDelayMs: this.options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS,
        })
        console.warn(
          `[memory] Extraction job ${job.id} attempt ${job.attempts} failed`
          + `${failed?.status === 'failed' ? ' permanently' : '; will retry'}:`,
          error,
        )
      }
    }
  }

  private async processClaimed(job: MemoryExtractionJob): Promise<void> {
    if (!this.jobStore)
      return
    try {
      const input = inputSchema.parse(job.payload) as MemoryExtractionInput
      let parsed: ExtractionResponse
      if (job.result !== undefined) {
        parsed = responseSchema.parse(job.result)
      }
      else {
        if (!this.options.client) {
          // No model configured yet is not a failed attempt; leave the job
          // for a later start when a client exists.
          this.jobStore.release(job.id, Date.now(), 60_000)
          return
        }
        parsed = await this.requestExtraction(input, job.model || this.options.model)
        // Persist the model result before applying effects. If the process
        // dies during apply, recovery replays this result instead of calling
        // the model again and possibly getting a different answer.
        this.jobStore.saveResult(job.id, parsed, Date.now(), JOB_LEASE_MS)
      }

      await this.applyExtractionAsync(input, parsed, job.idempotencyKey, job.id)
    }
    catch (error) {
      const failed = this.jobStore.fail(job.id, error, {
        maxAttempts: this.options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        baseDelayMs: this.options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS,
      })
      console.warn(
        `[memory] Extraction job ${job.id} attempt ${job.attempts} failed`
        + `${failed?.status === 'failed' ? ' permanently' : '; will retry'}:`,
        error,
      )
    }
  }

  private async relevantMemories(input: MemoryExtractionInput): Promise<MemoryEntry[]> {
    const queryText = [
      ...(input.recent ?? []).filter(message => message.role === 'user').map(message => message.content),
      input.userMessage.content,
    ].join('\n').slice(-2000)
    const [searched, recent] = await Promise.all([
      this.options.memoryStore.search({ text: queryText, limit: 12, reinforce: false }),
      this.options.memoryStore.list({ status: ['active', 'candidate'], limit: 100 }),
    ])
    const byId = new Map<string, MemoryEntry>()
    for (const item of searched)
      byId.set(item.memory.id, item.memory)
    for (const entry of recent) {
      if (byId.size >= 30)
        break
      if (!byId.has(entry.id))
        byId.set(entry.id, entry)
    }
    return [...byId.values()]
  }

  private async requestExtraction(
    input: MemoryExtractionInput,
    model: string,
  ): Promise<ExtractionResponse> {
    if (!this.options.client)
      throw new Error('记忆提取模型未配置。')
    const existing = await this.relevantMemories(input)
    const completion = await this.options.client.chat.completions.create({
      model,
      temperature: 0.1,
      max_tokens: 1100,
      stream: false,
      messages: [
        {
          role: 'system',
          content: EXTRACTION_PROMPT,
        },
        {
          role: 'user',
          content: JSON.stringify({
            referenceTime: new Date(input.userMessage.createdAt ?? Date.now()).toISOString(),
            timezone: DEFAULT_MEMORY_TIMEZONE,
            existingMemories: existing.map(entry => ({
              id: entry.id,
              type: entry.type,
              status: entry.status,
              description: entry.description,
              body: entry.body.slice(0, 300),
              tags: entry.tags,
              updatedAt: new Date(entry.updatedAt).toISOString(),
              ...(entry.validFrom ? { validFrom: new Date(entry.validFrom).toISOString() } : {}),
              ...(entry.validUntil ? { validUntil: new Date(entry.validUntil).toISOString() } : {}),
              ...(entry.eventAt ? { eventAt: new Date(entry.eventAt).toISOString() } : {}),
              ...(entry.dueAt ? { dueAt: new Date(entry.dueAt).toISOString() } : {}),
              ...(entry.temporalStatus ? { temporalStatus: entry.temporalStatus } : {}),
              ...(entry.temporalExpression ? { temporalExpression: entry.temporalExpression } : {}),
              ...(entry.recurrence ? { recurrence: entry.recurrence } : {}),
            })),
            ...(input.recent?.length ? {
              context: input.recent.slice(-6).map(message => ({
                id: message.id,
                role: message.role,
                content: message.content.slice(0, 400),
              })),
            } : {}),
            user: { id: input.userMessage.id, content: input.userMessage.content },
            assistant: { id: input.assistantMessage.id, content: input.assistantMessage.content },
          }),
        },
      ],
    })

    this.options.usageStore?.record({
      kind: 'extraction',
      model,
      ...usageFromProvider(completion.usage),
    })
    const content = completion.choices[0]?.message?.content
    if (typeof content !== 'string' || !content.trim())
      throw new Error('记忆提取模型返回了空内容。')
    return responseSchema.parse(JSON.parse(stripCodeFence(content)) as unknown)
  }

  private async requestExtractionBatch(
    inputs: MemoryExtractionInput[],
    model: string,
  ): Promise<ExtractionResponse[]> {
    if (!this.options.client)
      throw new Error('记忆提取模型未配置。')
    const existingByTurn = await Promise.all(inputs.map(input => this.relevantMemories(input)))
    const completion = await this.options.client.chat.completions.create({
      model,
      temperature: 0.1,
      max_tokens: Math.min(4000, 1100 * inputs.length),
      stream: false,
      messages: [
        {
          role: 'system',
          content: `${EXTRACTION_PROMPT}\n\n批量模式：输入 turns 是多轮对话，每轮独立判断。`
            + '只输出 {"results":[{"index":0,"memories":[...],'
            + '"relationship":{"affinityDelta":0,"reason":""}}]}，'
            + 'index 与 turns 下标一致，每轮最多 3 条。',
        },
        {
          role: 'user',
          content: JSON.stringify({
            timezone: DEFAULT_MEMORY_TIMEZONE,
            turns: inputs.map((input, index) => ({
              index,
              referenceTime: new Date(input.userMessage.createdAt ?? Date.now()).toISOString(),
              existingMemories: (existingByTurn[index] ?? []).map(entry => ({
                id: entry.id,
                type: entry.type,
                status: entry.status,
                description: entry.description,
                body: entry.body.slice(0, 300),
                tags: entry.tags,
                ...(entry.temporalStatus ? { temporalStatus: entry.temporalStatus } : {}),
                ...(entry.dueAt ? { dueAt: new Date(entry.dueAt).toISOString() } : {}),
                ...(entry.eventAt ? { eventAt: new Date(entry.eventAt).toISOString() } : {}),
              })),
              user: { id: input.userMessage.id, content: input.userMessage.content },
              assistant: { id: input.assistantMessage.id, content: input.assistantMessage.content },
            })),
          }),
        },
      ],
    })
    this.options.usageStore?.record({
      kind: 'extraction',
      model,
      ...usageFromProvider(completion.usage),
    })
    const content = completion.choices[0]?.message?.content
    if (typeof content !== 'string' || !content.trim())
      throw new Error('记忆提取模型返回了空内容。')
    const parsed = batchResponseSchema.parse(JSON.parse(stripCodeFence(content)) as unknown)
    return inputs.map((_input, index) => {
      const result = parsed.results.find(item => item.index === index)
      return {
        memories: result?.memories ?? [],
        relationship: result?.relationship ?? { affinityDelta: 0, reason: '' },
      }
    })
  }

  private evidenceFor(
    input: MemoryExtractionInput,
    candidate: ExtractionCandidate,
  ): { evidence: string, sourceMessageIds: string[] } {
    const userMessages = [
      ...(input.recent ?? []).filter(message => message.role === 'user'),
      { id: input.userMessage.id, role: 'user' as const, content: input.userMessage.content },
    ]
    const quoted = candidate.evidence.trim()
    const byId = candidate.evidenceSourceMessageId
      ? userMessages.find(message => message.id === candidate.evidenceSourceMessageId)
      : undefined
    const containing = quoted
      ? userMessages.find(message => normalizeQuote(message.content).includes(normalizeQuote(quoted)))
      : undefined
    const source = containing ?? byId ?? userMessages[userMessages.length - 1] as { id: string, content: string }
    const evidence = containing && quoted
      ? quoted.slice(0, 500)
      : source.content.trim().slice(0, 500)
    return {
      evidence,
      sourceMessageIds: [...new Set([source.id, input.assistantMessage.id])],
    }
  }

  private fallbackConflict(
    candidate: ExtractionCandidate,
    description: string,
    existing: MemoryEntry[],
  ): MemoryEntry | undefined {
    if (candidate.action !== 'create' || !CHANGE_SENSITIVE_TYPES.has(candidate.type))
      return undefined
    if (!CHANGE_MARKER.test(`${description}\n${candidate.body}`))
      return undefined
    let best: { entry: MemoryEntry, similarity: number } | undefined
    for (const entry of existing) {
      if (entry.type !== candidate.type || entry.status !== 'active')
        continue
      const similarity = factSimilarity(
        `${description}\n${candidate.body}`,
        `${entry.description}\n${entry.body}`,
      )
      if (similarity >= 0.18 && similarity < 0.85 && (!best || similarity > best.similarity))
        best = { entry, similarity }
    }
    return best?.entry
  }

  private async applyExtractionAsync(
    input: MemoryExtractionInput,
    parsed: ExtractionResponse,
    idempotencyKey: string,
    jobId?: string,
  ): Promise<number> {
    // Read the duplicate/conflict snapshot before opening the transaction:
    // list/search are async in the store interface, while the writes inside
    // the transaction must be synchronous to commit atomically with the job.
    const [listed, relevant] = await Promise.all([
      this.options.memoryStore.list({ status: ['active', 'candidate'], limit: 500 }),
      this.relevantMemories(input),
    ])
    const byId = new Map<string, MemoryEntry>()
    for (const entry of [...relevant, ...listed])
      byId.set(entry.id, entry)
    const existing = [...byId.values()]

    return this.options.memoryStore.transaction(() => {
      const saved = this.applyWithSnapshot(input, parsed, idempotencyKey, existing)
      if (jobId)
        this.jobStore?.complete(jobId, saved)
      return saved
    })
  }

  private applyWithSnapshot(
    input: MemoryExtractionInput,
    parsed: ExtractionResponse,
    idempotencyKey: string,
    existing: MemoryEntry[],
  ): number {
    let saved = 0
    const existingDescriptions = existing.map(entry => entry.description)
    const existingBodies = existing.map(entry => entry.body)
    const claimedTargets = new Map<string, string>()
    const explicitRemember = /记住|别忘|记一下|提醒我|以后记得/.test(input.userMessage.content)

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

    for (const [index, candidate] of parsed.memories.slice(0, this.options.maxCandidates).entries()) {
      if (candidate.action === 'ignore')
        continue
      const text = `${candidate.description}\n${candidate.body}`
      if (isSensitiveFact(text))
        continue

      const description = (candidate.description || candidate.body.slice(0, 80)).slice(0, 150)
      let action: MemoryExtractionAction = candidate.action
      let target = candidate.targetMemoryId
        ? this.options.memoryStore.readNow(candidate.targetMemoryId)
        : undefined
      let related = [...new Set(candidate.relatedMemoryIds)]
        .filter(id => id !== target?.id)
        .map(id => this.options.memoryStore.readNow(id))
        .filter((entry): entry is MemoryEntry => entry !== undefined)
      let reason = candidate.reason

      // A second candidate in the same turn replacing the same old fact would
      // leave two "current" versions. Turn it into a conflict against the
      // first replacement instead of letting both go active.
      const claimedBy = target ? claimedTargets.get(target.id) : undefined
      if (claimedBy && action !== 'create') {
        action = 'conflict'
        related = [this.options.memoryStore.readNow(claimedBy)].filter(
          (entry): entry is MemoryEntry => entry !== undefined,
        )
        target = undefined
        reason = reason || '同一轮里已有另一条记忆替代了同一旧事实，需要确认保留哪一条。'
      }
      else if (action !== 'create' && action !== 'conflict' && !target && related.length === 0) {
        // The model named a target that does not exist (or none at all).
        // Never silently create a second current fact: ask the user.
        action = 'conflict'
        reason = reason || '提取结果指向的旧记忆不存在，需要确认这条新事实。'
      }
      else if (target && (target.status === 'superseded' || target.status === 'corrected')) {
        action = 'conflict'
        related = [
          ...(target.supersededBy
            ? [this.options.memoryStore.readNow(target.supersededBy)].filter(
                (entry): entry is MemoryEntry => entry !== undefined,
              )
            : [target]),
          ...related,
        ]
        target = undefined
        reason = reason || '旧记忆已经被替代，需要确认新说法是否仍成立。'
      }

      if (action === 'create') {
        const fallback = this.fallbackConflict(candidate, description, existing)
        if (fallback) {
          action = 'conflict'
          target = fallback
          reason = reason || '新说法带有状态变化，和已有记忆可能冲突，需要确认。'
        }
      }

      const targets = [...new Map(
        [...(target ? [target] : []), ...related].map(entry => [entry.id, entry]),
      ).values()]

      const duplicateOf = (entries: MemoryEntry[]) => (
        isNearDuplicateFact(description, entries.map(entry => entry.description))
        || isNearDuplicateFact(candidate.body, entries.map(entry => entry.body))
      )
      if (action === 'create' && duplicateOf(existing))
        continue
      if ((action === 'update' || action === 'correct' || action === 'conflict') && target && duplicateOf([target]))
        continue
      if (action === 'merge' && target && related.length === 0 && duplicateOf([target]))
        continue
      if (this.options.memoryStore.isSuppressedNow(description, candidate.body))
        continue

      const typeDefaults = defaults[candidate.type]
      const confidence = clamp01(candidate.confidence)
      const sensitivity = candidate.sensitivity === 'sensitive' || isLifeSensitiveFact(text)
        ? 'sensitive'
        : 'normal'
      const { evidence, sourceMessageIds } = this.evidenceFor(input, candidate)
      const referenceTime = input.userMessage.createdAt ?? Date.now()
      const modelTimezone = candidate.timezone && isValidTimezone(candidate.timezone)
        ? candidate.timezone
        : DEFAULT_MEMORY_TIMEZONE
      const userText = [
        ...(input.recent ?? []).filter(message => message.role === 'user').map(message => message.content),
        input.userMessage.content,
      ].join('\n')
      const modelExpression = candidate.temporalExpression?.trim() || undefined
      const modelTemporalGrounded = !modelExpression
        || normalizeQuote(userText).includes(normalizeQuote(modelExpression))
        || normalizeQuote(evidence).includes(normalizeQuote(modelExpression))
      // Explicit Chinese relative wording is parsed deterministically; the
      // model fills gaps but does not get to move “下周二” to another day.
      const parsedTemporal = parseChineseTemporal(evidence, referenceTime, {
        type: candidate.type,
        timezone: modelTimezone,
      }) ?? (modelExpression
        ? parseChineseTemporal(modelExpression, referenceTime, {
            type: candidate.type,
            timezone: modelTimezone,
          })
        : undefined)
      const modelTemporal = modelTemporalGrounded
        ? {
            eventAt: parseTemporalDate(candidate.eventAt, modelTimezone),
            dueAt: parseTemporalDate(candidate.dueAt, modelTimezone),
            validFrom: parseTemporalDate(candidate.validFrom, modelTimezone),
            validUntil: parseTemporalDate(candidate.validUntil, modelTimezone),
            temporalStatus: candidate.temporalStatus ?? undefined,
            temporalExpression: modelExpression,
            temporalPrecision: candidate.temporalPrecision ?? undefined,
            timezone: modelTimezone,
            recurrence: candidate.recurrence
              ? {
                  frequency: candidate.recurrence.frequency,
                  interval: candidate.recurrence.interval,
                  ...(parseTemporalDate(candidate.recurrence.until, modelTimezone)
                    ? { until: parseTemporalDate(candidate.recurrence.until, modelTimezone) }
                    : {}),
                }
              : undefined,
          }
        : {}
      const temporal = {
        eventAt: parsedTemporal?.eventAt ?? modelTemporal.eventAt
          ?? (action === 'correct' ? target?.eventAt : undefined),
        dueAt: parsedTemporal?.dueAt ?? modelTemporal.dueAt
          ?? (action === 'correct' ? target?.dueAt : undefined),
        validFrom: parsedTemporal?.validFrom ?? modelTemporal.validFrom
          ?? (action === 'correct' ? target?.validFrom : undefined)
          ?? referenceTime,
        validUntil: parsedTemporal?.validUntil ?? modelTemporal.validUntil
          ?? (action === 'correct' ? target?.validUntil : undefined),
        temporalStatus: parsedTemporal?.temporalStatus ?? modelTemporal.temporalStatus
          ?? (action === 'correct' ? target?.temporalStatus : undefined),
        temporalExpression: parsedTemporal?.temporalExpression ?? modelTemporal.temporalExpression
          ?? (action === 'correct' ? target?.temporalExpression : undefined),
        temporalPrecision: parsedTemporal?.temporalPrecision ?? modelTemporal.temporalPrecision
          ?? (action === 'correct' ? target?.temporalPrecision : undefined),
        timezone: parsedTemporal?.timezone ?? modelTemporal.timezone
          ?? (action === 'correct' ? target?.timezone : undefined),
        recurrence: parsedTemporal?.recurrence ?? modelTemporal.recurrence
          ?? (action === 'correct' ? target?.recurrence : undefined),
      }
      // Cancellation/completion language aimed at an existing scheduled item
      // should close that item even if the model phrased it as an update.
      if (target && /取消|不用了|不去了|已经交了|已经完成|办完了|做完了/.test(input.userMessage.content)) {
        temporal.temporalStatus = /取消|不用了|不去了/.test(input.userMessage.content)
          ? 'cancelled'
          : 'done'
      }
      const forceCandidate = action === 'conflict'
      const pendingAction: MemoryPendingAction | undefined = action === 'create'
        ? undefined
        : {
            action,
            ...(target ? { targetMemoryId: target.id } : {}),
            relatedMemoryIds: related.map(entry => entry.id),
            ...(reason ? { reason } : {}),
          }
      const deterministicId = `extract-${sha256Hex(
        `${idempotencyKey}\n${index}\n${description}\n${candidate.body}`,
      ).slice(0, 32)}`

      try {
        const entry = this.options.memoryStore.writeNow({
          id: deterministicId,
          type: candidate.type,
          level: clampLevel(candidate.level ?? target?.level ?? typeDefaults.level),
          description,
          body: candidate.body,
          confidence,
          importance: clamp01(candidate.importance ?? target?.importance ?? typeDefaults.importance),
          stability: candidate.stability ?? target?.stability ?? typeDefaults.stability,
          sensitivity,
          needsConfirmation: forceCandidate || candidate.needsConfirmation,
          ...(forceCandidate ? { status: 'candidate' as const } : {}),
          sourceMessageIds,
          evidence,
          ...(pendingAction ? { pendingAction } : {}),
          tags: [...new Set([...candidate.tags, ...(target?.tags ?? [])])].slice(0, 8),
          validFrom: temporal.validFrom,
          ...(temporal.validUntil ? { validUntil: temporal.validUntil } : {}),
          ...(temporal.eventAt ? { eventAt: temporal.eventAt } : {}),
          ...(temporal.dueAt ? { dueAt: temporal.dueAt } : {}),
          ...(temporal.temporalStatus ? { temporalStatus: temporal.temporalStatus } : {}),
          ...(temporal.temporalExpression ? { temporalExpression: temporal.temporalExpression } : {}),
          ...(temporal.temporalPrecision ? { temporalPrecision: temporal.temporalPrecision } : {}),
          ...(temporal.timezone ? { timezone: temporal.timezone } : {}),
          ...(temporal.recurrence ? { recurrence: temporal.recurrence } : {}),
          source: 'extractor',
          explicitUserRequest: explicitRemember,
        })

        if (entry.status === 'active' && action !== 'create' && action !== 'conflict') {
          const relation = action === 'correct'
            ? 'corrects'
            : action === 'merge'
              ? 'merged_into'
              : 'supersedes'
          const oldStatus = action === 'correct' ? 'corrected' : 'superseded'
          for (const old of targets)
            this.options.memoryStore.supersedeNow(old.id, entry.id, relation, oldStatus)
        }
        // If policy made the replacement a candidate, pendingAction stays on
        // it and confirm() retires the old fact in the same transaction.

        for (const old of targets)
          claimedTargets.set(old.id, entry.id)
        existingDescriptions.push(description)
        existingBodies.push(candidate.body)
        existing.push(entry)
        saved += 1
      }
      catch (error) {
        // One blocked candidate (hard-sensitive, suppressed) must not lose
        // the rest of the turn or the relationship effect.
        console.warn('[memory] Failed to save extracted candidate:', error)
      }
    }

    return saved
  }
}
