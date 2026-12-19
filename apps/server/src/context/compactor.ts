import type OpenAI from 'openai'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'

import type {
  ChatHistoryMessage,
  CompactResponse,
  ConversationContext,
  MemoryStore,
} from '@aigirl/shared'

import {
  estimateMessagesTokens,
  estimateTokens,
  getMessageKey,
  pruneCoveredMessageIds,
} from '@aigirl/shared'

import {
  buildCompactionUserPrompt,
  COMPACTION_SYSTEM_PROMPT,
  composeSummary,
  isLifeSensitiveFact,
  isNearDuplicateFact,
  isSensitiveFact,
  parseSummaryPayload,
} from './summary'
import { parseChineseTemporal } from '../memory/temporal'
import { usageFromProvider } from '../usage'
import type { ModelUsageStore } from '../usage'

export interface ContextCompactionInput {
  messages: ChatHistoryMessage[]
  context?: ConversationContext | undefined
  /**
   * Everything in the request that is not a history message: the system prompt,
   * request framing, timestamps. Passing message tokens here as well would
   * count them twice and make every turn look like it is over budget.
   */
  basePromptTokens: number
  force?: boolean
  autoCompact?: boolean
}

export interface ContextCompactionPreview {
  shouldCompact: boolean
  estimatedTokens: number
  compactableCount: number
}

export interface ContextCompactorLike {
  inspect(input: ContextCompactionInput): ContextCompactionPreview
  compact(input: ContextCompactionInput): Promise<CompactResponse>
}

interface ContextCompactorOptions {
  client?: OpenAI | undefined
  defaultModel: string
  summaryModel?: string | undefined
  memoryStore: MemoryStore
  autoCompact: boolean
  budgetTokens: number
  targetTokens: number
  keepRecentMessages: number
  summaryMaxTokens: number
  usageStore?: ModelUsageStore | undefined
}

interface KeyedMessage extends ChatHistoryMessage {
  key: string
  originalIndex: number
}

function emptyContext(): ConversationContext {
  return {
    summary: '',
    coveredMessageIds: [],
    version: 0,
    estimatedTokens: 0,
    updatedAt: 0,
  }
}

function normalizeContext(context?: ConversationContext): ConversationContext {
  return context
    ? {
        summary: context.summary ?? '',
        coveredMessageIds: [...new Set(context.coveredMessageIds ?? [])],
        version: Number.isFinite(context.version) ? context.version : 0,
        estimatedTokens: Number.isFinite(context.estimatedTokens) ? context.estimatedTokens : 0,
        updatedAt: Number.isFinite(context.updatedAt) ? context.updatedAt : 0,
      }
    : emptyContext()
}

function keyedMessages(messages: ChatHistoryMessage[]): KeyedMessage[] {
  return messages.map((message, index) => ({
    ...message,
    key: getMessageKey(message, index),
    originalIndex: index,
  }))
}

function uncoveredMessages(
  messages: ChatHistoryMessage[],
  context: ConversationContext,
): KeyedMessage[] {
  const covered = new Set(context.coveredMessageIds)
  return keyedMessages(messages).filter(message => !covered.has(message.key))
}

export class OpenAIContextCompactor implements ContextCompactorLike {
  readonly keepRecentMessages: number

  constructor(private readonly options: ContextCompactorOptions) {
    this.keepRecentMessages = options.keepRecentMessages
  }

  inspect(input: ContextCompactionInput): ContextCompactionPreview {
    const context = normalizeContext(input.context)
    const uncovered = uncoveredMessages(input.messages, context)
    const estimatedTokens = input.basePromptTokens
      + estimateTokens(context.summary)
      + estimateMessagesTokens(uncovered)
    const compactableCount = Math.max(0, uncovered.length - this.options.keepRecentMessages)
    const autoCompact = input.autoCompact ?? this.options.autoCompact
    const overBudget = estimatedTokens > this.options.budgetTokens

    return {
      shouldCompact: (input.force === true || (autoCompact && overBudget)) && compactableCount > 0,
      estimatedTokens,
      compactableCount,
    }
  }

  async compact(input: ContextCompactionInput): Promise<CompactResponse> {
    const context = normalizeContext(input.context)
    const preview = this.inspect(input)

    if (!preview.shouldCompact) {
      return {
        context: {
          ...context,
          estimatedTokens: preview.estimatedTokens,
        },
        compacted: false,
        compactedCount: 0,
        factsSaved: 0,
      }
    }

    if (!this.options.client) {
      return {
        context: {
          ...context,
          estimatedTokens: preview.estimatedTokens,
        },
        compacted: false,
        compactedCount: 0,
        factsSaved: 0,
        warning: '模型未配置，无法整理较早的对话。',
      }
    }

    const uncovered = uncoveredMessages(input.messages, context)
    const toCompact = uncovered.slice(0, preview.compactableCount)
    if (toCompact.length === 0) {
      return {
        context: {
          ...context,
          estimatedTokens: preview.estimatedTokens,
        },
        compacted: false,
        compactedCount: 0,
        factsSaved: 0,
      }
    }

    let summary = context.summary
    let coveredMessageIds = [...context.coveredMessageIds]
    let factsSaved = 0
    let newlyCoveredCount = 0
    let warning: string | undefined
    let remaining = toCompact
    let batches = 0

    while (remaining.length > 0 && batches < 5) {
      const batch = remaining.slice(0, 60)
      let payload

      try {
        payload = await this.summarizeBatch(summary, batch)
      }
      catch (error) {
        warning = error instanceof Error
          ? `上下文整理失败：${error.message.slice(0, 160)}`
          : '上下文整理失败，已继续使用旧摘要和最近对话。'
        break
      }

      if (!payload) {
        warning = '上下文整理没有返回有效摘要，已继续使用旧摘要和最近对话。'
        break
      }

      summary = composeSummary(payload)
      coveredMessageIds = [...new Set([
        ...coveredMessageIds,
        ...batch.map(message => message.key),
      ])]
      newlyCoveredCount += batch.length
      factsSaved += await this.saveFacts(
        payload.facts,
        batch.map(message => message.key),
        Math.max(...batch.map(message => message.createdAt ?? 0)) || Date.now(),
      )
      remaining = remaining.slice(batch.length)
      batches += 1

      const remainingForEstimate = input.messages.filter((message, index) => (
        !coveredMessageIds.includes(getMessageKey(message, index))
      ))
      const estimatedAfterBatch = input.basePromptTokens
        + estimateTokens(summary)
        + estimateMessagesTokens(remainingForEstimate)
      if (estimatedAfterBatch <= this.options.targetTokens)
        break
    }

    if (newlyCoveredCount === 0) {
      return {
        context: {
          ...context,
          estimatedTokens: preview.estimatedTokens,
        },
        compacted: false,
        compactedCount: 0,
        factsSaved: 0,
        warning,
      }
    }

    const remainingForEstimate = input.messages.filter((message, index) => (
      !coveredMessageIds.includes(getMessageKey(message, index))
    ))
    const estimatedTokens = input.basePromptTokens
      + estimateTokens(summary)
      + estimateMessagesTokens(remainingForEstimate)

    if (estimatedTokens > this.options.budgetTokens && !warning)
      warning = '摘要已更新，但上下文仍超过预算；这次会优先保留最近对话。'

    return {
      context: {
        summary,
        coveredMessageIds: pruneCoveredMessageIds(coveredMessageIds, input.messages),
        version: context.version + 1,
        estimatedTokens,
        updatedAt: Date.now(),
      },
      compacted: true,
      compactedCount: newlyCoveredCount,
      factsSaved,
      ...(warning ? { warning } : {}),
    }
  }

  private async summarizeBatch(previousSummary: string, messages: KeyedMessage[]) {
    if (!this.options.client)
      return undefined

    const requestMessages: ChatCompletionMessageParam[] = [
      {
        role: 'system',
        content: COMPACTION_SYSTEM_PROMPT,
      },
      {
        role: 'user',
        content: buildCompactionUserPrompt({
          previousSummary,
          messages: messages.map(message => ({
            role: message.role,
            content: message.content,
          })),
        }),
      },
    ]

    const completion = await this.options.client.chat.completions.create({
      model: this.options.summaryModel || this.options.defaultModel,
      messages: requestMessages,
      temperature: 0.2,
      max_tokens: this.options.summaryMaxTokens,
      stream: false,
    })

    this.options.usageStore?.record({
      kind: 'compaction',
      model: this.options.summaryModel || this.options.defaultModel,
      ...usageFromProvider(completion.usage),
    })
    const content = completion.choices[0]?.message?.content
    if (typeof content !== 'string' || !content.trim())
      return undefined

    return parseSummaryPayload(content)
  }

  private async saveFacts(
    facts: Array<{
      description: string
      body: string
      type?: 'identity' | 'preference' | 'event' | 'relationship' | 'boundary' | 'promise' | 'profile' | 'state' | 'other'
      temporalExpression?: string | null | undefined
      tags?: string[] | undefined
    }>,
    sourceMessageIds: string[],
    referenceTime = Date.now(),
  ): Promise<number> {
    if (facts.length === 0)
      return 0

    const existing = await this.options.memoryStore.list({
      status: ['active', 'candidate'],
      limit: 500,
    })
    const descriptions = existing.map(entry => entry.description)
    const bodies = existing.map(entry => entry.body)
    let saved = 0

    for (const fact of facts.slice(0, 3)) {
      const body = fact.body.trim()
      if (!body || isSensitiveFact(`${fact.description}\n${body}`))
        continue

      const description = (fact.description.trim() || body.slice(0, 80)).slice(0, 150)
      if (isNearDuplicateFact(description, descriptions) || isNearDuplicateFact(body, bodies))
        continue
      if (await this.options.memoryStore.isSuppressed(description, body))
        continue

      try {
        const type = fact.type ?? 'other'
        const temporal = parseChineseTemporal(
          fact.temporalExpression || `${description}\n${body}`,
          referenceTime,
          { type },
        )
        await this.options.memoryStore.write({
          type,
          level: type === 'promise' || type === 'boundary' ? 3 : 2,
          description,
          body,
          status: 'candidate',
          confidence: 0.7,
          importance: type === 'promise' ? 0.9 : 0.5,
          stability: type === 'promise' ? 365 : 90,
          sensitivity: isLifeSensitiveFact(`${description}\n${body}`) ? 'sensitive' : 'normal',
          needsConfirmation: true,
          sourceMessageIds,
          tags: [...new Set([
            ...(fact.tags ?? []),
            type,
            ...(temporal?.temporalExpression ? [temporal.temporalExpression] : []),
          ])].slice(0, 8),
          ...(temporal?.validFrom ? { validFrom: temporal.validFrom } : {}),
          ...(temporal?.validUntil ? { validUntil: temporal.validUntil } : {}),
          ...(temporal?.eventAt ? { eventAt: temporal.eventAt } : {}),
          ...(temporal?.dueAt ? { dueAt: temporal.dueAt } : {}),
          ...(temporal?.temporalStatus ? { temporalStatus: temporal.temporalStatus } : {}),
          ...(temporal?.temporalExpression ? { temporalExpression: temporal.temporalExpression } : {}),
          ...(temporal?.temporalPrecision ? { temporalPrecision: temporal.temporalPrecision } : {}),
          ...(temporal?.timezone ? { timezone: temporal.timezone } : {}),
          ...(temporal?.recurrence ? { recurrence: temporal.recurrence } : {}),
          source: 'compactor',
        })
        descriptions.push(description)
        bodies.push(body)
        saved += 1
      }
      catch (error) {
        console.warn('[context] Failed to save extracted fact:', error)
      }
    }

    return saved
  }
}
