import type { SqlDatabase } from '../db/types'

import type {
  MemoryEntry,
  MemoryInput,
  MemoryListOptions,
  MemoryPendingAction,
  MemoryRecallLayer,
  MemorySearchQuery,
  MemoryStats,
  MemoryRecurrence,
  MemoryStatus,
  MemoryStore,
  MemoryTemporalPrecision,
  MemoryTemporalStatus,
  MemoryType,
  ScoredMemory,
} from '@aigirl/shared'

import { DEFAULT_CHARACTER_ID, MEMORY_STATUSES, MEMORY_TYPES } from '@aigirl/shared'

import {
  assessMemoryWrite,
  clamp01,
  clampLevel,
  createMemorySuppression,
  isLifeSensitiveFact,
  isSensitiveFact,
  matchesMemorySuppression,
  normalizeFactDescription,
} from './policy'

import type { MemorySuppression } from './policy'
import { memoryFtsQuery, memorySearchText } from './search-text'
import { addRecurrence, DEFAULT_MEMORY_TIMEZONE, isValidTimezone } from './temporal'

interface MemoryRow {
  id: string
  type: string
  level: number
  description: string
  body: string
  tags: string
  status: string
  confidence: number
  importance: number
  stability: number
  sensitivity: string
  needs_confirmation: number
  source_message_ids: string
  evidence: string | null
  pending_action: string | null
  valid_from: number | null
  valid_until: number | null
  event_at: number | null
  due_at: number | null
  temporal_status: string | null
  temporal_expression: string | null
  temporal_precision: string | null
  timezone: string | null
  recurrence_rule: string | null
  temporal_completed_at: number | null
  last_accessed_at: number | null
  access_count: number
  created_at: number
  updated_at: number
  superseded_by: string | null
  version: number
  shared?: number | null
}

interface MemorySuppressionRow {
  id: string
  description_fingerprint: string
  body_fingerprint: string
  description_token_hashes: string
  body_token_hashes: string
}

/**
 * Who owned the pre-character `data/memory.json`.
 *
 * The file predates CHARACTER_ID: every row in it is 麻衣's. Importing it under
 * whoever happens to be configured would put her private facts in front of a
 * different persona.
 */
const LEGACY_JSON_OWNER = DEFAULT_CHARACTER_ID

const MEMORY_TYPE_SET = new Set<string>(MEMORY_TYPES)
const MEMORY_STATUS_SET = new Set<string>(MEMORY_STATUSES)
const PUNCTUATION = /[\s，。！？、；：,.!?;:''""（）()[\]{}<>《》…—\-_/\\|]+/g

function parseStringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  }
  catch {
    return []
  }
}

function stringifyArray(value: string[]): string {
  return JSON.stringify([...new Set(value.map(item => item.trim()).filter(Boolean))].slice(0, 50))
}

function memoryType(value: string): MemoryType {
  return MEMORY_TYPE_SET.has(value) ? value as MemoryType : 'other'
}

function memoryStatus(value: string): MemoryStatus {
  return MEMORY_STATUS_SET.has(value) ? value as MemoryStatus : 'active'
}

function parsePendingAction(raw: string | null): MemoryPendingAction | undefined {
  if (!raw)
    return undefined
  try {
    const parsed = JSON.parse(raw) as Partial<MemoryPendingAction>
    if (!parsed || typeof parsed !== 'object')
      return undefined
    if (!['update', 'correct', 'merge', 'conflict'].includes(String(parsed.action)))
      return undefined
    return {
      action: parsed.action as MemoryPendingAction['action'],
      ...(typeof parsed.targetMemoryId === 'string' && parsed.targetMemoryId
        ? { targetMemoryId: parsed.targetMemoryId }
        : {}),
      relatedMemoryIds: Array.isArray(parsed.relatedMemoryIds)
        ? parsed.relatedMemoryIds.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, 10)
        : [],
      ...(typeof parsed.reason === 'string' && parsed.reason.trim()
        ? { reason: parsed.reason.trim().slice(0, 300) }
        : {}),
    }
  }
  catch {
    return undefined
  }
}

function temporalStatus(value: string | null): MemoryTemporalStatus | undefined {
  return value === 'scheduled' || value === 'done' || value === 'cancelled' || value === 'expired'
    ? value
    : undefined
}

function temporalPrecision(value: string | null): MemoryTemporalPrecision | undefined {
  return value === 'exact' || value === 'day' || value === 'month' || value === 'year' || value === 'approx'
    ? value
    : undefined
}

function parseRecurrence(raw: string | null): MemoryRecurrence | undefined {
  if (!raw)
    return undefined
  try {
    const parsed = JSON.parse(raw) as Partial<MemoryRecurrence>
    if (!parsed || !['daily', 'weekly', 'monthly', 'yearly'].includes(String(parsed.frequency)))
      return undefined
    return {
      frequency: parsed.frequency as MemoryRecurrence['frequency'],
      interval: Math.max(1, Math.min(365, Math.round(Number(parsed.interval) || 1))),
      ...(typeof parsed.until === 'number' && Number.isFinite(parsed.until) ? { until: parsed.until } : {}),
    }
  }
  catch {
    return undefined
  }
}

function normalizeRecurrence(value: MemoryRecurrence | undefined): MemoryRecurrence | undefined {
  if (!value || !['daily', 'weekly', 'monthly', 'yearly'].includes(value.frequency))
    return undefined
  return {
    frequency: value.frequency,
    interval: Math.max(1, Math.min(365, Math.round(value.interval || 1))),
    ...(typeof value.until === 'number' && Number.isFinite(value.until) ? { until: value.until } : {}),
  }
}

function rowToMemory(row: MemoryRow): MemoryEntry {
  return {
    id: row.id,
    type: memoryType(row.type),
    level: clampLevel(row.level),
    description: row.description,
    body: row.body,
    tags: parseStringArray(row.tags),
    status: memoryStatus(row.status),
    confidence: clamp01(row.confidence),
    importance: clamp01(row.importance),
    stability: Math.max(1, row.stability),
    sensitivity: row.sensitivity === 'sensitive' ? 'sensitive' : 'normal',
    needsConfirmation: row.needs_confirmation === 1,
    sourceMessageIds: parseStringArray(row.source_message_ids),
    ...(row.evidence ? { evidence: row.evidence } : {}),
    ...(parsePendingAction(row.pending_action) ? { pendingAction: parsePendingAction(row.pending_action) } : {}),
    ...(row.valid_from === null ? {} : { validFrom: row.valid_from }),
    ...(row.valid_until === null ? {} : { validUntil: row.valid_until }),
    ...(row.event_at === null ? {} : { eventAt: row.event_at }),
    ...(row.due_at === null ? {} : { dueAt: row.due_at }),
    ...(temporalStatus(row.temporal_status) ? { temporalStatus: temporalStatus(row.temporal_status) } : {}),
    ...(row.temporal_expression ? { temporalExpression: row.temporal_expression } : {}),
    ...(temporalPrecision(row.temporal_precision)
      ? { temporalPrecision: temporalPrecision(row.temporal_precision) }
      : {}),
    ...(row.timezone ? { timezone: row.timezone } : {}),
    ...(parseRecurrence(row.recurrence_rule) ? { recurrence: parseRecurrence(row.recurrence_rule) } : {}),
    ...(row.temporal_completed_at === null ? {} : { temporalCompletedAt: row.temporal_completed_at }),
    ...(row.last_accessed_at === null ? {} : { lastAccessedAt: row.last_accessed_at }),
    accessCount: row.access_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.superseded_by === null ? {} : { supersededBy: row.superseded_by }),
    version: row.version,
    ...(row.shared ? { shared: true } : {}),
  }
}

function tokenize(value: string): Set<string> {
  const normalized = value.toLocaleLowerCase('zh-CN').replace(PUNCTUATION, ' ')
  const tokens = new Set<string>()
  const cjk = [...normalized].filter(char => /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/.test(char))

  for (const char of cjk)
    tokens.add(char)
  for (let index = 0; index < cjk.length - 1; index += 1)
    tokens.add(`${cjk[index]}${cjk[index + 1]}`)
  for (const word of normalized.match(/[a-z0-9]{2,}/g) ?? [])
    tokens.add(word)

  return tokens
}

/**
 * Minimum length for a matching token.
 *
 * In Chinese a single character matches almost any sentence, so only bigrams
 * and whole Latin words carry signal. A one-character query ("嗯") matches
 * nothing rather than everything, which is the safe default here.
 */
const MIN_TOKEN_LENGTH = 2

/**
 * How well a memory matches a query.
 *
 * Tags are the primary signal, not a decoration. A memory's literal wording is
 * whatever the extractor happened to write; the tags are written specifically
 * as "words the user may use later for this". So a tag match scores as a
 * *phrase* match — the query contains the tag, not just shares a bigram with
 * it — while body matches are still allowed to contribute a partial score.
 *
 * That distinction is what keeps "你在干嘛" from surfacing a memory that merely
 * contains 干嘛 somewhere; nothing in that memory was tagged 干嘛.
 */
const TAG_PHRASE_WEIGHT = 0.75
const TAG_TERM_WEIGHT = 0.5

/**
 * Floor for a memory to surface on its wording alone.
 *
 * Below this it is only kept by the level/type exemptions in search(), so a
 * boundary or core fact is still always visible.
 */
const MIN_BODY_ONLY_SCORE = 0.5

/**
 * A body-only match must share at least this many distinct content words.
 *
 * One shared bigram is not evidence of a topic in Chinese: "知道啦" and a body
 * containing "不知道能干嘛" share only 知/道, and "想喝点东西" and "收拾东西"
 * share only 东西. Requiring two separate words makes those coincidences miss
 * while a real question ("无糖乌龙茶") still lights up the whole phrase.
 */
const MIN_BODY_ONLY_HITS = 2

/**
 * Body-only matches rank below tag-backed ones at the same nominal score, so a
 * curated tag outranks a coincidental overlap.
 */
const BODY_ONLY_DISCOUNT = 0.8

const QUERY_SYNONYMS: Record<string, string[]> = {
  住哪: ['住在', '住址'],
  我妈: ['妈妈'],
  我爸: ['爸爸'],
  学什: ['学习', '在学'],
  叫什: ['叫', '名字'],
  软件: ['autocad', 'rhino', '技能'],
  工作: ['职业', '工程师'],
  喝什: ['饮料', '茶'],
  吃什: ['食物', '火锅'],
  宠物: ['猫', '狗'],
  手机: ['荣耀', 'iphone'],
  音乐: ['周杰伦', '歌'],
  旅行: ['大理', '旅游'],
  睡眠: ['失眠', '睡觉'],
  通勤: ['电动车', '地铁'],
  称呼: ['名字', '叫'],
  生日: ['出生'],
  过敏: ['不能吃'],
  辣度: ['微辣', '辣'],
  游戏: ['棕尘埃'],
}

function expandQuery(queryText: string, query: Set<string>): Set<string> {
  const expanded = new Set(query)
  for (const [trigger, synonyms] of Object.entries(QUERY_SYNONYMS)) {
    if (queryText.includes(trigger)) {
      for (const synonym of synonyms) {
        for (const token of tokenize(synonym))
          expanded.add(token)
      }
    }
  }
  return expanded
}

function relevanceOf(
  queryText: string,
  rawQuery: Set<string>,
  memory: MemoryEntry,
): number {
  if (rawQuery.size === 0)
    return 0
  const query = expandQuery(queryText, rawQuery)

  const normalizedQuery = normalizeForPhrase(queryText)
  let tagScore = 0
  for (const tag of memory.tags) {
    const normalizedTag = normalizeForPhrase(tag)
    if (normalizedTag.length < MIN_TOKEN_LENGTH)
      continue
    // Whole tag appears in the query, e.g. tag "工作变动" in "最近工作变动很大".
    if (normalizedQuery.includes(normalizedTag)) {
      tagScore = Math.max(tagScore, TAG_PHRASE_WEIGHT)
      continue
    }
    // The query's content words appear inside the tag, e.g. tag "培训" and the
    // query "培训的事定了没". This is the direction that matters: the user's
    // wording should find the tag, not the reverse.
    const tagTokens = tokenize(tag)
    let hits = 0
    let total = 0
    for (const token of query) {
      if (token.length < MIN_TOKEN_LENGTH)
        continue
      total += 1
      if (tagTokens.has(token))
        hits += 1
    }
    if (total > 0)
      tagScore = Math.max(tagScore, (hits / total) * TAG_TERM_WEIGHT)
  }

  const bodyTokens = tokenize(`${memory.description} ${memory.body}`)
  let hits = 0
  let total = 0
  for (const token of query) {
    if (token.length < MIN_TOKEN_LENGTH)
      continue
    total += 1
    if (bodyTokens.has(token))
      hits += 1
  }
  const bodyScore = total > 0 ? hits / total : 0

  // A body-only match has to clear a higher bar. Tags are curated for retrieval;
  // the body is not. In Chinese a single shared bigram is nearly always a
  // coincidence across words: "知道啦" vs a body containing "不知道能干嘛"
  // shares only 知/道, and "好的" vs "比较好" shares only 好/的. Requiring two
  // separate hits removes that class of false positive. A one-word user query
  // is still served, but through its tags, not the body.
  // When a tag does match, the body is allowed to add on top of it.
  if (tagScore > 0)
    return Math.min(1, Math.max(tagScore, bodyScore))

  if (hits < MIN_BODY_ONLY_HITS)
    return 0
  return bodyScore >= MIN_BODY_ONLY_SCORE ? bodyScore * BODY_ONLY_DISCOUNT : 0
}

/** Lowercase and strip punctuation, keeping the characters for phrase checks. */
function normalizeForPhrase(value: string): string {
  return value.toLocaleLowerCase('zh-CN').replace(PUNCTUATION, '')
}

/**
 * Upper bound for a memory's retention half-life, in days.
 *
 * Stability grows every time a memory is retrieved, so without a ceiling an
 * old ephemeral event can reach hundreds of days and stop decaying entirely,
 * which crowds out newer and more relevant memories in ranking. The cap is
 * type-scoped: a one-off event should never become as durable as a boundary.
 */
function stabilityCap(type: MemoryType): number {
  if (type === 'boundary' || type === 'identity')
    return 730
  if (type === 'promise' || type === 'relationship' || type === 'preference' || type === 'profile')
    return 365
  if (type === 'event' || type === 'other')
    return 90
  if (type === 'state')
    return 30
  return 180
}

function effectiveStability(memory: MemoryEntry): number {
  return Math.min(Math.max(1, memory.stability), stabilityCap(memory.type))
}

/**
 * Freshness is measured from when the fact was true, not from when it was last
 * retrieved. Using access time creates a feedback loop: the more a memory is
 * retrieved, the fresher it looks, so it keeps winning retrieval forever.
 */
function freshnessOf(memory: MemoryEntry, now: number): number {
  const contentTime = memory.eventAt ?? memory.validFrom ?? memory.createdAt
  const days = Math.max(0, now - contentTime) / 86_400_000
  return Math.exp(-days / effectiveStability(memory))
}

/**
 * A memory is only reinforced when the query actually matched it. Retrieval
 * returns a fixed-size window, so without this gate a small memory set would
 * bump every row on every turn purely for being in the top N.
 */
const MIN_REINFORCE_RELEVANCE = 0.15

function isOpenPromise(memory: MemoryEntry): boolean {
  return memory.type === 'promise' && memory.temporalStatus !== 'done'
    && memory.temporalStatus !== 'cancelled' && memory.temporalStatus !== 'expired'
}

function shouldReinforce(memory: MemoryEntry, relevance: number): boolean {
  if (relevance >= MIN_REINFORCE_RELEVANCE)
    return true
  return memory.level >= 3 || memory.type === 'boundary' || isOpenPromise(memory)
}

function typeBoost(memory: MemoryEntry): number {
  if (memory.type === 'boundary' || isOpenPromise(memory))
    return 0.12
  if (memory.type === 'identity')
    return 0.08
  if (memory.type === 'relationship')
    return 0.06
  if (memory.type === 'preference')
    return 0.04
  return 0
}

/**
 * Temporal weight: imminent/overdue open items surface for follow-up, while
 * done/cancelled/expired items remain searchable history without crowding
 * current facts out of every prompt.
 */
function temporalBoost(memory: MemoryEntry, now: number, includeHistory = false): number {
  if (memory.temporalStatus === 'done' || memory.temporalStatus === 'cancelled'
    || memory.temporalStatus === 'expired') {
    return includeHistory ? 0 : -0.18
  }
  const target = memory.dueAt ?? memory.eventAt
  if (!target || memory.temporalStatus !== 'scheduled')
    return 0
  const delta = target - now
  if (delta < 0)
    return delta >= -7 * 86_400_000 ? 0.16 : 0.06
  if (delta <= 48 * 3_600_000)
    return 0.14
  if (delta <= 7 * 86_400_000)
    return 0.08
  return 0
}

export class SqliteMemoryStore implements MemoryStore {
  private transactionDepth = 0
  private readyPromise: Promise<void> = Promise.resolve()

  constructor(
    private readonly db: SqlDatabase,
    options: { legacyJsonPath?: string | undefined, characterId?: string | undefined } = {},
  ) {
    this.characterId = options.characterId ?? 'mai'
    if (options.legacyJsonPath)
      this.readyPromise = this.migrateLegacyJson(options.legacyJsonPath)
  }

  /**
   * Every row this store can see belongs to one character.
   *
   * Memory is the most intimate data in the app; without this scope, pointing
   * CHARACTER_ID at another card would let the new persona read (and the model
   * cite) facts the previous one was told in confidence.
   */
  private readonly characterId: string

  async list(options: MemoryListOptions = {}): Promise<MemoryEntry[]> {
    await this.readyPromise
    this.refreshTemporalStatusesNow(options.now ?? Date.now())
    this.expireStaleCandidates(options.now ?? Date.now())
    const statuses = options.status === undefined
      ? ['active']
      : options.status === 'all'
        ? ['candidate', 'active', 'superseded', 'corrected']
        : Array.isArray(options.status)
          ? options.status
          : [options.status]
    const clauses = [`character_id = ?`, `status IN (${statuses.map(() => '?').join(',')})`]
    const values: Array<string | number> = [this.characterId, ...statuses]

    if (options.types?.length) {
      clauses.push(`type IN (${options.types.map(() => '?').join(',')})`)
      values.push(...options.types)
    }

    const ftsQuery = options.query ? memoryFtsQuery(options.query) : undefined
    if (options.query && ftsQuery) {
      this.ensureFtsSync()
      const rows = this.db.prepare(`
        SELECT memories.*
        FROM memories_fts
        JOIN memories ON memories.id = memories_fts.memory_id
        WHERE memories_fts MATCH ?
          AND memories.character_id = ?
          AND memories.status IN (${statuses.map(() => '?').join(',')})
          ${options.types?.length ? `AND memories.type IN (${options.types.map(() => '?').join(',')})` : ''}
        ORDER BY bm25(memories_fts), memories.updated_at DESC
        LIMIT ? OFFSET ?
      `).all(
        ftsQuery,
        this.characterId,
        ...statuses,
        ...(options.types ?? []),
        options.limit ?? 500,
        options.offset ?? 0,
      ) as unknown as MemoryRow[]
      return rows.map(rowToMemory)
    }
    if (options.query && !ftsQuery)
      return []

    values.push(options.limit ?? 500, options.offset ?? 0)
    const rows = this.db.prepare(`
      SELECT * FROM memories
      WHERE ${clauses.join(' AND ')}
      ORDER BY updated_at DESC
      LIMIT ? OFFSET ?
    `).all(...values) as unknown as MemoryRow[]

    return rows.map(rowToMemory)
  }

  async count(options: MemoryListOptions = {}): Promise<number> {
    await this.readyPromise
    const statuses = options.status === undefined
      ? ['active']
      : options.status === 'all'
        ? ['candidate', 'active', 'superseded', 'corrected']
        : Array.isArray(options.status)
          ? options.status
          : [options.status]
    const ftsQuery = options.query ? memoryFtsQuery(options.query) : undefined
    if (options.query && !ftsQuery)
      return 0
    if (ftsQuery) {
      this.ensureFtsSync()
      const row = this.db.prepare(`
        SELECT COUNT(*) AS count
        FROM memories_fts
        JOIN memories ON memories.id = memories_fts.memory_id
        WHERE memories_fts MATCH ?
          AND memories.character_id = ?
          AND memories.status IN (${statuses.map(() => '?').join(',')})
          ${options.types?.length ? `AND memories.type IN (${options.types.map(() => '?').join(',')})` : ''}
      `).get(ftsQuery, this.characterId, ...statuses, ...(options.types ?? [])) as { count?: number } | undefined
      return Number(row?.count ?? 0)
    }
    const row = this.db.prepare(`
      SELECT COUNT(*) AS count FROM memories
      WHERE character_id = ? AND status IN (${statuses.map(() => '?').join(',')})
      ${options.types?.length ? `AND type IN (${options.types.map(() => '?').join(',')})` : ''}
    `).get(this.characterId, ...statuses, ...(options.types ?? [])) as { count?: number } | undefined
    return Number(row?.count ?? 0)
  }

  async read(id: string): Promise<MemoryEntry | undefined> {
    await this.readyPromise
    this.refreshTemporalStatusesNow(Date.now())
    return this.readNow(id)
  }

  async write(input: MemoryInput): Promise<MemoryEntry> {
    await this.readyPromise
    return this.writeNow(input)
  }

  writeNow(input: MemoryInput): MemoryEntry {
    // An explicit id may belong to another character. `readNow` is scoped, so
    // the row looks absent here and the INSERT would hit the conflict path and
    // re-parent (i.e. steal) it. A store must only ever touch its own rows.
    if (input.id && this.otherCharacterOwns(input.id))
      throw new Error('这条记忆属于另一个角色，不能在这里写入。')
    let existing = input.id ? this.readNow(input.id) : undefined
    const now = Date.now()
    const body = input.body.trim()
    if (!body)
      throw new Error('记忆内容不能为空。')
    const description = (input.description.trim() || body.slice(0, 80)).slice(0, 150)
    const type = input.type ?? existing?.type ?? 'other'
    const confidence = clamp01(input.confidence ?? existing?.confidence ?? 0.8)

    // A soft-deleted row can only arrive from an old backup. Purge it and
    // record its suppression before deciding whether this write may proceed;
    // writing over it would resurrect a fact the user already removed.
    if (existing?.status === 'deleted') {
      this.purgeMemory(existing, 'legacy-deleted')
      existing = undefined
    }

    const matchingSuppressions = this.matchingSuppressions(description, body)
    if (matchingSuppressions.length > 0 && !input.allowSuppressed)
      throw new Error('这条记忆已被遗忘或拒绝，不会重新保存。')

    const assessment = assessMemoryWrite({
      description,
      body,
      type,
      confidence,
      sensitivity: input.sensitivity ?? existing?.sensitivity,
      needsConfirmation: input.needsConfirmation ?? existing?.needsConfirmation,
      requestedStatus: input.status ?? existing?.status,
      source: input.source ?? 'system',
      explicitUserRequest: input.explicitUserRequest,
    })
    if (assessment.blocked)
      throw new Error('这类敏感信息不会保存到长期记忆。')

    const status = assessment.status
    const validFrom = input.validFrom ?? existing?.validFrom
    const validUntil = input.validUntil ?? existing?.validUntil
    const eventAt = input.eventAt ?? existing?.eventAt
    const dueAt = input.dueAt ?? existing?.dueAt
    const recurrence = normalizeRecurrence(input.recurrence ?? existing?.recurrence)
    const timezone = input.timezone && isValidTimezone(input.timezone)
      ? input.timezone
      : existing?.timezone && isValidTimezone(existing.timezone)
        ? existing.timezone
        : (eventAt || dueAt || validUntil) && (type === 'event' || type === 'promise' || type === 'state')
          ? DEFAULT_MEMORY_TIMEZONE
          : undefined
    let resolvedTemporalStatus = input.temporalStatus ?? existing?.temporalStatus
    if (!resolvedTemporalStatus && (eventAt || dueAt || (type === 'state' && validUntil))) {
      if (type === 'event' && eventAt && eventAt <= now)
        resolvedTemporalStatus = 'done'
      else if (type === 'state' && validUntil && validUntil <= now)
        resolvedTemporalStatus = 'expired'
      else if (type === 'event' || type === 'promise' || type === 'state')
        resolvedTemporalStatus = 'scheduled'
    }
    const temporalCompletedAt = resolvedTemporalStatus && resolvedTemporalStatus !== 'scheduled'
      ? input.temporalCompletedAt ?? existing?.temporalCompletedAt ?? now
      : input.temporalCompletedAt ?? existing?.temporalCompletedAt
    const entry: MemoryEntry = {
      id: existing?.id ?? input.id ?? crypto.randomUUID(),
      type,
      level: input.level ?? existing?.level ?? 2,
      description,
      body,
      tags: [...new Set(input.tags ?? existing?.tags ?? [])].slice(0, 10),
      status,
      confidence,
      importance: clamp01(input.importance ?? existing?.importance ?? 0.5),
      stability: Math.max(1, input.stability ?? existing?.stability ?? 30),
      sensitivity: assessment.sensitivity,
      needsConfirmation: assessment.needsConfirmation,
      sourceMessageIds: [...new Set(input.sourceMessageIds ?? existing?.sourceMessageIds ?? [])],
      ...((input.evidence ?? existing?.evidence)?.trim()
        ? { evidence: (input.evidence ?? existing?.evidence)?.trim().slice(0, 500) }
        : {}),
      ...(input.pendingAction ?? existing?.pendingAction
        ? { pendingAction: input.pendingAction ?? existing?.pendingAction }
        : {}),
      ...(validFrom ? { validFrom } : {}),
      ...(validUntil ? { validUntil } : {}),
      ...(eventAt ? { eventAt } : {}),
      ...(dueAt ? { dueAt } : {}),
      ...(resolvedTemporalStatus ? { temporalStatus: resolvedTemporalStatus } : {}),
      ...((input.temporalExpression ?? existing?.temporalExpression)?.trim()
        ? { temporalExpression: (input.temporalExpression ?? existing?.temporalExpression)?.trim().slice(0, 80) }
        : {}),
      ...(input.temporalPrecision ?? existing?.temporalPrecision
        ? { temporalPrecision: input.temporalPrecision ?? existing?.temporalPrecision }
        : {}),
      ...(timezone ? { timezone } : {}),
      ...(recurrence ? { recurrence } : {}),
      ...(temporalCompletedAt ? { temporalCompletedAt } : {}),
      ...(existing?.lastAccessedAt ? { lastAccessedAt: existing.lastAccessedAt } : {}),
      accessCount: existing?.accessCount ?? 0,
      createdAt: existing?.createdAt ?? input.createdAt ?? now,
      updatedAt: input.updatedAt ?? now,
      ...(existing?.supersededBy ? { supersededBy: existing.supersededBy } : {}),
      version: existing ? existing.version + 1 : 1,
      // Only basic profile facts can be shared, and only when user opts in.
      ...(((input.shared ?? existing?.shared) && (type === 'profile' || type === 'identity'))
        ? { shared: true }
        : {}),
    }

    return this.transaction(() => {
      if (input.allowSuppressed) {
        for (const suppression of matchingSuppressions)
          this.db.prepare('DELETE FROM memory_suppressions WHERE id = ?').run(suppression.id)
      }
      if (existing)
        this.saveVersion(existing, 'update')

      this.db.prepare(`
        INSERT INTO memories (
          id, character_id, type, level, description, body, tags, status, confidence, importance,
          stability, sensitivity, needs_confirmation, source_message_ids, evidence,
          pending_action, valid_from, valid_until, event_at, due_at,
          temporal_status, temporal_expression, temporal_precision, timezone,
          recurrence_rule, temporal_completed_at, last_accessed_at, access_count,
          created_at, updated_at, superseded_by, version, shared
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          type = excluded.type,
          level = excluded.level,
          description = excluded.description,
          body = excluded.body,
          tags = excluded.tags,
          status = excluded.status,
          confidence = excluded.confidence,
          importance = excluded.importance,
          stability = excluded.stability,
          sensitivity = excluded.sensitivity,
          needs_confirmation = excluded.needs_confirmation,
          source_message_ids = excluded.source_message_ids,
          evidence = excluded.evidence,
          pending_action = excluded.pending_action,
          valid_from = excluded.valid_from,
          valid_until = excluded.valid_until,
          event_at = excluded.event_at,
          due_at = excluded.due_at,
          temporal_status = excluded.temporal_status,
          temporal_expression = excluded.temporal_expression,
          temporal_precision = excluded.temporal_precision,
          timezone = excluded.timezone,
          recurrence_rule = excluded.recurrence_rule,
          temporal_completed_at = excluded.temporal_completed_at,
          last_accessed_at = excluded.last_accessed_at,
          access_count = excluded.access_count,
          updated_at = excluded.updated_at,
          superseded_by = excluded.superseded_by,
          version = excluded.version,
          shared = excluded.shared
      `).run(
        entry.id,
        this.characterId,
        entry.type,
        entry.level,
        entry.description,
        entry.body,
        stringifyArray(entry.tags),
        entry.status,
        entry.confidence,
        entry.importance,
        entry.stability,
        entry.sensitivity,
        entry.needsConfirmation ? 1 : 0,
        stringifyArray(entry.sourceMessageIds),
        entry.evidence ?? null,
        entry.pendingAction ? JSON.stringify(entry.pendingAction) : null,
        entry.validFrom ?? null,
        entry.validUntil ?? null,
        entry.eventAt ?? null,
        entry.dueAt ?? null,
        entry.temporalStatus ?? null,
        entry.temporalExpression ?? null,
        entry.temporalPrecision ?? null,
        entry.timezone ?? null,
        entry.recurrence ? JSON.stringify(entry.recurrence) : null,
        entry.temporalCompletedAt ?? null,
        entry.lastAccessedAt ?? null,
        entry.accessCount,
        entry.createdAt,
        entry.updatedAt,
        entry.supersededBy ?? null,
        entry.version,
        entry.shared ? 1 : 0,
      )

      this.indexMemory(entry)
      if (!existing)
        this.saveVersion(entry, 'create')

      return entry
    })
  }

  /** Basic profile facts other characters marked shareable. Opt-in only. */
  sharedProfileMemories(limit = 4): MemoryEntry[] {
    const rows = this.db.prepare(`
      SELECT * FROM memories
      WHERE shared = 1 AND status = 'active' AND character_id != ?
        AND type IN ('profile', 'identity') AND sensitivity != 'sensitive'
      ORDER BY importance DESC, updated_at DESC
      LIMIT ?
    `).all(this.characterId, limit) as unknown as MemoryRow[]
    return rows.map(rowToMemory)
  }

  /** Candidates nobody reviewed for 30 days expire instead of piling up. */
  expireStaleCandidates(now = Date.now()): number {
    const cutoff = now - 30 * 24 * 60 * 60 * 1000
    const rows = this.db.prepare(`
      SELECT * FROM memories
      WHERE character_id = ? AND status = 'candidate' AND created_at < ?
    `).all(this.characterId, cutoff) as unknown as MemoryRow[]
    for (const row of rows)
      this.purgeMemory(rowToMemory(row), 'candidate-expired')
    return rows.length
  }

  async search(query: MemorySearchQuery): Promise<ScoredMemory[]> {
    await this.readyPromise
    const now = query.now ?? Date.now()
    this.refreshTemporalStatusesNow(now)
    const queryText = query.text ?? ''
    const contextText = query.contextText ?? ''
    const queryTokens = tokenize(queryText)
    const contextTokens = tokenize(contextText)
    const limit = Math.max(1, Math.min(50, query.limit ?? 8))

    // Candidate pool is layered, not "latest 500": FTS topic matches, core
    // facts, open follow-ups, and a recent window. An old core memory stays
    // reachable after thousands of newer ones.
    const pool = new Map<string, MemoryEntry>()
    const addRows = (rows: MemoryRow[]) => {
      for (const row of rows)
        pool.set(row.id, rowToMemory(row))
    }
    const typeClause = query.types?.length
      ? `AND type IN (${query.types.map(() => '?').join(',')})`
      : ''
    const typeValues = query.types ?? []

    const ftsQuery = memoryFtsQuery(`${queryText}\n${contextText}`)
    const ftsMatchedIds = new Set<string>()
    if (ftsQuery && this.ftsAvailable()) {
      this.ensureFtsSync()
      const ftsRows = this.db.prepare(`
        SELECT memories.*
        FROM memories_fts
        JOIN memories ON memories.id = memories_fts.memory_id
        WHERE memories_fts MATCH ?
          AND memories.character_id = ?
          AND memories.status = 'active'
          ${typeClause.replaceAll('type', 'memories.type')}
        ORDER BY bm25(memories_fts)
        LIMIT 200
      `).all(ftsQuery, this.characterId, ...typeValues) as unknown as MemoryRow[]
      for (const row of ftsRows)
        ftsMatchedIds.add(row.id)
      addRows(ftsRows)
    }
    // Core layer.
    addRows(this.db.prepare(`
      SELECT * FROM memories
      WHERE character_id = ? AND status = 'active' ${typeClause}
        AND (level >= 3 OR type IN ('boundary', 'identity', 'profile'))
      ORDER BY importance DESC, updated_at DESC
      LIMIT 60
    `).all(this.characterId, ...typeValues) as unknown as MemoryRow[])
    // Follow-up layer.
    addRows(this.db.prepare(`
      SELECT * FROM memories
      WHERE character_id = ? AND status = 'active' ${typeClause}
        AND temporal_status = 'scheduled'
        AND COALESCE(due_at, event_at) IS NOT NULL
        AND COALESCE(due_at, event_at) <= ?
      ORDER BY COALESCE(due_at, event_at) ASC
      LIMIT 40
    `).all(this.characterId, ...typeValues, now + 7 * 86_400_000) as unknown as MemoryRow[])
    // Recent layer.
    addRows(this.db.prepare(`
      SELECT * FROM memories
      WHERE character_id = ? AND status = 'active' ${typeClause}
      ORDER BY updated_at DESC
      LIMIT 100
    `).all(this.characterId, ...typeValues) as unknown as MemoryRow[])

    const memories = [...pool.values()].filter((memory) => {
      if (query.levels && !query.levels.includes(memory.level))
        return false
      if (!query.includeTemporalHistory
        && memory.temporalStatus === 'expired'
        && memory.type !== 'event')
        return false
      if (!query.includeTemporalHistory && memory.validUntil && memory.validUntil <= now
        && (memory.type === 'state' || memory.type === 'promise'))
        return false
      return true
    })

    const scored = memories.map((memory) => {
      const latestRelevance = relevanceOf(queryText, queryTokens, memory)
      const contextRelevance = contextText
        ? relevanceOf(contextText, contextTokens, memory)
        : 0
      // 指代型问题（“那件事后来呢”）靠上下文，最新消息仍占主导。
      const relevance = Math.min(1, Math.max(
        latestRelevance * 0.75 + contextRelevance * 0.45,
        query.includeWeakMatches && ftsMatchedIds.has(memory.id) ? 0.2 : 0,
      ))
      const freshness = freshnessOf(memory, now)
      const levelWeight = [0.05, 0.15, 0.3, 0.5][memory.level] ?? 0.3
      const score = relevance * 0.45
        + memory.importance * 0.2
        + memory.confidence * 0.1
        + freshness * 0.15
        + levelWeight * 0.1
        + typeBoost(memory)
        + temporalBoost(memory, now, query.includeTemporalHistory)
      const layer: MemoryRecallLayer = isOpenPromise(memory)
        && memory.temporalStatus === 'scheduled'
        && (memory.dueAt ?? memory.eventAt ?? Infinity) <= now + 7 * 86_400_000
        ? 'followup'
        : relevance > 0 && (memory.type === 'event' || memory.type === 'relationship')
          ? 'experience'
          : relevance > 0
            ? 'topic'
            : 'core'
      return { memory, score, relevance, freshness, layer }
    }).sort((left, right) => right.score - left.score)

    // Layer budgets: relevant topic/experience memories get most slots;
    // unrelated core facts and follow-ups cannot crowd them out.
    const selected: typeof scored = []
    const selectedIds = new Set<string>()
    const take = (items: typeof scored, max: number) => {
      let taken = 0
      for (const item of items) {
        if (selected.length >= limit || taken >= max)
          break
        if (selectedIds.has(item.memory.id))
          continue
        selected.push(item)
        selectedIds.add(item.memory.id)
        taken += 1
      }
    }
    const relevant = scored.filter(item => item.relevance > 0)
    take(relevant.filter(item => item.layer === 'topic' || item.layer === 'experience'), limit)
    take(scored.filter(item => item.layer === 'followup'), 2)
    // Core slot: boundaries always; other core facts only when highly
    // important, and at most two unrelated ones.
    take(scored.filter(item => item.layer === 'core'
      && (item.memory.type === 'boundary' || item.memory.importance >= 0.85)), 2)
    take(scored.filter(item => item.relevance > 0), limit)
    if (selected.length === 0 && !queryText.trim() && !contextText.trim())
      take(scored, Math.min(limit, 4))
    selected.sort((left, right) => right.score - left.score)

    // Search alone does not reinforce. Explicit reinforce=true is kept for
    // callers that know the result was used; normal paths call reinforce()
    // for the memories actually read/injected.
    if (query.reinforce === true) {
      await this.reinforce(
        selected.filter(item => shouldReinforce(item.memory, item.relevance))
          .map(item => item.memory.id),
        now,
      )
    }
    return selected
  }

  async confirm(id: string): Promise<MemoryEntry | undefined> {
    await this.readyPromise
    const existing = this.readNow(id)
    if (!existing)
      return undefined
    if (existing.status === 'deleted') {
      this.purgeMemory(existing, 'legacy-deleted')
      return undefined
    }

    return this.transaction(() => {
      this.saveVersion(existing, 'confirm')
      const now = Date.now()
      this.db.prepare(`
        UPDATE memories
        SET status = 'active',
            needs_confirmation = 0,
            pending_action = NULL,
            confidence = MAX(confidence, 0.85),
            version = version + 1,
            updated_at = ?
        WHERE id = ? AND character_id = ?
      `).run(now, id, this.characterId)

      // A candidate that replaces/conflicts with an old fact only retires the
      // old one now that the user has accepted the new one. Rejecting the
      // candidate leaves the old fact untouched.
      const pending = existing.pendingAction
      if (pending) {
        const relation = pending.action === 'correct'
          ? 'corrects'
          : pending.action === 'merge'
            ? 'merged_into'
            : pending.action === 'conflict'
              ? 'conflicts_with'
              : 'supersedes'
        const oldStatus = pending.action === 'correct' ? 'corrected' : 'superseded'
        const targets = [...new Set([
          ...(pending.targetMemoryId ? [pending.targetMemoryId] : []),
          ...pending.relatedMemoryIds,
        ])].filter(targetId => targetId !== id)
        for (const targetId of targets)
          this.supersedeNow(targetId, id, relation, oldStatus)
      }
      this.refreshTemporalStatusesNow(now)
      return this.readNow(id)
    })
  }

  async reject(id: string): Promise<boolean> {
    await this.readyPromise
    const existing = this.readNow(id)
    if (!existing)
      return false
    this.purgeMemory(existing, 'rejected')
    return true
  }

  async correct(id: string, input: MemoryInput, reason = 'user correction'): Promise<MemoryEntry | undefined> {
    await this.readyPromise
    const existing = this.readNow(id)
    if (!existing)
      return undefined
    if (existing.status === 'deleted') {
      this.purgeMemory(existing, 'legacy-deleted')
      return undefined
    }

    return this.transaction(() => {
      const next = this.writeNow({
        ...input,
        id: undefined,
        type: input.type ?? existing.type,
        level: input.level ?? existing.level,
        status: input.status ?? 'active',
        confidence: input.confidence ?? Math.max(existing.confidence, 0.85),
        importance: input.importance ?? existing.importance,
        stability: input.stability ?? existing.stability,
        sensitivity: input.sensitivity ?? existing.sensitivity,
        needsConfirmation: input.needsConfirmation ?? false,
        sourceMessageIds: input.sourceMessageIds ?? existing.sourceMessageIds,
        tags: input.tags ?? existing.tags,
        validFrom: input.validFrom ?? existing.validFrom,
        validUntil: input.validUntil ?? existing.validUntil,
        eventAt: input.eventAt ?? existing.eventAt,
        dueAt: input.dueAt ?? existing.dueAt,
        temporalStatus: input.temporalStatus ?? existing.temporalStatus,
        temporalExpression: input.temporalExpression ?? existing.temporalExpression,
        temporalPrecision: input.temporalPrecision ?? existing.temporalPrecision,
        timezone: input.timezone ?? existing.timezone,
        recurrence: input.recurrence ?? existing.recurrence,
        temporalCompletedAt: input.temporalCompletedAt ?? existing.temporalCompletedAt,
      })

      this.saveVersion(existing, `correct:${reason}`)
      this.db.prepare(`
        UPDATE memories
        SET status = 'corrected',
            superseded_by = ?,
            needs_confirmation = 0,
            pending_action = NULL,
            version = version + 1,
            updated_at = ?
        WHERE id = ? AND character_id = ?
      `).run(next.id, Date.now(), id, this.characterId)

      this.db.prepare(`
        INSERT INTO memory_relations (id, from_memory_id, to_memory_id, relation_type, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(crypto.randomUUID(), id, next.id, 'corrects', Date.now())

      return next
    })
  }

  async supersede(
    id: string,
    replacementId: string,
    relation: 'supersedes' | 'corrects' | 'merged_into' | 'conflicts_with' = 'supersedes',
    status: 'superseded' | 'corrected' = 'superseded',
  ): Promise<boolean> {
    await this.readyPromise
    return this.transaction(() => this.supersedeNow(id, replacementId, relation, status))
  }

  supersedeNow(
    id: string,
    replacementId: string,
    relation: 'supersedes' | 'corrects' | 'merged_into' | 'conflicts_with',
    status: 'superseded' | 'corrected',
  ): boolean {
    if (id === replacementId)
      return false
    const existing = this.readNow(id)
    const replacement = this.readNow(replacementId)
    if (!existing || !replacement)
      return false
    if (existing.status === 'deleted') {
      this.purgeMemory(existing, 'legacy-deleted')
      return false
    }
    if (existing.status === status && existing.supersededBy === replacementId)
      return true

    this.saveVersion(existing, `${relation}:${replacementId}`)
    this.db.prepare(`
      UPDATE memories
      SET status = ?,
          superseded_by = ?,
          needs_confirmation = 0,
          pending_action = NULL,
          valid_until = CASE
            WHEN valid_until IS NULL OR valid_until > ? THEN ?
            ELSE valid_until
          END,
          temporal_status = CASE
            WHEN temporal_status = 'scheduled' THEN 'cancelled'
            ELSE temporal_status
          END,
          version = version + 1,
          updated_at = ?
      WHERE id = ? AND character_id = ?
    `).run(
      status,
      replacementId,
      replacement.validFrom ?? replacement.createdAt,
      replacement.validFrom ?? replacement.createdAt,
      Date.now(),
      id,
      this.characterId,
    )

    const relationExists = this.db.prepare(`
      SELECT id FROM memory_relations
      WHERE from_memory_id = ? AND to_memory_id = ? AND relation_type = ?
    `).get(id, replacementId, relation) as { id?: string } | undefined
    if (!relationExists) {
      this.db.prepare(`
        INSERT INTO memory_relations (id, from_memory_id, to_memory_id, relation_type, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(crypto.randomUUID(), id, replacementId, relation, Date.now())
    }
    return true
  }

  async forget(id: string): Promise<boolean> {
    await this.readyPromise
    const existing = this.readNow(id)
    if (!existing)
      return false
    this.purgeMemory(existing, 'forgotten')
    return true
  }

  async isSuppressed(description: string, body: string): Promise<boolean> {
    await this.readyPromise
    return this.isSuppressedNow(description, body)
  }

  isSuppressedNow(description: string, body: string): boolean {
    return this.matchingSuppressions(description, body).length > 0
  }

  async clear(): Promise<void> {
    await this.readyPromise
    this.transaction(() => {
      const ids = (this.db.prepare('SELECT id FROM memories WHERE character_id = ?')
        .all(this.characterId) as Array<{ id: string }>).map(row => row.id)
      if (ids.length > 0) {
        const placeholders = ids.map(() => '?').join(',')
        this.db.prepare(`DELETE FROM memory_relations WHERE from_memory_id IN (${placeholders}) OR to_memory_id IN (${placeholders})`)
          .run(...ids, ...ids)
        this.db.prepare(`DELETE FROM memory_versions WHERE memory_id IN (${placeholders})`).run(...ids)
        this.db.prepare('DELETE FROM memories_fts WHERE character_id = ?').run(this.characterId)
        this.db.prepare('DELETE FROM memories WHERE character_id = ?').run(this.characterId)
      }
      // Clearing memory is a reset, so the derived suppression fingerprints
      // go too rather than remaining as hidden memory-derived data.
      this.db.prepare('DELETE FROM memory_suppressions WHERE character_id = ?').run(this.characterId)
      // Pending extraction jobs hold copies of recent turns; clearing memory
      // must not let an old queued turn recreate facts afterwards.
      const jobsTable = this.db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_extraction_jobs'",
      ).get() as { name?: string } | undefined
      if (jobsTable)
        this.db.prepare('DELETE FROM memory_extraction_jobs WHERE character_id = ?').run(this.characterId)
    })
  }

  async stats(): Promise<MemoryStats> {
    await this.readyPromise
    const now = Date.now()
    this.refreshTemporalStatusesNow(now)
    const row = this.db.prepare(`
      SELECT
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
        SUM(CASE WHEN status = 'candidate' THEN 1 ELSE 0 END) AS candidates,
        COUNT(*) AS total,
        SUM(CASE
          WHEN status = 'active' AND temporal_status = 'scheduled'
            AND COALESCE(due_at, event_at) IS NOT NULL
            AND COALESCE(due_at, event_at) <= ?
          THEN 1 ELSE 0 END) AS follow_ups
      FROM memories
      WHERE status != 'deleted' AND character_id = ?
    `).get(now + 7 * 86_400_000, this.characterId) as {
      active?: number | null
      candidates?: number | null
      total?: number | null
      follow_ups?: number | null
    } | undefined

    return {
      active: Number(row?.active ?? 0),
      candidates: Number(row?.candidates ?? 0),
      total: Number(row?.total ?? 0),
      followUps: Number(row?.follow_ups ?? 0),
    }
  }

  async setTemporalStatus(
    id: string,
    status: MemoryTemporalStatus,
    now = Date.now(),
  ): Promise<MemoryEntry | undefined> {
    await this.readyPromise
    const existing = this.readNow(id)
    if (!existing || existing.status === 'deleted')
      return undefined
    return this.transaction(() => {
      this.saveVersion(existing, `temporal:${status}`)
      // Completing one occurrence of a recurring item advances it instead of
      // closing the whole series.
      if (status === 'done' && existing.recurrence && (existing.dueAt || existing.eventAt)) {
        const timezone = existing.timezone && isValidTimezone(existing.timezone)
          ? existing.timezone
          : DEFAULT_MEMORY_TIMEZONE
        let dueAt = existing.dueAt
        let eventAt = existing.eventAt
        let validFrom = existing.validFrom
        let validUntil = existing.validUntil
        let guard = 0
        while ((dueAt ?? eventAt ?? 0) <= now && guard < 366) {
          const before = dueAt ?? eventAt as number
          if (dueAt)
            dueAt = addRecurrence(dueAt, existing.recurrence, timezone)
          if (eventAt)
            eventAt = addRecurrence(eventAt, existing.recurrence, timezone)
          const delta = (dueAt ?? eventAt as number) - before
          if (validFrom)
            validFrom += delta
          if (validUntil)
            validUntil += delta
          guard += 1
        }
        const next = dueAt ?? eventAt
        if (next && (!existing.recurrence.until || next <= existing.recurrence.until)) {
          this.db.prepare(`
            UPDATE memories
            SET due_at = ?, event_at = ?, valid_from = ?, valid_until = ?,
                temporal_status = 'scheduled', temporal_completed_at = ?,
                version = version + 1, updated_at = ?
            WHERE id = ? AND character_id = ?
          `).run(
            dueAt ?? null,
            eventAt ?? null,
            validFrom ?? null,
            validUntil ?? null,
            now,
            now,
            id,
            this.characterId,
          )
          return this.readNow(id)
        }
      }
      this.db.prepare(`
        UPDATE memories
        SET temporal_status = ?,
            temporal_completed_at = ?,
            version = version + 1,
            updated_at = ?
        WHERE id = ? AND character_id = ?
      `).run(
        status,
        status === 'scheduled' ? null : now,
        now,
        id,
        this.characterId,
      )
      return this.readNow(id)
    })
  }

  async followUps(now = Date.now(), limit = 20): Promise<MemoryEntry[]> {
    await this.readyPromise
    this.refreshTemporalStatusesNow(now)
    const rows = this.db.prepare(`
      SELECT * FROM memories
      WHERE character_id = ?
        AND status = 'active'
        AND temporal_status = 'scheduled'
        AND COALESCE(due_at, event_at) IS NOT NULL
        AND COALESCE(due_at, event_at) <= ?
      ORDER BY COALESCE(due_at, event_at) ASC, importance DESC
      LIMIT ?
    `).all(
      this.characterId,
      now + 7 * 86_400_000,
      Math.max(1, Math.min(100, limit)),
    ) as unknown as MemoryRow[]
    return rows.map(rowToMemory)
  }

  async refreshTemporalStatuses(now = Date.now()): Promise<number> {
    await this.readyPromise
    return this.refreshTemporalStatusesNow(now)
  }

  private refreshTemporalStatusesNow(now: number): number {
    const rows = this.db.prepare(`
      SELECT * FROM memories
      WHERE character_id = ?
        AND status IN ('active', 'candidate')
        AND temporal_status = 'scheduled'
        AND (event_at IS NOT NULL OR due_at IS NOT NULL OR valid_until IS NOT NULL)
    `).all(this.characterId) as unknown as MemoryRow[]
    let changed = 0
    for (const row of rows) {
      const entry = rowToMemory(row)
      const transition = this.temporalTransition(entry, now)
      if (!transition)
        continue
      this.saveVersion(entry, `temporal:${transition.temporalStatus}`)
      this.db.prepare(`
        UPDATE memories
        SET event_at = ?, due_at = ?, valid_from = ?, valid_until = ?,
            temporal_status = ?, temporal_completed_at = ?,
            version = version + 1, updated_at = ?
        WHERE id = ? AND character_id = ?
      `).run(
        transition.eventAt ?? null,
        transition.dueAt ?? null,
        transition.validFrom ?? null,
        transition.validUntil ?? null,
        transition.temporalStatus,
        transition.temporalCompletedAt ?? null,
        now,
        entry.id,
        this.characterId,
      )
      changed += 1
    }
    return changed
  }

  private temporalTransition(
    entry: MemoryEntry,
    now: number,
  ): {
    eventAt?: number | undefined
    dueAt?: number | undefined
    validFrom?: number | undefined
    validUntil?: number | undefined
    temporalStatus: MemoryTemporalStatus
    temporalCompletedAt?: number | undefined
  } | undefined {
    const timezone = entry.timezone && isValidTimezone(entry.timezone)
      ? entry.timezone
      : DEFAULT_MEMORY_TIMEZONE
    const target = entry.dueAt ?? entry.eventAt

    if (entry.recurrence && target && target <= now) {
      let dueAt = entry.dueAt
      let eventAt = entry.eventAt
      let validFrom = entry.validFrom
      let validUntil = entry.validUntil
      let guard = 0
      while ((dueAt ?? eventAt ?? 0) <= now && guard < 366) {
        const before = dueAt ?? eventAt as number
        if (dueAt)
          dueAt = addRecurrence(dueAt, entry.recurrence, timezone)
        if (eventAt)
          eventAt = addRecurrence(eventAt, entry.recurrence, timezone)
        const delta = (dueAt ?? eventAt as number) - before
        if (validFrom)
          validFrom += delta
        if (validUntil)
          validUntil += delta
        guard += 1
      }
      const next = dueAt ?? eventAt
      if (next && (!entry.recurrence.until || next <= entry.recurrence.until)) {
        return {
          eventAt,
          dueAt,
          validFrom,
          validUntil,
          temporalStatus: 'scheduled',
          temporalCompletedAt: entry.temporalCompletedAt,
        }
      }
      return {
        eventAt: entry.eventAt,
        dueAt: entry.dueAt,
        validFrom: entry.validFrom,
        validUntil: entry.validUntil,
        temporalStatus: entry.type === 'event' ? 'done' : 'expired',
        temporalCompletedAt: now,
      }
    }

    if (entry.type === 'event' && entry.eventAt) {
      const grace = entry.validUntil && entry.validUntil > entry.eventAt
        ? entry.validUntil
        : entry.eventAt + (entry.temporalPrecision === 'exact' ? 2 * 3_600_000 : 24 * 3_600_000)
      if (grace <= now) {
        return {
          eventAt: entry.eventAt,
          dueAt: entry.dueAt,
          validFrom: entry.validFrom,
          validUntil: entry.validUntil,
          temporalStatus: 'done',
          temporalCompletedAt: entry.eventAt,
        }
      }
      return undefined
    }

    if (entry.validUntil && entry.validUntil <= now
      && (entry.type === 'state' || entry.type === 'promise' || entry.type === 'other')) {
      return {
        eventAt: entry.eventAt,
        dueAt: entry.dueAt,
        validFrom: entry.validFrom,
        validUntil: entry.validUntil,
        temporalStatus: 'expired',
        temporalCompletedAt: entry.validUntil,
      }
    }

    // An overdue promise stays in the follow-up queue for a while; it is not
    // silently marked done. After 30 days it stops masquerading as current.
    if (entry.type === 'promise' && entry.dueAt && entry.dueAt < now - 30 * 86_400_000) {
      return {
        eventAt: entry.eventAt,
        dueAt: entry.dueAt,
        validFrom: entry.validFrom,
        validUntil: entry.validUntil,
        temporalStatus: 'expired',
        temporalCompletedAt: now,
      }
    }
    return undefined
  }

  transaction<T>(work: () => T): T {
    if (this.transactionDepth > 0)
      return work()
    this.db.exec('BEGIN IMMEDIATE')
    this.transactionDepth += 1
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    }
    catch (error) {
      try {
        this.db.exec('ROLLBACK')
      }
      catch {
        // Preserve the original failure.
      }
      throw error
    }
    finally {
      this.transactionDepth -= 1
    }
  }

  private suppressions(): Array<MemorySuppression & { id: string }> {
    const rows = this.db.prepare(`
      SELECT id, description_fingerprint, body_fingerprint,
             description_token_hashes, body_token_hashes
      FROM memory_suppressions
      WHERE character_id = ?
    `).all(this.characterId) as unknown as MemorySuppressionRow[]
    return rows.map(row => ({
      id: row.id,
      descriptionFingerprint: row.description_fingerprint,
      bodyFingerprint: row.body_fingerprint,
      descriptionTokenHashes: parseStringArray(row.description_token_hashes),
      bodyTokenHashes: parseStringArray(row.body_token_hashes),
    }))
  }

  private matchingSuppressions(
    description: string,
    body: string,
  ): Array<MemorySuppression & { id: string }> {
    return this.suppressions().filter(suppression => (
      matchesMemorySuppression(description, body, [suppression])
    ))
  }

  private ftsAvailable(): boolean {
    const row = this.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memories_fts'",
    ).get() as { name?: string } | undefined
    return Boolean(row)
  }

  private indexMemory(entry: MemoryEntry, characterId = this.characterId): void {
    if (!this.ftsAvailable())
      return
    this.db.prepare('DELETE FROM memories_fts WHERE memory_id = ?').run(entry.id)
    this.db.prepare(`
      INSERT INTO memories_fts (memory_id, character_id, search_text)
      VALUES (?, ?, ?)
    `).run(
      entry.id,
      characterId,
      memorySearchText([
        entry.description,
        entry.body,
        entry.tags.join(' '),
        entry.evidence,
        entry.temporalExpression,
      ]),
    )
  }

  private deleteFts(id: string): void {
    if (this.ftsAvailable())
      this.db.prepare('DELETE FROM memories_fts WHERE memory_id = ?').run(id)
  }

  /**
   * FTS is derived data. Rebuild this character's index when counts drift
   * (migration, backup import, or a database written by an older build).
   */
  private ensureFtsSync(): void {
    if (!this.ftsAvailable())
      return
    const memoryCount = this.db.prepare(
      'SELECT COUNT(*) AS count FROM memories WHERE character_id = ?',
    ).get(this.characterId) as { count?: number } | undefined
    const ftsCount = this.db.prepare(
      'SELECT COUNT(*) AS count FROM memories_fts WHERE character_id = ?',
    ).get(this.characterId) as { count?: number } | undefined
    if (Number(memoryCount?.count ?? 0) === Number(ftsCount?.count ?? 0))
      return
    const rows = this.db.prepare(
      'SELECT * FROM memories WHERE character_id = ?',
    ).all(this.characterId) as unknown as MemoryRow[]
    this.transaction(() => {
      this.db.prepare('DELETE FROM memories_fts WHERE character_id = ?').run(this.characterId)
      for (const row of rows)
        this.indexMemory(rowToMemory(row))
    })
  }

  async reinforce(ids: string[], now = Date.now()): Promise<void> {
    await this.readyPromise
    for (const id of [...new Set(ids)]) {
      const entry = this.readNow(id)
      if (!entry || entry.status !== 'active')
        continue
      this.db.prepare(`
        UPDATE memories
        SET last_accessed_at = ?,
            access_count = access_count + 1,
            stability = MIN(stability * 1.03, ?)
        WHERE id = ? AND character_id = ?
      `).run(now, stabilityCap(entry.type), id, this.characterId)
    }
  }

  /**
   * Remove every plaintext copy of one memory.
   *
   * Only a suppression fingerprint remains, so the extractor cannot learn the
   * same fact again while no readable version survives in the database.
   */
  private purgeMemory(memory: MemoryEntry, reason: string): void {
    this.transaction(() => {
      const suppression = createMemorySuppression(memory.description, memory.body)
      this.db.prepare(`
        INSERT INTO memory_suppressions (
          id, character_id, description_fingerprint, body_fingerprint,
          description_token_hashes, body_token_hashes, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        crypto.randomUUID(),
        this.characterId,
        suppression.descriptionFingerprint,
        suppression.bodyFingerprint,
        JSON.stringify(suppression.descriptionTokenHashes),
        JSON.stringify(suppression.bodyTokenHashes),
        reason,
        Date.now(),
      )
      this.db.prepare('DELETE FROM memory_relations WHERE from_memory_id = ? OR to_memory_id = ?')
        .run(memory.id, memory.id)
      this.db.prepare('DELETE FROM memory_versions WHERE memory_id = ?').run(memory.id)
      this.deleteFts(memory.id)
      this.db.prepare('DELETE FROM memories WHERE id = ? AND character_id = ?')
        .run(memory.id, this.characterId)
    })
  }

  private saveVersion(memory: MemoryEntry, reason: string) {
    this.db.prepare(`
      INSERT INTO memory_versions (id, memory_id, version, snapshot, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      memory.id,
      memory.version,
      JSON.stringify(memory),
      reason,
      Date.now(),
    )
  }

  readNow(id: string): MemoryEntry | undefined {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ? AND character_id = ?')
      .get(id, this.characterId) as unknown as MemoryRow | undefined
    return row ? rowToMemory(row) : undefined
  }

  /** Whether an id exists at all, for a different character. */
  private otherCharacterOwns(id: string): boolean {
    const row = this.db.prepare('SELECT character_id FROM memories WHERE id = ?').get(id) as { character_id?: string } | undefined
    return row !== undefined && row.character_id !== this.characterId
  }

  private async migrateLegacyJson(path: string) {
    const migrated = this.db.prepare('SELECT value FROM meta WHERE key = ?').get('legacy_json_migrated') as { value?: string } | undefined
    if (migrated)
      return

    try {
      // Read through a dynamically imported `node:fs` so this module stays
      // importable in a Web Worker: the phone never calls this method (its
      // only caller is the desktop entry), and a static import would put Node
      // built-ins in the Worker bundle.
      const { readFileSync } = await import('node:fs')
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
      const records = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { entries?: unknown }).entries)
          ? (parsed as { entries: unknown[] }).entries
          : []

      for (const raw of records) {
        if (!raw || typeof raw !== 'object')
          continue
        const entry = raw as Record<string, unknown>
        if (typeof entry.description !== 'string' || typeof entry.body !== 'string')
          continue

        const text = `${entry.description}\n${entry.body}`
        const input: MemoryInput = {
          ...(typeof entry.id === 'string' ? { id: entry.id } : {}),
          type: 'other',
          level: 2,
          description: entry.description,
          body: entry.body,
          status: 'active',
          confidence: 0.8,
          importance: 0.6,
          stability: 90,
          sensitivity: isSensitiveFact(text) || isLifeSensitiveFact(text) ? 'sensitive' : 'normal',
          needsConfirmation: false,
          sourceMessageIds: [],
          tags: ['migrated'],
          ...(typeof entry.createdAt === 'number' ? { createdAt: entry.createdAt } : {}),
          ...(typeof entry.updatedAt === 'number' ? { updatedAt: entry.updatedAt } : {}),
        }
        // `data/memory.json` predates characters and holds 麻衣's facts. Writing
        // it through this store's character would stamp the old persona's
        // memories as whoever happens to be the configured default, and the
        // migration marker would then make that permanent.
        if (this.characterId === LEGACY_JSON_OWNER)
          this.writeNow(input)
        else
          this.insertForCharacter(LEGACY_JSON_OWNER, input)
      }

      this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('legacy_json_migrated', String(Date.now()))
    }
    catch (error) {
      console.warn('[memory] Failed to migrate legacy JSON:', error)
    }
  }

  /**
   * Insert a row for another character, used only by the legacy JSON migration.
   *
   * Deliberately does not go through `writeNow`: that method refuses ids owned
   * by a different character, which is exactly what this one-time import is.
   * Existing rows of the target character are left alone.
   */
  private insertForCharacter(characterId: string, input: MemoryInput): void {
    const body = input.body.trim()
    const description = (input.description.trim() || body.slice(0, 80)).slice(0, 150)
    const status = input.status ?? 'active'
    const entry: MemoryEntry = {
      id: input.id ?? crypto.randomUUID(),
      type: input.type ?? 'other',
      level: input.level ?? 2,
      description,
      body,
      tags: [...new Set(input.tags ?? [])].slice(0, 10),
      status,
      confidence: clamp01(input.confidence ?? 0.8),
      importance: clamp01(input.importance ?? 0.5),
      stability: Math.max(1, input.stability ?? 30),
      sensitivity: input.sensitivity ?? 'normal',
      needsConfirmation: input.needsConfirmation ?? status === 'candidate',
      sourceMessageIds: [...new Set(input.sourceMessageIds ?? [])],
      accessCount: 0,
      createdAt: input.createdAt ?? Date.now(),
      updatedAt: input.updatedAt ?? Date.now(),
      version: 1,
    }

    this.db.prepare(`
      INSERT OR IGNORE INTO memories (
        id, character_id, type, level, description, body, tags, status, confidence, importance,
        stability, sensitivity, needs_confirmation, source_message_ids, evidence,
        pending_action, valid_from, valid_until, event_at, due_at,
        temporal_status, temporal_expression, temporal_precision, timezone,
        recurrence_rule, temporal_completed_at, last_accessed_at, access_count,
        created_at, updated_at, superseded_by, version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.id,
      characterId,
      entry.type,
      entry.level,
      entry.description,
      entry.body,
      stringifyArray(entry.tags),
      entry.status,
      entry.confidence,
      entry.importance,
      entry.stability,
      entry.sensitivity,
      entry.needsConfirmation ? 1 : 0,
      stringifyArray(entry.sourceMessageIds),
      entry.evidence ?? null,
      entry.pendingAction ? JSON.stringify(entry.pendingAction) : null,
      entry.validFrom ?? null,
      entry.validUntil ?? null,
      entry.eventAt ?? null,
      entry.dueAt ?? null,
      entry.temporalStatus ?? null,
      entry.temporalExpression ?? null,
      entry.temporalPrecision ?? null,
      entry.timezone ?? null,
      entry.recurrence ? JSON.stringify(entry.recurrence) : null,
      entry.temporalCompletedAt ?? null,
      entry.lastAccessedAt ?? null,
      entry.accessCount,
      entry.createdAt,
      entry.updatedAt,
      entry.supersededBy ?? null,
      entry.version,
    )
    this.indexMemory(entry, characterId)
    this.saveVersion(entry, 'migrate')
  }
}
