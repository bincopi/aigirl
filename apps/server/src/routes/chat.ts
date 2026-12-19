import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'

import { estimateRequestTokens, estimateTokens, getMessageKey, normalizeAssistantText, pruneContext, REQUEST_OVERHEAD_TOKENS } from '@aigirl/shared'

import { toBase64 } from '../bytes'
import { formatShareContext, formatSleepReply } from '../life/share'
import { buildSystemPrompt, formatGapToNext, formatMessageTimestamp } from '../prompt'
import { formatRelationshipShifts } from '../relationship/shifts'
import { conversationContextSchema, historyMessageSchema } from './schemas'

import type { ChatAttachment, EmotionName, MemoryEntry } from '@aigirl/shared'
import type { AttachmentStoreLike } from '../attachments/types'
import type { QueuedShare } from '../life/store'
import type { AppEnv } from '../runtime'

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
    ...(message.attachments?.length ? { attachments: message.attachments } : {}),
  }))
}

function attachmentLabel(attachment: ChatAttachment): string {
  const kind = attachment.kind === 'image'
    ? '图片'
    : attachment.kind === 'text'
      ? '文本文件'
      : '文件'
  return `[${kind}：${attachment.name}]`
}

/**
 * Rewrite history into what the model actually sees.
 *
 * Text files are inlined, images are attached as data URLs, and everything else
 * is named. Only the newest user turn gets its bytes sent: resending every past
 * photo would multiply the request size for no benefit, so older turns keep
 * their file names as context.
 */
async function preparePromptMessages(input: {
  messages: ReturnType<typeof hydrateStoredMessages>
  latestUserIndex: number
  characterId: string
  store: AttachmentStoreLike
  imageSummaries?: Map<string, string> | undefined
}): Promise<{
  promptMessages: Array<{
    id: string
    role: 'user' | 'assistant'
    content: string
    createdAt: number
    attachments?: ChatAttachment[]
  }>
  images: Map<string, string>
}> {
  const images = new Map<string, string>()
  const promptMessages: Array<{
    id: string
    role: 'user' | 'assistant'
    content: string
    createdAt: number
    attachments?: ChatAttachment[]
  }> = []

  for (const [index, message] of input.messages.entries()) {
    const attachments = message.role === 'user' ? (message.attachments ?? []) : []
    if (attachments.length === 0) {
      promptMessages.push({ ...message })
      continue
    }

    const isLatest = index === input.latestUserIndex
    const parts: string[] = []
    for (const attachment of attachments) {
      // An image carries its own label only for older turns; the newest one is
      // sent as pixels and needs no placeholder text.
      if (attachment.kind === 'image' && isLatest) {
        const loaded = await input.store.load(input.characterId, attachment.id)
        if (loaded) {
          images.set(
            attachment.id,
            `data:${loaded.attachment.mimeType};base64,${toBase64(loaded.bytes)}`,
          )
          continue
        }
      }
      if (attachment.kind === 'text' && isLatest) {
        const text = await input.store.loadText(input.characterId, attachment, message.content)
        if (text !== undefined) {
          parts.push(`以下是文件「${attachment.name}」的内容：\n${text}\n（文件结束）`)
          continue
        }
      }
      const summary = input.imageSummaries?.get(attachment.id)
      parts.push(summary
        ? `[图片「${attachment.name}」内容：${summary}]`
        : attachmentLabel(attachment))
    }

    promptMessages.push({
      ...message,
      content: [message.content, ...parts].filter(part => part.trim().length > 0).join('\n'),
    })
  }

  return { promptMessages, images }
}

export function createChatRoute() {
  const route = new Hono<AppEnv>()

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

    const runtime = c.get('runtime')
    const userTimezone = c.req.header('x-user-timezone') || undefined
    const { config, character, memoryStore, lifeEngine, conversationStore, relationshipStore } = runtime

    const storedMessages = hydrateStoredMessages(parsed.data.messages)
    // Drop covered ids whose messages already left the payload, so legacy
    // oversized lists recover instead of failing every request.
    const requestContext = pruneContext(parsed.data.context, parsed.data.messages)
    if (requestContext?.summary) {
      try {
        c.get('runtime').conversationStore.saveContext(
          c.get('runtime').character.id,
          parsed.data.conversationId?.trim() || 'local-default',
          requestContext,
        )
      }
      catch { /* summary sync is best-effort */ }
    }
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

    const latestHasAttachments = (latestUser?.attachments?.length ?? 0) > 0
    if (!latestUser?.content.trim() && !latestHasAttachments) {
      return c.json({
        error: { code: 'EMPTY_MESSAGE', message: '消息不能为空。' },
      }, 400)
    }

    conversationStore.ensureConversation(conversationId, character.id)
    for (const message of storedMessages) {
      conversationStore.upsertMessage({
        id: message.id,
        conversationId,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt,
        ...(message.attachments?.length ? { attachments: message.attachments } : {}),
      })
    }

    const recallContext = storedMessages
      .slice(Math.max(0, latestUserIndex - 6), latestUserIndex)
      .map(message => message.content)
      .join('\n')
      .slice(-1200)
    const toolMode = /记住|别忘|记一下|提醒我|以后记得|忘掉|忘记这|删除.*记忆|改一下.*记忆|纠正.*记忆|记错了/.test(latestUser?.content ?? '')
      ? 'write' as const
      : 'read' as const
    let memories: MemoryEntry[] = (await memoryStore.search({
      text: latestUser?.content ?? '',
      contextText: recallContext,
      limit: 8,
    })).map(item => item.memory)
    if (c.req.header('x-shared-profile') === '1') {
      const known = new Set(memories.map(memory => memory.id))
      memories = [
        ...memories,
        ...memoryStore.sharedProfileMemories(2).filter(memory => !known.has(memory.id)),
      ].slice(0, 10)
    }
    const now = new Date()

    // She is asleep. Do not wake the model to role-play a sleeping person: the
    // reply is a short fixed line, and the message is still stored so it is not
    // lost when she gets up.
    let sleepNotice: string | undefined
    try {
      const window = lifeEngine.sleepWindow(now)
      if (window.asleep)
        sleepNotice = formatSleepReply(window.wakeAt, character.name)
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
      stickerStyle: character.stickerStyle,
      memories,
      memoryTokenBudget: config.memoryTokenBudget,
      userName: parsed.data.userName,
      now,
      lastInteractionAt,
      elapsedMs,
      relationship,
      lifeContext,
      relationshipHistory,
      shareContext,
      gapContext,
      hasAttachments: latestHasAttachments,
      userTimezone,
    })
    // System prompt and framing only. History messages are counted by the
    // compactor from the same payload it decides to cut, so passing a total
    // here would double-count them and compact on every single turn.
    const basePromptTokens = estimateTokens(baseSystemPrompt) + REQUEST_OVERHEAD_TOKENS
    const autoCompact = config.autoCompact && (parsed.data.autoCompact ?? true)
    const { compactor, runtime: modelRuntime, memoryExtractor } = runtime
    const inspection = compactor.inspect({
      messages: parsed.data.messages,
      context: requestContext,
      basePromptTokens,
      autoCompact,
    })

    const imageSummaries = new Map<string, string>()
    try {
      const rows = runtime.database.prepare(
        'SELECT attachment_id, summary FROM attachment_summaries WHERE character_id = ?',
      ).all(character.id) as Array<{ attachment_id: string, summary: string }>
      for (const row of rows)
        imageSummaries.set(row.attachment_id, row.summary)
    }
    catch { /* summaries are optional */ }
    const prepared = await preparePromptMessages({
      messages: storedMessages,
      latestUserIndex,
      characterId: character.id,
      store: runtime.attachmentStore,
      imageSummaries,
    })
    const promptByIndex = new Map(prepared.promptMessages.map((message, index) => [index, message]))
    const buildTimedMessages = (indexes: number[]) => indexes.map((index) => {
      const message = promptByIndex.get(index)!
      return {
        ...message,
        content: message.createdAt
          ? `[${formatMessageTimestamp(message.createdAt, userTimezone)}] ${message.content}`
          : message.content,
      }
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
            try {
              conversationStore.saveContext(character.id, conversationId, result.context)
            }
            catch { /* best-effort */ }
          }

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
                contextText: recallContext,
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
          stickerStyle: character.stickerStyle,
          memories,
          memoryTokenBudget: config.memoryTokenBudget,
          userTimezone,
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
          hasAttachments: latestHasAttachments,
        })
        const covered = new Set(context?.coveredMessageIds ?? [])
        const uncoveredIndexes = storedMessages
          .map((_message, index) => index)
          .filter(index => !covered.has(getMessageKey(parsed.data.messages[index]!, index)))
        let keptIndexes = uncoveredIndexes
        let timedMessages = buildTimedMessages(keptIndexes)
        let estimatedModelTokens = estimateRequestTokens({
          systemPrompt,
          messages: timedMessages,
          toolMode: config.enableMemoryTools ? toolMode : 'none',
        })
        if (estimatedModelTokens > config.contextBudgetTokens && keptIndexes.length > config.keepRecentMessages) {
          keptIndexes = keptIndexes.slice(-config.keepRecentMessages)
          timedMessages = buildTimedMessages(keptIndexes)
          estimatedModelTokens = estimateRequestTokens({
            systemPrompt,
            messages: timedMessages,
            toolMode: config.enableMemoryTools ? toolMode : 'none',
          })
          warning ??= `上下文超过预算，已只发送最近 ${config.keepRecentMessages} 条消息。`
        }
        const images = keptIndexes.includes(latestUserIndex) ? prepared.images : new Map<string, string>()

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

        // Top memories' bodies are injected directly: that is actual use.
        await memoryStore.reinforce(memories.slice(0, 3).map(memory => memory.id))
        let assistantReplyText = ''
        let lastEmotion: EmotionName | undefined
        let truncated = false

        for await (const event of modelRuntime.stream({
          systemPrompt,
          messages: timedMessages,
          images,
          model: parsed.data.model,
          temperature: parsed.data.temperature,
          signal: c.req.raw.signal,
          toolMode,
          memoryIds: memories.map(memory => memory.id),
          estimatedInputTokens: estimatedModelTokens,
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
            for (const [attachmentId, dataUrl] of prepared.images) {
              if (imageSummaries.has(attachmentId))
                continue
              void runtime.runtime.summarizeImage(dataUrl, parsed.data.model)
                .then((summary) => {
                  if (!summary)
                    return
                  runtime.database.prepare(`
                    INSERT INTO attachment_summaries (character_id, attachment_id, summary, created_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(character_id, attachment_id) DO UPDATE SET summary = excluded.summary
                  `).run(character.id, attachmentId, summary.slice(0, 500), Date.now())
                })
                .catch(() => undefined)
            }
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
