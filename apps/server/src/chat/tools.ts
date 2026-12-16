import type { ChatCompletionTool } from 'openai/resources/chat/completions'
import type {
  MemoryRecurrence,
  MemoryStore,
  MemoryTemporalPrecision,
  MemoryTemporalStatus,
  MemoryType,
} from '@aigirl/shared'
import {
  MEMORY_RECURRENCE_FREQUENCIES,
  MEMORY_TEMPORAL_PRECISIONS,
  MEMORY_TEMPORAL_STATUSES,
  MEMORY_TYPES,
} from '@aigirl/shared'

import { formatTemporalForPrompt, parseChineseTemporal } from '../memory/temporal'

const SEARCH = 'search_memory'
const READ = 'read_memory'
const WRITE = 'write_memory'
const CORRECT = 'correct_memory'
const FORGET = 'forget_memory'

const MEMORY_TYPE_SET = new Set<string>(MEMORY_TYPES)

const TEMPORAL_PROPERTIES = {
  event_at: { type: ['string', 'null'], description: 'ISO time the event happens/happened.' },
  due_at: { type: ['string', 'null'], description: 'ISO due time for a promise/reminder.' },
  valid_from: { type: ['string', 'null'], description: 'ISO time this fact became true.' },
  valid_until: { type: ['string', 'null'], description: 'ISO time this fact stops being current.' },
  temporal_status: {
    type: ['string', 'null'],
    enum: [...MEMORY_TEMPORAL_STATUSES, null],
    description: 'scheduled, done, cancelled, or expired for timed items.',
  },
  temporal_expression: {
    type: ['string', 'null'],
    description: 'Original time wording from the user, e.g. 下周二 or 去年.',
  },
  temporal_precision: {
    type: ['string', 'null'],
    enum: [...MEMORY_TEMPORAL_PRECISIONS, null],
  },
  timezone: { type: ['string', 'null'], description: 'IANA timezone, default Asia/Shanghai.' },
  recurrence: {
    type: ['object', 'null'],
    additionalProperties: false,
    properties: {
      frequency: { type: 'string', enum: [...MEMORY_RECURRENCE_FREQUENCIES] },
      interval: { type: 'integer', minimum: 1, maximum: 365 },
      until: { type: ['string', 'null'] },
    },
    required: ['frequency', 'interval'],
  },
} as const

function parseToolDate(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value))
    return value
  if (typeof value !== 'string' || !value.trim())
    return undefined
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : undefined
}

function temporalFromTool(entry: Record<string, unknown>, type: MemoryType, text: string) {
  const parsed = parseChineseTemporal(text, Date.now(), { type })
  const recurrenceRaw = entry.recurrence && typeof entry.recurrence === 'object'
    ? entry.recurrence as Record<string, unknown>
    : undefined
  const recurrence: MemoryRecurrence | undefined = recurrenceRaw
    && (MEMORY_RECURRENCE_FREQUENCIES as readonly string[]).includes(String(recurrenceRaw.frequency))
    ? {
        frequency: recurrenceRaw.frequency as MemoryRecurrence['frequency'],
        interval: typeof recurrenceRaw.interval === 'number' ? recurrenceRaw.interval : 1,
        ...(parseToolDate(recurrenceRaw.until) ? { until: parseToolDate(recurrenceRaw.until) } : {}),
      }
    : parsed?.recurrence
  return {
    eventAt: parsed?.eventAt ?? parseToolDate(entry.event_at),
    dueAt: parsed?.dueAt ?? parseToolDate(entry.due_at),
    validFrom: parsed?.validFrom ?? parseToolDate(entry.valid_from),
    validUntil: parsed?.validUntil ?? parseToolDate(entry.valid_until),
    temporalStatus: parsed?.temporalStatus
      ?? ((MEMORY_TEMPORAL_STATUSES as readonly string[]).includes(String(entry.temporal_status))
        ? entry.temporal_status as MemoryTemporalStatus
        : undefined),
    temporalExpression: parsed?.temporalExpression
      ?? (typeof entry.temporal_expression === 'string' ? entry.temporal_expression : undefined),
    temporalPrecision: parsed?.temporalPrecision
      ?? ((MEMORY_TEMPORAL_PRECISIONS as readonly string[]).includes(String(entry.temporal_precision))
        ? entry.temporal_precision as MemoryTemporalPrecision
        : undefined),
    timezone: parsed?.timezone
      ?? (typeof entry.timezone === 'string' ? entry.timezone : undefined),
    recurrence,
  }
}

export type MemoryToolMode = 'read' | 'write'

/** Short per-turn aliases (m1, m2…) so UUIDs never enter the prompt. */
export class MemoryAliasRegistry {
  private readonly byAlias = new Map<string, string>()
  private readonly byId = new Map<string, string>()
  private next = 1

  constructor(seedIds: string[] = []) {
    for (const id of seedIds)
      this.register(id)
  }

  register(id: string): string {
    const existing = this.byId.get(id)
    if (existing)
      return existing
    const alias = `m${this.next}`
    this.next += 1
    this.byAlias.set(alias, id)
    this.byId.set(id, alias)
    return alias
  }

  resolve(value: string): string {
    return this.byAlias.get(value) ?? value
  }
}

export function createMemoryTools(
  store: MemoryStore,
  sourceMessageIds: string[] = [],
  mode: MemoryToolMode = 'write',
): ChatCompletionTool[] {
  const readTools: ChatCompletionTool[] = [
    {
      type: 'function',
      function: {
        name: SEARCH,
        description: 'Search long-term memory when the index does not contain what this reply needs. Returns short ids usable with read_memory.',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            query: { type: 'string', description: 'Words the user used or would use for the fact.' },
            limit: { type: 'integer', minimum: 1, maximum: 10 },
          },
          required: ['query'],
        },
      },
    },
  ]
  const writeTools: ChatCompletionTool[] = [
    {
      type: 'function',
      function: {
        name: READ,
        description: 'Read long-term memory entries by the ids shown in the memory index.',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ids: {
              type: 'array',
              minItems: 1,
              items: { type: 'string' },
              description: 'Every memory entry id that this reply needs.',
            },
          },
          required: ['ids'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: WRITE,
        description: 'Save or update a lasting fact the user explicitly asked you to remember, '
          + 'or a stable boundary/commitment. Do not use this for inferred facts; '
          + 'the system extracts those as candidates.',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            entries: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: {
                    type: ['string', 'null'],
                    description: 'An existing memory id to update, or null for a new entry.',
                  },
                  description: {
                    type: 'string',
                    maxLength: 150,
                    description: 'One short line for the memory index.',
                  },
                  body: {
                    type: 'string',
                    maxLength: 2000,
                    description: 'The fact itself, with enough context to be useful later.',
                  },
                  type: {
                    type: 'string',
                    enum: [...MEMORY_TYPES],
                    description: 'Memory category.',
                  },
                  level: {
                    type: 'integer',
                    minimum: 0,
                    maximum: 3,
                    description: '0 temporary, 1 ordinary, 2 long-term, 3 core.',
                  },
                  confidence: {
                    type: 'number',
                    minimum: 0,
                    maximum: 1,
                  },
                  importance: {
                    type: 'number',
                    minimum: 0,
                    maximum: 1,
                  },
                  needs_confirmation: {
                    type: 'boolean',
                    description: 'False only when the user explicitly asked you to remember this; otherwise true.',
                  },
                  tags: {
                    type: 'array',
                    maxItems: 8,
                    items: { type: 'string' },
                  },
                  ...TEMPORAL_PROPERTIES,
                },
                required: ['id', 'description', 'body'],
              },
            },
          },
          required: ['entries'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: CORRECT,
        description: 'Correct an existing memory when the user says it was wrong, or replaces an old preference with a new one.',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string' },
            description: { type: 'string', maxLength: 150 },
            body: { type: 'string', maxLength: 2000 },
            reason: { type: 'string', maxLength: 300 },
            type: { type: 'string', enum: [...MEMORY_TYPES] },
            level: { type: 'integer', minimum: 0, maximum: 3 },
            ...TEMPORAL_PROPERTIES,
          },
          required: ['id', 'description', 'body'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: FORGET,
        description: 'Forget one long-term memory entry by its id.',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: {
              type: 'string',
              description: 'The memory entry id to forget.',
            },
          },
          required: ['id'],
        },
      },
    },
  ]
  void store
  void sourceMessageIds
  return mode === 'read' ? [...readTools, writeTools[0] as ChatCompletionTool] : [...readTools, ...writeTools]
}

export async function executeMemoryTool(
  store: MemoryStore,
  name: string,
  rawArguments: string,
  sourceMessageIds: string[] = [],
  aliases: MemoryAliasRegistry = new MemoryAliasRegistry(),
): Promise<string> {
  let args: Record<string, unknown>
  try {
    const parsed = JSON.parse(rawArguments) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return '工具参数必须是 JSON 对象。'
    args = parsed as Record<string, unknown>
  }
  catch {
    return '工具参数不是有效的 JSON。'
  }

  if (name === SEARCH) {
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    if (!query)
      return '请提供搜索词。'
    const limit = typeof args.limit === 'number' ? Math.min(10, Math.max(1, Math.round(args.limit))) : 5
    const results = await store.search({ text: query, limit, includeWeakMatches: true })
    if (results.length === 0)
      return '没有找到相关记忆。'
    await store.reinforce(results.map(item => item.memory.id))
    return results.map((item) => {
      const entry = item.memory
      const head = `${aliases.register(entry.id)} [${entry.type} L${entry.level}${formatTemporalForPrompt(entry)}]`
      return `${head}: ${entry.description.slice(0, 60)}｜${entry.body.slice(0, 180)}`
    }).join('\n')
  }

  if (name === READ) {
    const ids = Array.isArray(args.ids) ? args.ids.filter((id): id is string => typeof id === 'string') : []
    if (ids.length === 0)
      return '请提供至少一个记忆 id。'

    const lines = await Promise.all(ids.map(async (rawId) => {
      const id = aliases.resolve(rawId)
      const entry = await store.read(id)
      if (!entry)
        return `没有 id 为 "${id}" 的记忆。`
      if (entry.status !== 'active')
        return `记忆 "${id}" 尚未确认，不能使用。`
      return `${aliases.register(entry.id)} [${entry.type} L${entry.level}${formatTemporalForPrompt(entry)}]: ${entry.body}`
    }))
    await store.reinforce(ids.map(id => aliases.resolve(id)))
    return lines.join('\n')
  }

  if (name === WRITE) {
    const entries = Array.isArray(args.entries) ? args.entries : []
    if (entries.length === 0)
      return '请提供至少一条记忆。'

    const results: string[] = []
    for (const rawEntry of entries) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        results.push('跳过了一条格式不正确的记忆。')
        continue
      }

      const entry = rawEntry as Record<string, unknown>
      const body = typeof entry.body === 'string' ? entry.body : ''
      const description = typeof entry.description === 'string' ? entry.description : ''
      const id = typeof entry.id === 'string' ? aliases.resolve(entry.id) : undefined
      const rawType = typeof entry.type === 'string' && MEMORY_TYPE_SET.has(entry.type) ? entry.type as MemoryType : 'other'
      const level = typeof entry.level === 'number' ? Math.min(3, Math.max(0, Math.round(entry.level))) as 0 | 1 | 2 | 3 : 2
      const confidence = typeof entry.confidence === 'number' ? entry.confidence : 0.8
      const importance = typeof entry.importance === 'number' ? entry.importance : 0.5
      const needsConfirmation = entry.needs_confirmation !== false
      const tags = Array.isArray(entry.tags)
        ? entry.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 8)
        : []

      try {
        const temporal = temporalFromTool(entry, rawType, `${description}\n${body}`)
        const saved = await store.write({
          ...(id ? { id } : {}),
          type: rawType,
          level,
          description,
          body,
          confidence,
          importance,
          needsConfirmation,
          sourceMessageIds,
          tags,
          ...(temporal.eventAt ? { eventAt: temporal.eventAt } : {}),
          ...(temporal.dueAt ? { dueAt: temporal.dueAt } : {}),
          ...(temporal.validFrom ? { validFrom: temporal.validFrom } : {}),
          ...(temporal.validUntil ? { validUntil: temporal.validUntil } : {}),
          ...(temporal.temporalStatus ? { temporalStatus: temporal.temporalStatus } : {}),
          ...(temporal.temporalExpression ? { temporalExpression: temporal.temporalExpression } : {}),
          ...(temporal.temporalPrecision ? { temporalPrecision: temporal.temporalPrecision } : {}),
          ...(temporal.timezone ? { timezone: temporal.timezone } : {}),
          ...(temporal.recurrence ? { recurrence: temporal.recurrence } : {}),
          source: 'tool',
        })
        results.push(saved.status === 'candidate'
          ? `已保存为候选记忆 "${aliases.register(saved.id)}"，等待用户确认。`
          : `已记住 "${aliases.register(saved.id)}"。`)
      }
      catch (error) {
        results.push(error instanceof Error ? `保存失败：${error.message}` : '保存失败。')
      }
    }
    return results.join('\n')
  }

  if (name === CORRECT) {
    const id = typeof args.id === 'string' ? aliases.resolve(args.id) : ''
    const description = typeof args.description === 'string' ? args.description : ''
    const body = typeof args.body === 'string' ? args.body : ''
    if (!id || !body)
      return '请提供要纠正的记忆 id 和新的内容。'

    const rawType = typeof args.type === 'string' && MEMORY_TYPE_SET.has(args.type) ? args.type as MemoryType : undefined
    const level = typeof args.level === 'number' ? Math.min(3, Math.max(0, Math.round(args.level))) as 0 | 1 | 2 | 3 : undefined
    const temporal = temporalFromTool(args, rawType ?? 'other', `${description}\n${body}`)
    const corrected = await store.correct(id, {
      description: description || body.slice(0, 80),
      body,
      ...(rawType ? { type: rawType } : {}),
      ...(level !== undefined ? { level } : {}),
      ...(temporal.eventAt ? { eventAt: temporal.eventAt } : {}),
      ...(temporal.dueAt ? { dueAt: temporal.dueAt } : {}),
      ...(temporal.validFrom ? { validFrom: temporal.validFrom } : {}),
      ...(temporal.validUntil ? { validUntil: temporal.validUntil } : {}),
      ...(temporal.temporalStatus ? { temporalStatus: temporal.temporalStatus } : {}),
      ...(temporal.temporalExpression ? { temporalExpression: temporal.temporalExpression } : {}),
      ...(temporal.temporalPrecision ? { temporalPrecision: temporal.temporalPrecision } : {}),
      ...(temporal.timezone ? { timezone: temporal.timezone } : {}),
      ...(temporal.recurrence ? { recurrence: temporal.recurrence } : {}),
      sourceMessageIds,
      source: 'tool',
    }, typeof args.reason === 'string' ? args.reason : 'user correction')

    return corrected ? `已纠正记忆，新条目为 "${aliases.register(corrected.id)}"。` : `没有找到 id 为 "${id}" 的记忆。`
  }

  if (name === FORGET) {
    const id = typeof args.id === 'string' ? aliases.resolve(args.id) : ''
    if (!id)
      return '请提供要忘记的记忆 id。'
    return await store.forget(id) ? `已忘记记忆 "${id}"。` : `没有 id 为 "${id}" 的记忆。`
  }

  return `未知工具：${name}`
}
