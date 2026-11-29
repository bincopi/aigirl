import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'

import { estimateRequestTokens, estimateTokens, getMessageKey, normalizeAssistantText, pruneContext, REQUEST_OVERHEAD_TOKENS } from '@aigirl/shared'

import { character } from '../character'
import { env } from '../env'
import { formatShareContext, formatSleepReply } from '../life/share'
import { buildSystemPrompt, formatGapToNext, formatMessageTimestamp } from '../prompt'
import { formatRelationshipShifts } from '../relationship/shifts'
import { conversationContextSchema, historyMessageSchema } from './schemas'

import type { EmotionName, MemoryEntry, MemoryStore } from '@aigirl/shared'
import type { OpenAICompatibleRuntime } from '../chat/openai'
import type { ContextCompactorLike } from '../context/compactor'
import type { SqliteConversationStore } from '../conversation/sqlite-store'
import type { LifeEngine } from '../life/engine'
import type { QueuedShare } from '../life/store'
import type { MemoryExtractor } from '../memory/extractor'
import type { SqliteRelationshipStore } from '../relationship/sqlite-store'

const chatSchema = z.object({
  messages: z.array(historyMessageSchema).min(1).max(300),
  context: conversationContextSchema.optional(),
  conversationId: z.string().trim().max(160).optional(),
  assistantMessageId: z.string().trim().max(160).optional(),
  model: z.string().trim().max(160).optional(),
  temperature: z.number().min(0).max(2).optional(),
  userName: z.string().trim().max(40).optional(),
  autoCompact: z.boolean().optional(),
})

function hydrateStoredMessages(messages: z.infer<typeof chatSchema>['messages']) {
  return messages.map(message => ({
    id: message.id ?? crypto.randomUUID(),
    role: message.role,
    content: message.content,
    createdAt: message.createdAt ?? Date.now(),
  }))
}

export function createChatRoute(
  runtime: OpenAICompatibleRuntime,
  memoryStore: MemoryStore,
  compactor: ContextCompactorLike,
  conversationStore: SqliteConversationStore,
  memoryExtractor: MemoryExtractor,
  relationshipStore: SqliteRelationshipStore,
  lifeEngine: LifeEngine,
) {
  const route = new Hono()

  route.post('/', async (c) => {
    const parsed = chatSchema.safeParse(await c.req.json().catch(() => undefined))
    if (!parsed.success) {
      return c.json({
        error: {
          code: 'INVALID_REQUEST',
          message: '消息格式不正确。',
          issues: parsed.error.flatten(),
        },
      }, 400)
    }

    const storedMessages = hydrateStoredMessages(parsed.data.messages)
    // Drop covered ids whose messages already left the payload, so legacy
    // oversized lists recover instead of failing every request.
    const requestContext = pruneContext(parsed.data.context, parsed.data.messages)
    const latestUser = [...storedMessages].reverse().find(message => message.role === 'user')
    let latestUserIndex = -1
    for (let index = storedMessages.length - 1; index >= 0; index -= 1) {
      if (storedMessages[index]?.role === 'user') {
        latestUserIndex = index
        break
      }
    }
    let previousUserIndex = -1
    for (let index = latestUserIndex - 1; index >= 0; index -= 1) {
      if (storedMessages[index]?.role === 'user') {
        previousUserIndex = index
        break
      }
    }
    const previousInteraction = previousUserIndex >= 0
      ? storedMessages[latestUserIndex - 1] ?? storedMessages[previousUserIndex]
      : undefined
    const lastInteractionAt = previousInteraction?.createdAt
    const elapsedMs = lastInteractionAt
      ? Math.max(0, (latestUser?.createdAt ?? Date.now()) - lastInteractionAt)
      : undefined
    const conversationId = parsed.data.conversationId?.trim() || 'local-default'
    const assistantMessageId = parsed.data.assistantMessageId?.trim() || crypto.randomUUID()

    conversationStore.ensureConversation(conversationId, character.id)
    for (const message of storedMessages) {
      conversationStore.upsertMessage({
        id: message.id,
        conversationId,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt,
      })
    }

    let memories: MemoryEntry[] = (await memoryStore.search({
      text: latestUser?.content ?? '',
      limit: 8,
    })).map(item => item.memory)
    const now = new Date()

    // She is asleep. Do not wake the model to role-play a sleeping person: the
    // reply is a short fixed line, and the message is still stored so it is not
    // lost when she gets up.
    let sleepNotice: string | undefined
    try {
      const window = lifeEngine.sleepWindow(now)
      if (window.asleep)
        sleepNotice = formatSleepReply(window.wakeAt)
    }
    catch (error) {
      console.warn('[life] Sleep check failed:', error)
    }

    if (sleepNotice) {
      // Store it as a real assistant turn so the transcript stays complete and
      // she can refer to it after waking. The reply is system-generated, so no
      // memory extraction runs on it.
      conversationStore.upsertMessage({
        id: assistantMessageId,
        conversationId,
        role: 'assistant',
        content: sleepNotice,
        createdAt: now.getTime(),
      })

      c.header('Cache-Control', 'no-cache, no-transform')
      c.header('X-Accel-Buffering', 'no')
      return streamSSE(c, async (stream) => {
        await stream.writeSSE({
          data: JSON.stringify({ type: 'text', text: sleepNotice }),
        })
        await stream.writeSSE({
          data: JSON.stringify({ type: 'done', asleep: true }),
        })
      })
    }

    const relationship = relationshipStore.get(character.id)
    // Internal only: the model gets a sense of recent change, never the score.
    const relationshipHistory = formatRelationshipShifts({
      shifts: relationshipStore.recentShifts(character.id, 6),
      now: now.getTime(),
    })
    let lifeContext: string | undefined
    let gapContext: string | undefined
    let pendingShares: QueuedShare[] = []
    try {
      const lifeView = lifeEngine.getChatView(now)
      lifeContext = lifeView.context
      pendingShares = lifeView.shares
      gapContext = formatGapToNext(now, lifeView.nextStartAt)
    }
    catch (error) {
      console.warn('[life] Context advance failed:', error)
    }
    const shareContext = formatShareContext({ items: pendingShares, now })

    const baseSystemPrompt = buildSystemPrompt({
      character,
      memories,
      userName: parsed.data.userName,
      now,
      lastInteractionAt,
      elapsedMs,
      relationship,
      lifeContext,
      relationshipHistory,
      shareContext,
      gapContext,
    })
    // System prompt and framing only. History messages are counted by the
    // compactor from the same payload it decides to cut, so passing a total
    // here would double-count them and compact on every single turn.
    const basePromptTokens = estimateTokens(baseSystemPrompt) + REQUEST_OVERHEAD_TOKENS
    const autoCompact = env.AUTO_COMPACT && (parsed.data.autoCompact ?? true)
    const inspection = compactor.inspect({
      messages: parsed.data.messages,
      context: requestContext,
      basePromptTokens,
      autoCompact,
    })

    c.header('Cache-Control', 'no-cache, no-transform')
    c.header('X-Accel-Buffering', 'no')

    return streamSSE(c, async (stream) => {
      let closed = false
      stream.onAbort(() => {
        closed = true
      })

      try {
        let context = requestContext
        let warning: string | undefined
        let warningEmitted = false

        if (inspection.shouldCompact) {
          await stream.writeSSE({
            data: JSON.stringify({
              type: 'tool',
              name: 'context_compaction',
              status: 'start',
            }),
          })

          const result = await compactor.compact({
            messages: parsed.data.messages,
            context: requestContext,
            basePromptTokens,
            autoCompact,
          })
          context = result.context
          warning = result.warning

          if (result.compacted) {
            await stream.writeSSE({
              data: JSON.stringify({
                type: 'tool',
                name: 'context_compaction',
                status: 'done',
              }),
            })
            await stream.writeSSE({
              data: JSON.stringify({
                type: 'context-summary',
                context: result.context,
                compactedCount: result.compactedCount,
                factsSaved: result.factsSaved,
              }),
            })
            if (result.warning) {
              await stream.writeSSE({
                data: JSON.stringify({
                  type: 'tool',
                  name: 'context_compaction',
                  status: 'error',
                  detail: result.warning,
                }),
              })
            }
            if (result.factsSaved > 0) {
              memories = (await memoryStore.search({
                text: latestUser?.content ?? '',
                limit: 8,
              })).map(item => item.memory)
            }
          }
          else {
            await stream.writeSSE({
              data: JSON.stringify({
                type: 'tool',
                name: 'context_compaction',
                status: 'error',
                detail: warning || '没有可整理的较早对话。',
              }),
            })
            warningEmitted = true
          }
        }

        const systemPrompt = buildSystemPrompt({
          character,
          memories,
          summary: context?.summary,
          userName: parsed.data.userName,
          now,
          lastInteractionAt,
          elapsedMs,
          relationship,
          lifeContext,
          relationshipHistory,
          shareContext,
          gapContext,
        })
        const covered = new Set(context?.coveredMessageIds ?? [])
        let modelMessages = parsed.data.messages.filter((message, index) => (
          !covered.has(getMessageKey(message, index))
        ))

        let timedMessages = modelMessages.map(message => ({
          ...message,
          content: message.createdAt
            ? `[${formatMessageTimestamp(message.createdAt)}] ${message.content}`
            : message.content,
        }))
        let estimatedModelTokens = estimateRequestTokens({
          systemPrompt,
          messages: timedMessages,
        })
        if (estimatedModelTokens > env.CONTEXT_BUDGET_TOKENS && modelMessages.length > env.KEEP_RECENT_MESSAGES) {
          modelMessages = modelMessages.slice(-env.KEEP_RECENT_MESSAGES)
          timedMessages = modelMessages.map(message => ({
            ...message,
            content: message.createdAt
              ? `[${formatMessageTimestamp(message.createdAt)}] ${message.content}`
              : message.content,
          }))
          estimatedModelTokens = estimateRequestTokens({
            systemPrompt,
            messages: timedMessages,
          })
          warning ??= `上下文超过预算，已只发送最近 ${env.KEEP_RECENT_MESSAGES} 条消息。`
        }

        if (warning && !warningEmitted) {
          await stream.writeSSE({
            data: JSON.stringify({
              type: 'tool',
              name: 'context_compaction',
              status: 'error',
              detail: warning,
            }),
          })
        }

        let assistantReplyText = ''
        let lastEmotion: EmotionName | undefined
        let truncated = false

        for await (const event of runtime.stream({
          systemPrompt,
          messages: timedMessages,
          model: parsed.data.model,
          temperature: parsed.data.temperature,
          signal: c.req.raw.signal,
        })) {
          if (closed || c.req.raw.signal.aborted)
            break

          if (event.type === 'text')
            assistantReplyText += event.text
          if (event.type === 'emotion')
            lastEmotion = event.emotion
          if (event.type === 'done' && event.truncated)
            truncated = true

          await stream.writeSSE({
            data: JSON.stringify(event),
          })
        }

        const normalizedReply = normalizeAssistantText(assistantReplyText)
        // A truncated reply is still shown in the UI, but it is not a finished
        // turn: persisting it would create a fake assistant message in history,
        // and extracting from a half sentence invites wrong memories.
        if (normalizedReply && !truncated && !c.req.raw.signal.aborted) {
          conversationStore.upsertMessage({
            id: assistantMessageId,
            conversationId,
            role: 'assistant',
            content: normalizedReply,
            createdAt: Date.now(),
            ...(lastEmotion ? { emotion: lastEmotion } : {}),
          })

          // Count the offer whether or not she used it. An item that keeps not
          // fitting quietly ages out instead of being retried every turn.
          if (pendingShares.length > 0) {
            try {
              lifeEngine.markSharesOffered(pendingShares.slice(0, 2).map(item => item.eventId))
            }
            catch (error) {
              console.warn('[life] Failed to mark shares as offered:', error)
            }
          }

          if (latestUser) {
            void memoryExtractor.extract({
              userMessage: {
                id: latestUser.id,
                content: latestUser.content,
                createdAt: latestUser.createdAt,
              },
              assistantMessage: {
                id: assistantMessageId,
                content: normalizedReply,
                createdAt: Date.now(),
                ...(lastEmotion ? { emotion: lastEmotion } : {}),
              },
              // Gives short messages surrounding context so extraction can be
              // batched instead of burning a call on every one-liner.
              recent: storedMessages
                .filter(message => message.id !== latestUser.id)
                .slice(-6)
                .map(message => ({
                  id: message.id,
                  role: message.role,
                  content: message.content,
                })),
            }).catch((error) => {
              console.warn('[memory] Extraction failed:', error)
            })
          }
        }
      }
      catch (error) {
        if (!closed && !c.req.raw.signal.aborted) {
          await stream.writeSSE({
            data: JSON.stringify({
              type: 'error',
              code: 'CHAT_FAILED',
              message: error instanceof Error ? error.message : '聊天请求失败。',
            }),
          })
        }
      }
    })
  })

  return route
}
