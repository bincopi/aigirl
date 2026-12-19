import type {
  CharacterListResponse,
  ChatMessage,
  ChatStreamEvent,
  CompactRequest,
  CompactResponse,
  ConversationContext,
  HealthResponse,
  MemoryEntry,
  MemoryInput,
  MemorySourceContext,
  MemoryStats,
  MemoryTemporalStatus,
  MemoryType,
  RelationshipSnapshot,
} from '@aigirl/shared'

import type { ChatAttachment } from '@aigirl/shared'

import { apiHeaders } from './api-headers'
import { resolveUrl } from './server-base'

const STREAM_IDLE_TIMEOUT_MS = 60_000

function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('模型响应超时，请重试。'))
    }, STREAM_IDLE_TIMEOUT_MS)

    reader.read().then(
      (result) => {
        clearTimeout(timer)
        resolve(result)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

async function readError(response: Response): Promise<string> {
  try {
    const body = await response.json() as { error?: { message?: string } }
    return body.error?.message || `请求失败（${response.status}）`
  }
  catch {
    return `请求失败（${response.status}）`
  }
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(resolveUrl(url), { headers: apiHeaders() })
  if (!response.ok)
    throw new Error(await readError(response))
  return await response.json() as T
}

/** One file in the composer; uploads one at a time so failures are per file. */
export async function uploadAttachment(file: File): Promise<ChatAttachment> {
  const form = new FormData()
  form.append('file', file)
  const response = await fetch(resolveUrl('/api/v1/attachments'), {
    method: 'POST',
    headers: apiHeaders(),
    body: form,
  })
  if (!response.ok)
    throw new Error(await readError(response))
  const body = await response.json() as { attachment: ChatAttachment }
  return body.attachment
}

/** URL the bubble can use for `<img>` or a download link. */
export function attachmentUrl(characterId: string, attachment: ChatAttachment): string {
  return resolveUrl(
    `/api/v1/attachments/${encodeURIComponent(characterId)}/${encodeURIComponent(attachment.id)}`,
  )
}

/**
 * The attachment as a blob URL, which is the only way it can be shown inside
 * the phone build: there the bytes are answered by the Worker, not by an HTTP
 * route an `<img src>` or download link could point at.
 *
 * The caller owns the URL and must revoke it when the bubble unmounts.
 */
export async function fetchAttachmentBlob(characterId: string, attachment: ChatAttachment): Promise<string> {
  const response = await fetch(
    resolveUrl(`/api/v1/attachments/${encodeURIComponent(characterId)}/${encodeURIComponent(attachment.id)}`),
    { headers: apiHeaders() },
  )
  if (!response.ok)
    throw new Error(await readError(response))
  return URL.createObjectURL(await response.blob())
}

export function fetchHealth() {
  return getJson<HealthResponse>('/api/v1/health')
}

export function fetchCharacters() {
  return getJson<CharacterListResponse>('/api/v1/characters')
}

export function fetchConversationHistory(): Promise<{
  conversationId: string | null
  messages: Array<{
    id: string
    role: 'user' | 'assistant'
    content: string
    createdAt: number
    emotion?: string
    attachments?: ChatAttachment[]
  }>
}> {
  return getJson('/api/v1/conversation')
}

export interface MessagePage {
  messages: ChatMessage[]
  total: number
  nextCursor: string | null
  conversationId: string | null
}

export async function fetchMessagePage(options: {
  conversationId?: string | undefined
  before?: string | undefined
  beforeAt?: number | undefined
  beforeId?: string | undefined
  limit?: number | undefined
  query?: string | undefined
  date?: string | undefined
  favoriteOnly?: boolean | undefined
} = {}): Promise<MessagePage> {
  const params = new URLSearchParams()
  if (options.conversationId) params.set('conversationId', options.conversationId)
  if (options.before) params.set('before', options.before)
  if (options.beforeAt) params.set('beforeAt', String(options.beforeAt))
  if (options.beforeId) params.set('beforeId', options.beforeId)
  if (options.limit) params.set('limit', String(options.limit))
  if (options.query) params.set('q', options.query)
  if (options.date) params.set('date', options.date)
  if (options.favoriteOnly) params.set('favorite', '1')
  return await getJson<MessagePage>(`/api/v1/conversation/messages?${params.toString()}`)
}

export async function setMessageFavorite(id: string, favorite: boolean): Promise<void> {
  const response = await fetch(resolveUrl(`/api/v1/conversation/messages/${encodeURIComponent(id)}/favorite`), {
    method: 'POST',
    headers: apiHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ favorite }),
  })
  if (!response.ok)
    throw new Error(await readError(response))
}

export async function deleteMessage(id: string): Promise<void> {
  const response = await fetch(resolveUrl(`/api/v1/conversation/messages/${encodeURIComponent(id)}`), {
    method: 'DELETE',
    headers: apiHeaders(),
  })
  if (!response.ok)
    throw new Error(await readError(response))
}

export async function deleteConversationHistory(): Promise<{
  conversations: number
  messages: number
  attachments: number
  attachmentFailures: number
}> {
  const response = await fetch(resolveUrl('/api/v1/conversation'), {
    method: 'DELETE',
    headers: apiHeaders(),
  })
  if (!response.ok)
    throw new Error(await readError(response))
  return await response.json() as {
    conversations: number
    messages: number
    attachments: number
    attachmentFailures: number
  }
}

export async function fetchLifeToday(): Promise<import('@aigirl/shared').LifeTodaySnapshot> {
  return await getJson('/api/v1/life/today')
}

export function fetchRelationship(): Promise<RelationshipSnapshot> {
  return getJson<RelationshipSnapshot>('/api/v1/relationship')
}

export interface MemoryPage {
  entries: MemoryEntry[]
  total: number
  limit: number
  offset: number
}

export async function fetchMemoryPage(options: {
  limit?: number
  offset?: number
  query?: string
} = {}): Promise<MemoryPage> {
  const params = new URLSearchParams({
    limit: String(options.limit ?? 200),
    offset: String(options.offset ?? 0),
  })
  if (options.query?.trim())
    params.set('q', options.query.trim())
  return await getJson<MemoryPage>(`/api/v1/memory?${params.toString()}`)
}

export async function fetchMemory(): Promise<MemoryEntry[]> {
  return (await fetchMemoryPage()).entries
}

export async function createMemory(input: MemoryInput): Promise<MemoryEntry> {
  const response = await fetch(resolveUrl('/api/v1/memory'), {
    method: 'POST',
    headers: apiHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  })
  if (!response.ok)
    throw new Error(await readError(response))
  const body = await response.json() as { entry: MemoryEntry }
  return body.entry
}

export async function deleteMemory(id: string): Promise<void> {
  const response = await fetch(resolveUrl(`/api/v1/memory/${encodeURIComponent(id)}`), {
    method: 'DELETE',
    headers: apiHeaders(),
  })
  if (!response.ok)
    throw new Error(await readError(response))
}

export async function clearMemory(): Promise<void> {
  const response = await fetch(resolveUrl('/api/v1/memory'), {
    method: 'DELETE',
    headers: apiHeaders(),
  })
  if (!response.ok)
    throw new Error(await readError(response))
}

export interface ModelUsageSummary {
  kind: string
  model: string
  calls: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  cachedTokens: number
  estimatedInputTokens: number
  toolRounds: number
}

export async function fetchModelUsage(days = 30): Promise<ModelUsageSummary[]> {
  const body = await getJson<{ usage: ModelUsageSummary[] }>(`/api/v1/memory/usage?days=${days}`)
  return body.usage
}

export async function fetchMemoryStats(): Promise<MemoryStats> {
  return await getJson<MemoryStats>('/api/v1/memory/stats')
}

export async function confirmMemory(id: string): Promise<MemoryEntry> {
  const response = await fetch(resolveUrl(`/api/v1/memory/${encodeURIComponent(id)}/confirm`), {
    method: 'POST',
    headers: apiHeaders(),
  })
  if (!response.ok)
    throw new Error(await readError(response))
  const body = await response.json() as { entry: MemoryEntry }
  return body.entry
}

export async function rejectMemory(id: string): Promise<void> {
  const response = await fetch(resolveUrl(`/api/v1/memory/${encodeURIComponent(id)}/reject`), {
    method: 'POST',
    headers: apiHeaders(),
  })
  if (!response.ok)
    throw new Error(await readError(response))
}

export async function correctMemory(id: string, input: {
  description: string
  body: string
  reason?: string
  type?: MemoryType
  level?: number
}): Promise<MemoryEntry> {
  const response = await fetch(resolveUrl(`/api/v1/memory/${encodeURIComponent(id)}/correct`), {
    method: 'POST',
    headers: apiHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  })
  if (!response.ok)
    throw new Error(await readError(response))
  const body = await response.json() as { entry: MemoryEntry }
  return body.entry
}

export async function compactContext(input: {
  messages: CompactRequest['messages']
  context: ConversationContext | null
  force?: boolean
}): Promise<CompactResponse> {
  const response = await fetch(resolveUrl('/api/v1/compact'), {
    method: 'POST',
    headers: apiHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      messages: input.messages,
      ...(input.context ? { context: input.context } : {}),
      force: input.force ?? true,
    }),
  })
  if (!response.ok)
    throw new Error(await readError(response))
  return await response.json() as CompactResponse
}

export async function streamChat(input: {
  messages: Array<{
    id?: string
    role: 'user' | 'assistant'
    content: string
    createdAt?: number
    attachments?: ChatAttachment[]
  }>
  context: ConversationContext | null
  conversationId: string
  assistantMessageId: string
  model?: string
  temperature?: number
  userName?: string
  autoCompact: boolean
  signal: AbortSignal
  onEvent: (event: ChatStreamEvent) => void
}): Promise<void> {
  const response = await fetch(resolveUrl('/api/v1/chat'), {
    method: 'POST',
    headers: apiHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      messages: input.messages,
      ...(input.context ? { context: input.context } : {}),
      conversationId: input.conversationId,
      assistantMessageId: input.assistantMessageId,
      model: input.model || undefined,
      temperature: input.temperature,
      userName: input.userName || undefined,
      autoCompact: input.autoCompact,
    }),
    signal: input.signal,
  })

  if (!response.ok)
    throw new Error(await readError(response))
  if (!response.body)
    throw new Error('服务端没有返回流式响应。')

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let finished = false

  try {
    while (!finished) {
      const { done, value } = await readChunk(reader)
      if (done)
        break

      buffer += decoder.decode(value, { stream: true })
      buffer = buffer.replaceAll('\r\n', '\n')

      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)

        const data = block
          .split('\n')
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart())
          .join('\n')
          .trim()

        if (data) {
          try {
            const event = JSON.parse(data) as ChatStreamEvent
            input.onEvent(event)
            if (event.type === 'done') {
              finished = true
              break
            }
          }
          catch {
            // Ignore malformed keep-alive or partial frames.
          }
        }

        boundary = buffer.indexOf('\n\n')
      }
    }
  }
  catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  }
  finally {
    if (finished)
      await reader.cancel().catch(() => {})
  }
}

export async function setMemoryTemporalStatus(
  id: string,
  status: MemoryTemporalStatus,
): Promise<MemoryEntry> {
  const response = await fetch(resolveUrl(`/api/v1/memory/${encodeURIComponent(id)}/temporal`), {
    method: 'POST',
    headers: apiHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ status }),
  })
  if (!response.ok)
    throw new Error(await readError(response))
  const body = await response.json() as { entry: MemoryEntry }
  return body.entry
}

export async function fetchMemoryFollowUps(): Promise<MemoryEntry[]> {
  const body = await getJson<{ entries: MemoryEntry[] }>('/api/v1/memory/follow-ups')
  return body.entries
}

export async function fetchMemorySource(id: string): Promise<MemorySourceContext> {
  return await getJson<MemorySourceContext>(
    `/api/v1/memory/${encodeURIComponent(id)}/source?radius=4`,
  )
}
