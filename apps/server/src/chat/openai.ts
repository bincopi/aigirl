import OpenAI from 'openai'
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions'

import type {
  ChatHistoryMessage,
  ChatStreamEvent,
  MemoryStore,
} from '@aigirl/shared'

import { MarkerStreamParser } from '@aigirl/shared'

import { usageFromProvider } from '../usage'
import type { ModelUsageStore } from '../usage'
import { createMemoryTools, executeMemoryTool, MemoryAliasRegistry } from './tools'
import type { MemoryToolMode } from './tools'

interface OpenAIRuntimeOptions {
  apiKey?: string | undefined
  baseURL: string
  defaultModel: string
  fallbackModel?: string | undefined
  memoryStore: MemoryStore
  memoryToolsEnabled: boolean
  client?: OpenAI | undefined
  usageStore?: ModelUsageStore | undefined
}

interface StreamInput {
  systemPrompt: string
  messages: ChatHistoryMessage[]
  /** Prepared image data URLs, keyed by attachment id. */
  images?: ReadonlyMap<string, string> | undefined
  model?: string | undefined
  temperature?: number | undefined
  signal: AbortSignal
  /** Ordinary chat gets read-only memory tools; explicit remember/forget gets write tools. */
  toolMode?: MemoryToolMode | undefined
  /** Memory ids in prompt-index order, for m1/m2 alias resolution. */
  memoryIds?: string[] | undefined
  estimatedInputTokens?: number | undefined
}

/**
 * One history message as the provider sees it.
 *
 * A text attachment is inlined into the message text by the chat route, so this
 * only has to merge images into the multimodal content array. Anything the
 * model cannot look at still gets named in the text (`[附件：报表.xlsx]`) rather
 * than vanishing without a trace.
 */
function toModelMessage(
  message: ChatHistoryMessage,
  images: ReadonlyMap<string, string> | undefined,
): ChatCompletionMessageParam {
  const imageUrls = message.role === 'user'
    ? (message.attachments ?? [])
        .map(attachment => images?.get(attachment.id))
        .filter((url): url is string => Boolean(url))
    : []

  if (imageUrls.length === 0)
    return { role: message.role, content: message.content } satisfies ChatCompletionMessageParam

  return {
    role: 'user',
    content: [
      ...(message.content ? [{ type: 'text' as const, text: message.content }] : []),
      ...imageUrls.map(url => ({
        type: 'image_url' as const,
        image_url: { url },
      })),
    ],
  } satisfies ChatCompletionMessageParam
}

interface PendingToolCall {
  id: string
  name: string
  arguments: string
}

function errorMessage(error: unknown): string {
  if (error instanceof Error)
    return error.message
  return String(error)
}

function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object')
    return undefined
  const status = (error as { status?: unknown }).status
  return typeof status === 'number' ? status : undefined
}

function sanitizeProviderError(error: unknown): string {
  const message = errorMessage(error)
  if (/api[ _-]?key|authorization|bearer/i.test(message))
    return '模型鉴权失败，请检查服务端 .env 中的 OPENAI_API_KEY。'
  if (/model/i.test(message) && /not found|does not exist|invalid/i.test(message))
    return '模型不可用，请检查 OPENAI_MODEL 或设置里的模型名称。'
  if (/rate limit|429|too many requests/i.test(message))
    return '模型请求过于频繁，请稍后再试。'
  if (/base.?url|fetch failed|econnrefused|network/i.test(message))
    return '无法连接模型服务，请检查 OPENAI_BASE_URL 和网络。'
  return message.slice(0, 500) || '模型请求失败。'
}

export class OpenAICompatibleRuntime {
  readonly id = 'openai-compatible'
  readonly label = 'OpenAI 兼容接口'
  readonly capabilities = {
    streaming: true,
    tools: true,
    realtime: false,
  }

  private readonly client: OpenAI | undefined

  constructor(private readonly options: OpenAIRuntimeOptions) {
    this.client = options.client ?? (options.apiKey
      ? new OpenAI({
          apiKey: options.apiKey,
          baseURL: options.baseURL,
        })
      : undefined)
  }

  /** One-line vision summary so later turns can recall an image. */
  async summarizeImage(dataUrl: string, model?: string): Promise<string | undefined> {
    if (!this.client)
      return undefined
    try {
      const response = await this.client.chat.completions.create({
        model: model?.trim() || this.options.defaultModel,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: '用一两句话描述这张图片的内容，包括文字（OCR）和关键细节。只输出描述。' },
            { type: 'image_url', image_url: { url: dataUrl } },
          ],
        }],
        max_tokens: 200,
      })
      return response.choices[0]?.message?.content?.trim() || undefined
    }
    catch {
      return undefined
    }
  }

  async *stream(input: StreamInput): AsyncIterable<ChatStreamEvent> {
    if (!this.client) {
      yield {
        type: 'error',
        code: 'NOT_CONFIGURED',
        message: '还没有配置模型 API Key。桌面端设置 .env 里的 OPENAI_API_KEY；App 里在 设置 → 模型 填写。',
      }
      return
    }

    let model = input.model?.trim() || this.options.defaultModel
    let fallbackTried = false
    const sourceMessageIds = input.messages
      .filter(message => message.role === 'user' && message.id)
      .slice(-1)
      .map(message => message.id as string)
    const aliases = new MemoryAliasRegistry(input.memoryIds ?? [])
    const tools = this.options.memoryToolsEnabled
      ? createMemoryTools(this.options.memoryStore, sourceMessageIds, input.toolMode ?? 'read')
      : undefined
    const messages: ChatCompletionMessageParam[] = [
      { role: 'system', content: input.systemPrompt },
      ...input.messages.map(message => toModelMessage(message, input.images)),
    ]

    let toolsAvailable = !!tools?.length
    let usageAvailable = true
    let toolRounds = 0

    for (let round = 0; round < 4; round += 1) {
      input.signal.throwIfAborted()
      const parser = new MarkerStreamParser()
      const toolCalls = new Map<number, PendingToolCall>()
      let assistantText = ''
      let emittedAnything = false

      try {
        const stream = await this.client.chat.completions.create({
          model,
          messages,
          stream: true,
          temperature: input.temperature ?? 0.85,
          ...(usageAvailable ? { stream_options: { include_usage: true } } : {}),
          ...(toolsAvailable && tools ? { tools, tool_choice: 'auto' as const } : {}),
        }, { signal: input.signal })

        for await (const chunk of stream) {
          if (chunk.usage) {
            this.options.usageStore?.record({
              kind: 'chat',
              model,
              ...usageFromProvider(chunk.usage),
              estimatedInputTokens: input.estimatedInputTokens,
              toolRounds,
            })
          }
          const choice = chunk.choices[0]
          if (!choice)
            continue

          const content = choice.delta?.content ?? ''
          if (content) {
            assistantText += content
            for (const event of parser.push(content)) {
              if (event.type === 'text' && !event.text)
                continue
              emittedAnything = true
              yield event
            }
          }

          for (const delta of choice.delta?.tool_calls ?? []) {
            const index = delta.index ?? 0
            const current = toolCalls.get(index) ?? {
              id: '',
              name: '',
              arguments: '',
            }

            if (delta.id)
              current.id = delta.id
            if (delta.function?.name)
              current.name += delta.function.name
            if (delta.function?.arguments)
              current.arguments += delta.function.arguments
            toolCalls.set(index, current)
          }
        }
      }
      catch (error) {
        if (input.signal.aborted)
          return

        const status = errorStatus(error)
        // Some endpoints reject a multimodal user turn outright (the model has
        // no vision, or only accepts text). Retrying the same turn without the
        // images would make the UI show a misleading error, so the reply is a
        // plain sentence instead: the prompt already tells her to admit what
        // she cannot see.
        if (input.images?.size && (status === 400 || status === 404)) {
          yield {
            type: 'text',
            text: '你说的文件我这边打不开，能直接说给我听吗？',
          }
          yield { type: 'done' }
          return
        }
        if (usageAvailable && (status === 400 || status === 404) && !input.images?.size) {
          usageAvailable = false
          continue
        }
        if (toolsAvailable && (status === 400 || status === 404)) {
          toolsAvailable = false
          continue
        }
        if (!fallbackTried && !emittedAnything
          && this.options.fallbackModel && this.options.fallbackModel !== model) {
          fallbackTried = true
          model = this.options.fallbackModel
          round -= 1
          continue
        }

        for (const event of parser.flush()) {
          if (event.type === 'text' && !event.text)
            continue
          yield event
        }
        yield {
          type: 'error',
          code: 'PROVIDER_ERROR',
          message: sanitizeProviderError(error),
        }
        // Anything already streamed is a partial reply. Mark it so the caller
        // does not persist it as a finished answer or extract from it.
        yield { type: 'done', truncated: true }
        return
      }

      for (const event of parser.flush()) {
        if (event.type === 'text' && !event.text)
          continue
        emittedAnything = true
        yield event
      }

      const settledCalls = [...toolCalls.values()].filter(call => call.name)
      if (settledCalls.length === 0) {
        if (!emittedAnything) {
          yield {
            type: 'error',
            code: 'EMPTY_RESPONSE',
            message: '模型没有返回内容。请检查模型名称或稍后重试。',
          }
        }
        yield { type: 'done' }
        return
      }

      toolRounds += 1
      const assistantToolCalls = settledCalls.map((call, index) => ({
        id: call.id || `call_${round}_${index}`,
        type: 'function' as const,
        function: {
          name: call.name,
          arguments: call.arguments || '{}',
        },
      }))

      messages.push({
        role: 'assistant',
        content: assistantText || null,
        tool_calls: assistantToolCalls,
      })

      for (const call of assistantToolCalls) {
        yield {
          type: 'tool',
          name: call.function.name,
          status: 'start',
        }
        try {
          const result = await executeMemoryTool(
            this.options.memoryStore,
            call.function.name,
            call.function.arguments,
            sourceMessageIds,
            aliases,
          )
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: result,
          })
          yield {
            type: 'tool',
            name: call.function.name,
            status: 'done',
          }
        }
        catch (error) {
          const message = errorMessage(error)
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: `工具执行失败：${message}`,
          })
          yield {
            type: 'tool',
            name: call.function.name,
            status: 'error',
            detail: message.slice(0, 200),
          }
        }
      }
    }

    yield {
      type: 'error',
      code: 'TOOL_LOOP_LIMIT',
      message: '工具调用轮次太多，请重新发送消息。',
    }
    yield { type: 'done', truncated: true }
  }
}
